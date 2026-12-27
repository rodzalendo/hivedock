package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"

	"github.com/rogalinski/hivedock/internal/compose"
	"github.com/rogalinski/hivedock/internal/hostops"
)

// maxParallelUpdates bounds how many stacks of a batch pull and redeploy at
// once; the rest wait their turn.
const maxParallelUpdates = 2

// updateEdit is one reviewed image-tag rewrite.
type updateEdit struct {
	Service string `json:"service"`
	Tag     string `json:"tag"`
	Sha256  string `json:"sha256"` // compose file hash the user reviewed (§5.2)
}

// stackUpdate is everything a batch does to one stack.
type stackUpdate struct {
	Stack  string       `json:"stack"`
	Images []string     `json:"images"`
	Edits  []updateEdit `json:"edits"`
	Pull   bool         `json:"pull"` // a moved digest needs --pull always
}

func (u stackUpdate) action() string {
	if u.Pull {
		return string(compose.ActionUpdate)
	}
	return string(compose.ActionUp)
}

// queuedUpdate is an accepted stackUpdate holding its per-stack lock.
type queuedUpdate struct {
	stackUpdate
	id      string
	retry   bool // keep the undo point the first attempt recorded
	release func()
}

// applyUpdates accepts a reviewed batch and runs it server-side, so closing or
// reloading the page can't leave half of it unstarted. All stacks are locked up
// front: either the whole batch is accepted or nothing is touched.
func (a *api) applyUpdates(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stacks []stackUpdate `json:"stacks"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxComposeBytes)
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || len(body.Stacks) == 0 {
		writeError(w, http.StatusBadRequest, "invalid body: stacks is required")
		return
	}
	names := make([]string, 0, len(body.Stacks))
	for _, u := range body.Stacks {
		names = append(names, u.Stack)
	}
	setActivityTarget(r, strings.Join(names, ", "))
	for _, u := range body.Stacks {
		if _, err := a.managedStack(r.Context(), a.local, u.Stack); err != nil {
			a.httpError(w, err)
			return
		}
		for _, e := range u.Edits {
			if e.Service == "" || e.Tag == "" || e.Sha256 == "" {
				writeError(w, http.StatusBadRequest, "invalid edit: service, tag and sha256 are required")
				return
			}
		}
	}
	a.acceptUpdates(w, body.Stacks, false)
}

// retryUpdate re-runs a failed or interrupted update whose compose edits
// already landed. Anything else must go through review again.
func (a *api) retryUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stack string `json:"stack"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Stack == "" {
		writeError(w, http.StatusBadRequest, "invalid body: stack is required")
		return
	}
	setActivityTarget(r, body.Stack)
	o, _, ok := a.ops.get("local", body.Stack)
	if !ok || o.Kind != kindUpdate || !o.Retryable || o.Undo || (o.Phase != phaseError && o.Phase != phaseInterrupted) {
		writeError(w, http.StatusConflict, "nothing to retry for this stack")
		return
	}
	if _, err := a.managedStack(r.Context(), a.local, body.Stack); err != nil {
		a.httpError(w, err)
		return
	}
	a.acceptUpdates(w, []stackUpdate{{
		Stack: o.Stack, Images: o.Images, Pull: o.Action == string(compose.ActionUpdate),
	}}, true)
}

func (a *api) acceptUpdates(w http.ResponseWriter, list []stackUpdate, retry bool) {
	queue := make([]queuedUpdate, 0, len(list))
	for _, u := range list {
		release, ok := a.runner.Start(lockKey("local", u.Stack))
		if !ok {
			for _, q := range queue {
				q.release()
			}
			writeError(w, http.StatusConflict, "an operation is already running for "+u.Stack)
			return
		}
		queue = append(queue, queuedUpdate{stackUpdate: u, id: newOpID(), retry: retry, release: release})
	}

	a.ops.clearFinished(true)
	for _, q := range queue {
		a.ops.begin(operation{
			ID: q.id, Host: "local", Stack: q.Stack, Action: q.action(), Kind: kindUpdate,
			Images: q.Images, Phase: phaseWaiting, Retryable: len(q.Edits) == 0,
		})
	}
	go a.runUpdateQueue(a.local, queue)
	writeJSON(w, http.StatusAccepted, map[string]int{"stacks": len(queue)})
}

func (a *api) runUpdateQueue(be hostops.Backend, queue []queuedUpdate) {
	for _, q := range queue {
		a.updateSlots <- struct{}{}
		go func(q queuedUpdate) {
			defer func() { <-a.updateSlots }()
			saved := false
			a.executeDeploy("local", be, q.Stack, q.action(), "", q.id, q.release, opHooks{
				prepare: func(ctx context.Context) error {
					if !q.retry {
						// Without a saved version the update must not quietly go ahead:
						// the page promises it can be undone.
						if err := a.rememberVersions(ctx, be, q); err != nil {
							return fmt.Errorf("could not save the current version, so nothing was changed: %w", err)
						}
						saved = true
					}
					return a.applyEdits(ctx, be, q)
				},
				verify: func(ctx context.Context) (string, error) { return a.watchHealth(ctx, be, q.Stack) },
			})
			if saved || q.retry {
				a.undoIfFailed(be, q.Stack, q.id)
			}
		}(q)
	}
}

// applyEdits writes a stack's reviewed tag changes. Every edit was previewed
// against the same file, so the first is locked to that hash and each later one
// to the hash the previous write produced; anyone else touching the file still
// aborts the update.
func (a *api) applyEdits(ctx context.Context, be hostops.Backend, q queuedUpdate) error {
	if len(q.Edits) == 0 {
		return nil
	}
	reviewed, current := q.Edits[0].Sha256, q.Edits[0].Sha256
	for _, e := range q.Edits {
		if e.Sha256 != reviewed {
			return fmt.Errorf("the compose file changed while the update was being reviewed; review it again")
		}
	}
	for _, e := range q.Edits {
		res, err := be.UpdateService(ctx, hostops.UpdateServiceReq{
			Name: q.Stack, Service: e.Service, Tag: e.Tag, Confirm: true, BaseSha256: current,
		})
		if err != nil {
			return fmt.Errorf("could not update %s: %w", e.Service, err)
		}
		current = res.Sha256
	}
	a.ops.update("local", q.Stack, q.id, true, func(o *operation) { o.Retryable = true })
	a.hub.NotifyChanged("update:" + q.Stack)
	return nil
}
