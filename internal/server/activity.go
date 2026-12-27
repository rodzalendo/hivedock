package server

import (
	"context"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"github.com/rogalinski/hivedock/internal/store"
)

// The activity log answers "who changed this, and when?". Every state-changing
// request that got past the login check is recorded by one middleware, so a new
// endpoint can't be forgotten: it shows up as its method and path until it gets
// a name below.

// activityNames maps "METHOD route" to a name the UI translates. An empty name
// means the request changes nothing worth recording.
var activityNames = map[string]string{
	"POST /stacks":                                   "stack.create",
	"DELETE /stacks/{name}":                          "stack.delete",
	"POST /stacks/{name}/rename":                     "stack.rename",
	"POST /stacks/{name}/services/{service}/restart": "stack.restart",
	"POST /stacks/{name}/services/{service}/update":  "", // a preview; the update itself is updates.apply
	"PUT /stacks/{name}/compose":                     "file.compose",
	"POST /stacks/{name}/compose/validate":           "",
	"PUT /stacks/{name}/env":                         "file.env",
	"POST /system/prune":                             "system.prune",
	"PUT /settings":                                  "settings.change",
	"POST /settings/git-init":                        "settings.change",
	"POST /settings/git-pull":                        "files.pull",
	"POST /settings/api-token":                       "token.create",
	"DELETE /settings/api-token":                     "token.revoke",
	"POST /settings/agent-token":                     "agent.create",
	"DELETE /settings/agent-token":                   "agent.revoke",
	"PUT /settings/registries":                       "registry.change",
	"DELETE /settings/registries":                    "registry.change",
	"POST /account/password":                         "account.password",
	"POST /account/2fa/start":                        "",
	"POST /account/2fa/enable":                       "account.2fa.on",
	"POST /account/2fa/disable":                      "account.2fa.off",
	"POST /app/update":                               "app.update",
	"POST /updates/check":                            "",
	"PUT /updates/ignore":                            "updates.ignore",
	"PUT /updates/auto-undo":                         "updates.autoundo",
	"POST /updates/apply":                            "updates.apply",
	"POST /updates/retry":                            "updates.retry",
	"POST /updates/undo":                             "updates.undo",
	"DELETE /operations":                             "",
	"PUT /home/layout":                               "",
	"PUT /home/{stack}/{service}/visibility":         "",
	"PUT /home/{stack}/{service}/icon":               "",
	"PUT /home/{stack}/{service}/name":               "",
	"PUT /home/{stack}/{service}/url":                "",
}

type activityTargetKey struct{}

// setActivityTarget names what a request acts on when the URL doesn't say.
func setActivityTarget(r *http.Request, target string) {
	if p, ok := r.Context().Value(activityTargetKey{}).(*string); ok {
		*p = target
	}
}

func (a *api) recordActivity(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if isSafeMethod(r.Method) {
			next.ServeHTTP(w, r)
			return
		}
		target := ""
		ww := middleware.NewWrapResponseWriter(w, r.ProtoMajor)
		r = r.WithContext(context.WithValue(r.Context(), activityTargetKey{}, &target))
		next.ServeHTTP(ww, r)

		rc := chi.RouteContext(r.Context())
		route := strings.TrimPrefix(rc.RoutePattern(), "/api")
		route = strings.TrimPrefix(route, "/hosts/{host}")
		name, known := activityNames[r.Method+" "+route]
		if route == "/stacks/{name}/actions/{action}" {
			name, known = "stack."+rc.URLParam("action"), true
		}
		if known && name == "" {
			return
		}
		if !known {
			name = r.Method + " " + route
		}
		if target == "" {
			target = rc.URLParam("name")
			if svc := rc.URLParam("service"); svc != "" {
				target += "/" + svc
			}
		}
		if host := rc.URLParam("host"); host != "" && host != "local" {
			target = host + ": " + target
		}
		e := store.Activity{User: a.requestUser(r), IP: a.clientIP(r), Action: name, Target: target}
		if ww.Status() >= 400 {
			e.Error = http.StatusText(ww.Status())
		}
		a.logActivity(e)
	})
}

// requestUser names the person behind an authenticated request.
func (a *api) requestUser(r *http.Request) string {
	if u, ok := a.trustedHeaderUser(r); ok {
		return u
	}
	if a.db == nil {
		return ""
	}
	u, _, _ := a.db.AdminCredentials()
	return u
}

func (a *api) logActivity(e store.Activity) {
	if a.db == nil {
		return
	}
	if len(e.Target) > 300 {
		e.Target = e.Target[:300]
	}
	if err := a.db.AddActivity(e); err != nil {
		a.logger.Error("activity log", "err", err)
	}
}

func (a *api) listActivity(w http.ResponseWriter, _ *http.Request) {
	if a.db == nil {
		writeError(w, http.StatusServiceUnavailable, "store unavailable")
		return
	}
	entries, err := a.db.ListActivity(200)
	if err != nil {
		a.logger.Error("activity log", "err", err)
		writeError(w, http.StatusInternalServerError, "failed to read the activity log")
		return
	}
	writeJSON(w, http.StatusOK, entries)
}
