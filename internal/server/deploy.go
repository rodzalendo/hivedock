package server

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/rogalinski/hivedock/internal/compose"
	"github.com/rogalinski/hivedock/internal/events"
	"github.com/rogalinski/hivedock/internal/hostops"
	"github.com/rogalinski/hivedock/internal/store"
)

// runStackAction triggers a mutating compose operation (up/down/restart/pull/
// stop) on a managed stack — local or remote. The mutation is triggered here —
// over an authenticated, CSRF-protected POST — and its output is streamed back
// over the WebSocket as deploy:* messages, tagged with the host. The operation
// runs on a background context so a browser refresh (or WS drop) can't abort an
// in-flight deploy; the daemon on the owning host holds the containers regardless
// of this process's lifetime.
func (a *api) runStackAction(w http.ResponseWriter, r *http.Request) {
	host := hostParam(r)
	name := chi.URLParam(r, "name")
	action := compose.Action(chi.URLParam(r, "action"))
	if !action.Valid() {
		writeError(w, http.StatusBadRequest, "unknown action: "+string(action))
		return
	}

	be, err := a.backendFor(host)
	if err != nil {
		a.httpError(w, err)
		return
	}
	// Reject a missing/external stack synchronously (before accepting the deploy).
	if _, err := a.managedStack(r.Context(), be, name); err != nil {
		a.httpError(w, err)
		return
	}

	release, acquired := a.runner.Start(lockKey(host, name))
	if !acquired {
		writeError(w, http.StatusConflict, "an operation is already running for this stack")
		return
	}

	opID := newOpID()
	a.beginAction(host, name, string(action), "", opID)
	go a.executeDeploy(host, be, name, string(action), "", opID, release, opHooks{})

	writeJSON(w, http.StatusAccepted, map[string]string{
		"id": opID, "host": host, "stack": name, "action": string(action),
	})
}

// restartService restarts a single service of a managed stack — the smallest
// useful hammer when one container misbehaves. Output streams over the
// WebSocket exactly like a stack-level action, under the same per-stack lock.
func (a *api) restartService(w http.ResponseWriter, r *http.Request) {
	host := hostParam(r)
	name := chi.URLParam(r, "name")
	service := chi.URLParam(r, "service")

	be, err := a.backendFor(host)
	if err != nil {
		a.httpError(w, err)
		return
	}
	st, err := a.managedStack(r.Context(), be, name)
	if err != nil {
		a.httpError(w, err)
		return
	}
	found := false
	for _, svc := range st.Services {
		if svc.Name == service {
			found = true
			break
		}
	}
	if !found {
		writeError(w, http.StatusNotFound, "service not found in stack: "+service)
		return
	}

	release, acquired := a.runner.Start(lockKey(host, name))
	if !acquired {
		writeError(w, http.StatusConflict, "an operation is already running for this stack")
		return
	}

	opID := newOpID()
	a.beginAction(host, name, string(compose.ActionRestart), service, opID)
	go a.executeDeploy(host, be, name, string(compose.ActionRestart), service, opID, release, opHooks{})

	writeJSON(w, http.StatusAccepted, map[string]string{
		"id": opID, "host": host, "stack": name, "action": string(compose.ActionRestart), "service": service,
	})
}

// beginAction records a user-triggered compose action with the tracker.
func (a *api) beginAction(host, name, action, service, opID string) {
	a.ops.begin(operation{
		ID: opID, Host: host, Stack: name, Action: action, Service: service,
		Kind: kindAction, Phase: startPhase(action),
	})
}

// opHooks add steps around the compose run. If prepare fails compose is never
// invoked; verify runs after success and decides whether it really worked.
type opHooks struct {
	prepare func(context.Context) error
	verify  func(context.Context) (note string, err error)
}

// executeDeploy runs the operation via the host's backend and broadcasts
// start/line/end over the hub, tagged with host so the browser can attribute
// output to the right host's stack. Runs on a manager-lifetime context. The
// operation must already be registered with a.ops.
func (a *api) executeDeploy(host string, be hostops.Backend, name, action, service, opID string, release func(), hooks opHooks) {
	defer release()

	a.hub.Publish(events.Message{Type: "deploy:start", Payload: map[string]string{
		"id": opID, "host": host, "stack": name, "action": action, "service": service,
	}})
	a.ops.update(host, name, opID, true, func(o *operation) { o.Phase = startPhase(action) })
	a.logger.Info("deploy start", "host", host, "stack", name, "action", action, "id", opID)

	ctx := context.Background()
	var err error
	if hooks.prepare != nil {
		if err = hooks.prepare(ctx); err != nil {
			err = checkError{err}
		}
	}
	if err == nil {
		err = be.RunAction(ctx, name, action, service, func(line string) {
			if !a.ops.line(host, name, opID, line) {
				return // a byte counter: it only moves the progress bar
			}
			a.hub.Publish(events.Message{Type: "deploy:line", Payload: map[string]string{
				"id": opID, "host": host, "stack": name, "line": line,
			}})
		})
	}
	note := ""
	if err == nil && hooks.verify != nil {
		a.ops.update(host, name, opID, false, func(o *operation) { o.Phase, o.Percent = phaseChecking, nil })
		if note, err = hooks.verify(ctx); err != nil {
			err = checkError{err}
		}
	}
	// Record the result before announcing it, so a client reacting to deploy:end
	// always reads the final state.
	a.ops.finish(host, name, opID, note, err)

	end := map[string]any{"id": opID, "host": host, "stack": name, "action": action, "service": service, "ok": err == nil}
	if err != nil {
		end["error"] = err.Error()
		target := name
		if host != "local" {
			target = host + ": " + name
		}
		a.logActivity(store.Activity{User: "HiveDock", Action: "deploy.failed", Target: target, Error: err.Error()})
		a.logger.Warn("deploy failed", "host", host, "stack", name, "action", action, "id", opID, "err", err)
	} else {
		a.logger.Info("deploy ok", "host", host, "stack", name, "action", action, "id", opID)
	}
	a.hub.Publish(events.Message{Type: "deploy:end", Payload: end})

	// The operation changed container state; nudge clients to refetch the truth
	// model (docker events usually cover this, but not for pull/no-op cases).
	a.hub.NotifyChanged("deploy:" + action)

	// A successful pull/redeploy invalidates this stack's cached update results.
	// Refresh them here so the Updates page is correct even if the browser never
	// asks for a re-check (or its request lost the race with a scheduled sweep).
	// Local host only: the update cache is keyed by image across the manager's own
	// stacks, and the checker inspects the manager's daemon for local digests.
	var own checkError
	composeRan := err == nil || errors.As(err, &own)
	if composeRan && host == "local" && movesImages(action) {
		go a.recheckStackImages(name)
	}
}

// movesImages reports whether an action can change which image a service runs,
// and therefore whether the cached update check for it is now stale.
func movesImages(action string) bool {
	switch compose.Action(action) {
	case compose.ActionUpdate, compose.ActionPull, compose.ActionUp, compose.ActionRecreate:
		return true
	default:
		return false
	}
}

// newOpID returns a short random hex id used to correlate deploy:* messages.
func newOpID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		return "op"
	}
	return hex.EncodeToString(b)
}
