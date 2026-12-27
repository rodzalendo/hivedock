package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/rogalinski/hivedock/internal/compose"
	"github.com/rogalinski/hivedock/internal/docker"
	"github.com/rogalinski/hivedock/internal/hostops"
	"github.com/rogalinski/hivedock/internal/store"
)

// Safe updates: before a stack is updated, the exact images its services run are
// kept under a private tag (so neither the pull nor a prune can drop them) and
// the old references are recorded. Undo puts both back. It restores the app, not
// its data: a database migrated by the newer version stays migrated.

const (
	undoKey      = "undo_points"
	undoTagRepo  = "hivedock-undo"
	undoLifetime = 7 * 24 * time.Hour // old images take disk space; don't keep them forever
)

// How long a stack is watched after an update. Variables so tests can shrink them.
var (
	healthPoll    = 2 * time.Second
	healthStable  = 10 * time.Second // must stay good this long
	healthTimeout = 2 * time.Minute
)

// imageOps is the slice of the Docker client safe updates need.
type imageOps interface {
	ListContainers(ctx context.Context) ([]docker.Container, error)
	TagImage(ctx context.Context, source, target string) error
	UntagImage(ctx context.Context, ref string) error
}

// undoService is one service as it was before the update.
type undoService struct {
	Service string `json:"service"`
	From    string `json:"from"` // compose image reference before
	To      string `json:"to"`   // and after (equal for a moved digest)
	ImageID string `json:"imageId,omitempty"`
	KeptAs  string `json:"keptAs,omitempty"` // private tag holding ImageID
}

type undoPoint struct {
	Stack    string        `json:"stack"`
	At       string        `json:"at"`
	Services []undoService `json:"services"`
}

func (a *api) undoPoints() map[string]undoPoint {
	points := map[string]undoPoint{}
	if a.db == nil {
		return points
	}
	raw, ok, err := a.db.GetSetting(undoKey)
	if err == nil && ok {
		err = json.Unmarshal([]byte(raw), &points)
	}
	if err != nil {
		a.logger.Warn("undo: read saved versions", "err", err)
		return map[string]undoPoint{}
	}
	return points
}

func (a *api) editUndoPoints(fn func(map[string]undoPoint)) error {
	if a.db == nil {
		return errors.New("store unavailable")
	}
	a.undoMu.Lock()
	defer a.undoMu.Unlock()
	points := a.undoPoints()
	fn(points)
	b, err := json.Marshal(points)
	if err != nil {
		return err
	}
	return a.db.SetSetting(undoKey, string(b))
}

func (a *api) listUndo() []undoPoint {
	out := []undoPoint{}
	for _, p := range a.undoPoints() {
		out = append(out, p)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At > out[j].At })
	return out
}

func undoTag(stack, service string) string {
	return undoTagRepo + ":" + sha256hex([]byte(stack + "/" + service))[:32]
}

func (a *api) stackContainers(ctx context.Context, project string) ([]docker.Container, error) {
	all, err := a.images.ListContainers(ctx)
	if err != nil {
		return nil, err
	}
	var out []docker.Container
	for _, c := range all {
		if c.Project == project && !c.Oneoff {
			out = append(out, c)
		}
	}
	return out, nil
}

// rememberVersions records what the update is about to replace. It replaces the
// stack's previous undo point: only the latest update can be undone.
func (a *api) rememberVersions(ctx context.Context, be hostops.Backend, q queuedUpdate) error {
	if a.images == nil {
		return errors.New("docker is unavailable")
	}
	st, err := a.managedStack(ctx, be, q.Stack)
	if err != nil {
		return err
	}
	containers, err := a.stackContainers(ctx, st.Project)
	if err != nil {
		return err
	}
	running := map[string]string{}
	for _, c := range containers {
		running[c.Service] = c.ImageID
	}
	newTag := map[string]string{}
	for _, e := range q.Edits {
		newTag[e.Service] = e.Tag
	}
	moved := map[string]bool{}
	for _, img := range q.Images {
		moved[img] = q.Pull
	}

	p := undoPoint{Stack: q.Stack, At: nowRFC3339()}
	for _, svc := range st.Services {
		tag, edited := newTag[svc.Name]
		image := svc.CheckableImage()
		if !edited && !moved[image] {
			continue
		}
		u := undoService{Service: svc.Name, From: image, To: image, ImageID: running[svc.Name]}
		if edited {
			u.To = compose.ReplaceTag(image, tag)
		}
		if u.ImageID != "" {
			u.KeptAs = undoTag(q.Stack, svc.Name)
			if err := a.images.TagImage(ctx, u.ImageID, u.KeptAs); err != nil {
				return fmt.Errorf("keep the current image of %s: %w", svc.Name, err)
			}
		}
		if u.ImageID != "" || edited {
			p.Services = append(p.Services, u)
		}
	}
	// Release images only the superseded undo point was holding.
	keep := map[string]bool{}
	for _, s := range p.Services {
		keep[s.KeptAs] = true
	}
	for _, s := range a.undoPoints()[q.Stack].Services {
		if s.KeptAs != "" && !keep[s.KeptAs] {
			if err := a.images.UntagImage(ctx, s.KeptAs); err != nil {
				a.logger.Warn("undo: release superseded image", "stack", q.Stack, "err", err)
			}
		}
	}
	if len(p.Services) == 0 {
		return a.editUndoPoints(func(m map[string]undoPoint) { delete(m, q.Stack) })
	}
	return a.editUndoPoints(func(m map[string]undoPoint) { m[q.Stack] = p })
}

// undoUpdate queues restoring a stack's previous version.
func (a *api) undoUpdate(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stack string `json:"stack"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Stack == "" {
		writeError(w, http.StatusBadRequest, "invalid body: stack is required")
		return
	}
	setActivityTarget(r, body.Stack)
	p, ok := a.undoPoints()[body.Stack]
	if !ok || a.images == nil {
		writeError(w, http.StatusConflict, "there is no previous version to go back to")
		return
	}
	if _, err := a.managedStack(r.Context(), a.local, body.Stack); err != nil {
		a.httpError(w, err)
		return
	}
	release, ok := a.runner.Start(lockKey("local", body.Stack))
	if !ok {
		writeError(w, http.StatusConflict, "an operation is already running for "+body.Stack)
		return
	}
	id := newOpID()
	images := []string{}
	for _, s := range p.Services {
		if !slices.Contains(images, s.From) {
			images = append(images, s.From)
		}
	}
	a.ops.begin(operation{
		ID: id, Host: "local", Stack: p.Stack, Action: string(compose.ActionUp), Kind: kindUpdate,
		Undo: true, Images: images, Phase: phaseRestarting,
	})
	go a.runUndo(a.local, p, id, release)
	writeJSON(w, http.StatusAccepted, map[string]string{"id": id})
}

// autoUndoKey holds the stacks that go back by themselves. Off unless chosen per
// stack, because going back can't restore a database the new version converted.
const autoUndoKey = "auto_undo"

func (a *api) autoUndoStacks() []string {
	out := []string{}
	if a.db == nil {
		return out
	}
	raw, ok, err := a.db.GetSetting(autoUndoKey)
	if err == nil && ok {
		err = json.Unmarshal([]byte(raw), &out)
	}
	if err != nil {
		a.logger.Warn("auto-undo: read setting", "err", err)
		return []string{}
	}
	return out
}

func (a *api) setAutoUndo(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Stack   string `json:"stack"`
		Enabled bool   `json:"enabled"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Stack == "" {
		writeError(w, http.StatusBadRequest, "invalid body: stack is required")
		return
	}
	setActivityTarget(r, body.Stack)
	if _, err := a.managedStack(r.Context(), a.local, body.Stack); err != nil {
		a.httpError(w, err)
		return
	}
	a.undoMu.Lock()
	defer a.undoMu.Unlock()
	list := slices.DeleteFunc(a.autoUndoStacks(), func(s string) bool { return s == body.Stack })
	if body.Enabled {
		list = append(list, body.Stack)
	}
	sort.Strings(list)
	b, err := json.Marshal(list)
	if err == nil && a.db == nil {
		err = errors.New("store unavailable")
	}
	if err == nil {
		err = a.db.SetSetting(autoUndoKey, string(b))
	}
	if err != nil {
		a.logger.Error("auto-undo: save setting", "err", err)
		writeError(w, http.StatusInternalServerError, "failed to save the setting")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// undoIfFailed puts the old version back when update id left stack broken and
// the user asked for that. The new operation carries the reason, so the page
// never shows a rolled-back update as a successful one.
func (a *api) undoIfFailed(be hostops.Backend, stack, id string) {
	if a.images == nil || !slices.Contains(a.autoUndoStacks(), stack) {
		return
	}
	o, _, ok := a.ops.get("local", stack)
	if !ok || o.ID != id || o.Phase != phaseError {
		return
	}
	p, ok := a.undoPoints()[stack]
	if !ok {
		return
	}
	release, ok := a.runner.Start(lockKey("local", stack))
	if !ok {
		return // someone is already working on this stack; leave it to them
	}
	undoID := newOpID()
	a.ops.begin(operation{
		ID: undoID, Host: "local", Stack: stack, Action: string(compose.ActionUp), Kind: kindUpdate,
		Undo: true, AutoUndo: o.Error, Images: o.Images, Phase: phaseRestarting,
	})
	a.logger.Warn("update failed; going back to the previous version", "stack", stack, "reason", o.Error)
	a.logActivity(store.Activity{User: "HiveDock", Action: "updates.undo.auto", Target: stack, Error: o.Error})
	a.runUndo(be, p, undoID, release)
}

func (a *api) runUndo(be hostops.Backend, p undoPoint, id string, release func()) {
	a.executeDeploy("local", be, p.Stack, string(compose.ActionUp), "", id, release, opHooks{
		prepare: func(ctx context.Context) error { return a.restoreVersions(ctx, be, p) },
		verify: func(ctx context.Context) (string, error) {
			if err := a.confirmRestored(ctx, be, p); err != nil {
				return "", err
			}
			a.forgetUndo(ctx, p)
			return a.watchHealth(ctx, be, p.Stack)
		},
	})
}

// restoreVersions puts the old references back in the compose file and points
// them at the exact kept images, so `up` recreates the old containers without
// asking the registry. It refuses if a service's image was changed since.
func (a *api) restoreVersions(ctx context.Context, be hostops.Backend, p undoPoint) error {
	st, err := a.managedStack(ctx, be, p.Stack)
	if err != nil {
		return err
	}
	now := map[string]string{}
	for _, svc := range st.Services {
		now[svc.Name] = svc.CheckableImage()
	}
	for _, s := range p.Services {
		if now[s.Service] != s.To && now[s.Service] != s.From {
			return fmt.Errorf("the image of %s was changed after the update, so it can't be undone automatically", s.Service)
		}
	}
	file, err := be.GetCompose(ctx, p.Stack)
	if err != nil {
		return err
	}
	sha := file.Sha256
	for _, s := range p.Services {
		if s.KeptAs != "" {
			if err := a.images.TagImage(ctx, s.KeptAs, s.From); err != nil {
				return fmt.Errorf("the previous image of %s is no longer available: %w", s.Service, err)
			}
		}
		if now[s.Service] == s.From {
			continue
		}
		tag, ok := compose.TagOf(s.From)
		if !ok {
			return fmt.Errorf("%s had no version tag before the update; edit the compose file to go back", s.Service)
		}
		res, err := be.UpdateService(ctx, hostops.UpdateServiceReq{
			Name: p.Stack, Service: s.Service, Tag: tag, Confirm: true, BaseSha256: sha,
		})
		if err != nil {
			return fmt.Errorf("could not restore %s: %w", s.Service, err)
		}
		sha = res.Sha256
	}
	return nil
}

// confirmRestored checks the containers really run the old images again; a
// pull_policy of always, for one, would have fetched the new ones back.
func (a *api) confirmRestored(ctx context.Context, be hostops.Backend, p undoPoint) error {
	st, err := a.managedStack(ctx, be, p.Stack)
	if err != nil {
		return err
	}
	containers, err := a.stackContainers(ctx, st.Project)
	if err != nil {
		return err
	}
	for _, s := range p.Services {
		for _, c := range containers {
			if c.Service == s.Service && s.ImageID != "" && c.ImageID != s.ImageID {
				return fmt.Errorf("%s is still running the newer image", s.Service)
			}
		}
	}
	return nil
}

func (a *api) forgetUndo(ctx context.Context, p undoPoint) {
	for _, s := range p.Services {
		if s.KeptAs != "" {
			if err := a.images.UntagImage(ctx, s.KeptAs); err != nil {
				a.logger.Warn("undo: release kept image", "stack", p.Stack, "service", s.Service, "err", err)
			}
		}
	}
	if err := a.editUndoPoints(func(m map[string]undoPoint) { delete(m, p.Stack) }); err != nil {
		a.logger.Warn("undo: forget", "stack", p.Stack, "err", err)
	}
}

// expireUndo releases kept images once their undo window has passed.
func (a *api) expireUndo(ctx context.Context) {
	if a.images == nil {
		return
	}
	for _, p := range a.undoPoints() {
		at, err := time.Parse(time.RFC3339, p.At)
		if err == nil && time.Since(at) < undoLifetime {
			continue
		}
		if release, ok := a.runner.Start(lockKey("local", p.Stack)); ok {
			a.forgetUndo(ctx, p)
			release()
		}
	}
}

// watchHealth decides whether a stack came back after its containers were
// recreated. Every container must stay up for healthStable, and pass its health
// check if it has one. One that exited with code 0 is a finished one-shot job.
// The note is set when the wait ran out with nothing actually wrong.
func (a *api) watchHealth(ctx context.Context, be hostops.Backend, stack string) (note string, err error) {
	if a.images == nil {
		return "", nil
	}
	st, err := a.managedStack(ctx, be, stack)
	if err != nil {
		return "", err
	}
	deadline := time.Now().Add(healthTimeout)
	var goodSince time.Time
	restarts := map[string]int{}
	for {
		containers, err := a.stackContainers(ctx, st.Project)
		if err != nil {
			return "", fmt.Errorf("could not check the containers: %w", err)
		}
		waiting := ""
		for _, c := range containers {
			switch {
			case c.Health == "unhealthy":
				return "", fmt.Errorf("%s is running but its health check is failing", c.Service)
			case c.State == "restarting":
				restarts[c.Service]++
				if restarts[c.Service] >= 3 {
					return "", fmt.Errorf("%s keeps crashing and restarting", c.Service)
				}
				waiting = c.Service
			case c.State == "dead", c.State == "exited" && !strings.HasPrefix(c.Status, "Exited (0)"):
				return "", fmt.Errorf("%s stopped right after starting", c.Service)
			case c.State == "exited":
			case c.State != "running", c.Health == "starting":
				waiting = c.Service
			}
		}
		now := time.Now()
		if waiting != "" {
			goodSince = time.Time{}
		} else if goodSince.IsZero() {
			goodSince = now
		}
		if !goodSince.IsZero() && now.Sub(goodSince) >= healthStable {
			return "", nil
		}
		if now.After(deadline) {
			if waiting == "" {
				return "", nil
			}
			return waiting + " is still starting", nil
		}
		select {
		case <-ctx.Done():
			return "", ctx.Err()
		case <-time.After(healthPoll):
		}
	}
}
