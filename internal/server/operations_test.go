package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rogalinski/hivedock/internal/docker"
	"github.com/rogalinski/hivedock/internal/hostops"
	"github.com/rogalinski/hivedock/internal/store"
)

// Output captured from the compose version the image ships (2.27, no TTY).
var pullTranscript = []string{
	" a Pulling ",
	" 4f4fb700ef54 Pulling fs layer ",
	" 13716412c0fe Pulling fs layer ",
	" 4f4fb700ef54 Already exists ",
	" 13716412c0fe Downloading [============>                      ]  2.097MB/8.566MB",
	" 13716412c0fe Downloading [===============================>   ]   7.34MB/8.566MB",
	" 13716412c0fe Download complete ",
	" 13716412c0fe Pull complete ",
	" a Pulled ",
}

func quietLogger() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

func TestPullProgress(t *testing.T) {
	var p pullProgress
	if p.percent() != nil {
		t.Fatal("percent must be unknown before any layer is seen")
	}
	last := -1
	for _, l := range pullTranscript {
		if phase := p.feed(l); phase == phaseRestarting {
			t.Errorf("%q read as restarting", l)
		}
		if v := p.percent(); v != nil {
			if *v < last {
				t.Errorf("progress went backwards at %q: %d -> %d", l, last, *v)
			}
			last = *v
		}
	}
	if last != 99 {
		t.Errorf("fully pulled = %d, want 99 (only finishing means finished)", last)
	}
	for _, l := range []string{" Container ptx-a-1  Creating", " Network ptx_default  Created"} {
		if got := p.feed(l); got != phaseRestarting {
			t.Errorf("feed(%q) = %q, want restarting", l, got)
		}
	}
}

func TestTrackerKeepsByteCountersOutOfTranscript(t *testing.T) {
	tr := newOpTracker(nil, quietLogger())
	tr.begin(operation{ID: "1", Host: "local", Stack: "a", Phase: phasePulling})
	for _, l := range pullTranscript {
		tr.line("local", "a", "1", l)
	}
	_, lines, _ := tr.get("local", "a")
	for _, l := range lines {
		if strings.Contains(l, "Downloading") {
			t.Errorf("byte counter kept: %q", l)
		}
	}
	if len(lines) != len(pullTranscript)-2 {
		t.Errorf("kept %d lines, want %d", len(lines), len(pullTranscript)-2)
	}
}

func TestRestartMarksRunningOperationsInterrupted(t *testing.T) {
	db, err := store.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	tr := newOpTracker(db, quietLogger())
	tr.begin(operation{ID: "1", Host: "local", Stack: "busy", Kind: kindUpdate, Phase: phasePulling})
	tr.begin(operation{ID: "2", Host: "local", Stack: "done", Kind: kindUpdate, Phase: phasePulling})
	tr.finish("local", "done", "2", "", nil)

	after := newOpTracker(db, quietLogger())
	if o, _, _ := after.get("local", "busy"); o.Phase != phaseInterrupted {
		t.Errorf("busy = %q, want interrupted", o.Phase)
	}
	if o, _, _ := after.get("local", "done"); o.Phase != phaseOK {
		t.Errorf("done = %q, want ok", o.Phase)
	}
}

// fakeBackend edits files for real but replaces compose with a gate per stack.
type fakeBackend struct {
	hostops.Backend
	gate map[string]chan error
	mu   sync.Mutex
	ran  []string
}

func (f *fakeBackend) RunAction(_ context.Context, name, action, _ string, onLine func(string)) error {
	f.mu.Lock()
	f.ran = append(f.ran, name+":"+action)
	f.mu.Unlock()
	onLine(" app Pulling ")
	err := <-f.gate[name]
	if err != nil {
		onLine("manifest unknown")
	}
	return err
}

func (f *fakeBackend) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.ran)
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(5 * time.Second); time.Now().Before(end); time.Sleep(5 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("timed out waiting for: %s", what)
}

// fakeDocker is a tiny image store plus whatever containers the test sets.
type fakeDocker struct {
	mu         sync.Mutex
	containers []docker.Container
	tags       map[string]string // ref -> image ID
}

func (d *fakeDocker) ListContainers(context.Context) ([]docker.Container, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]docker.Container(nil), d.containers...), nil
}

func (d *fakeDocker) TagImage(_ context.Context, src, dst string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if id, ok := d.tags[src]; ok {
		src = id
	} else if !strings.HasPrefix(src, "sha256:") {
		return errors.New("no such image")
	}
	d.tags[dst] = src
	return nil
}

func (d *fakeDocker) UntagImage(_ context.Context, ref string) error {
	d.mu.Lock()
	defer d.mu.Unlock()
	delete(d.tags, ref)
	return nil
}

func (d *fakeDocker) set(cs ...docker.Container) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.containers = cs
}

// updateServer is a server with fast health checks and a fake Docker.
func updateServer(t *testing.T, stacks ...string) (*api, *fakeDocker) {
	t.Helper()
	p, s, o := healthPoll, healthStable, healthTimeout
	healthPoll, healthStable, healthTimeout = time.Millisecond, 5*time.Millisecond, 60*time.Millisecond
	a := authTestServer(t)
	t.Cleanup(func() { healthPoll, healthStable, healthTimeout = p, s, o })
	d := &fakeDocker{tags: map[string]string{}}
	a.images = d
	for _, n := range stacks {
		writeStack(t, a.cfg.StacksDir, n, twoServices)
	}
	return a, d
}

func queueFor(t *testing.T, a *api, u stackUpdate) queuedUpdate {
	t.Helper()
	release, ok := a.runner.Start(lockKey("local", u.Stack))
	if !ok {
		t.Fatalf("%s is locked", u.Stack)
	}
	id := newOpID()
	a.ops.begin(operation{ID: id, Host: "local", Stack: u.Stack, Action: u.action(), Kind: kindUpdate, Phase: phaseWaiting, Retryable: len(u.Edits) == 0})
	return queuedUpdate{stackUpdate: u, id: id, release: release}
}

func phaseOf(a *api, stack string) string {
	o, _, _ := a.ops.get("local", stack)
	return o.Phase
}

// One stack finishing must not change what is reported for the others, and the
// third stack waits for a free slot.
func TestUpdateQueueTracksEachStackSeparately(t *testing.T) {
	a, _ := updateServer(t, "one", "two", "three")
	f := &fakeBackend{Backend: a.local, gate: map[string]chan error{}}
	var q []queuedUpdate
	for _, n := range []string{"one", "two", "three"} {
		f.gate[n] = make(chan error, 1)
		q = append(q, queueFor(t, a, stackUpdate{Stack: n, Pull: true}))
	}
	go a.runUpdateQueue(f, q)

	eventually(t, "two stacks running", func() bool { return f.count() == 2 })
	if got := phaseOf(a, "three"); got != phaseWaiting {
		t.Errorf("three = %q, want waiting", got)
	}
	f.gate["one"] <- nil
	eventually(t, "one done", func() bool { return phaseOf(a, "one") == phaseOK })
	if got := phaseOf(a, "two"); got != phasePulling {
		t.Errorf("two = %q, want still pulling", got)
	}
	f.gate["two"] <- errors.New("exit status 1")
	eventually(t, "two failed", func() bool { return phaseOf(a, "two") == phaseError })
	if o, _, _ := a.ops.get("local", "two"); o.Error != "manifest unknown" || !o.Retryable {
		t.Errorf("two = %+v, want docker's message and retryable", o)
	}
	f.gate["three"] <- nil
	eventually(t, "three done", func() bool { return phaseOf(a, "three") == phaseOK })
	eventually(t, "locks released", func() bool { return !a.runner.Running(lockKey("local", "three")) })
}

const twoServices = "services:\n  web:\n    image: nginx:1.0 # keep\n  worker:\n    image: nginx:1.0\n"

func TestUpdateAppliesSeveralEditsToOneFile(t *testing.T) {
	a, _ := updateServer(t, "app")
	f := &fakeBackend{Backend: a.local, gate: map[string]chan error{"app": make(chan error, 1)}}
	f.gate["app"] <- nil
	sha := sha256hex([]byte(twoServices))
	q := queueFor(t, a, stackUpdate{Stack: "app", Edits: []updateEdit{
		{Service: "web", Tag: "1.1", Sha256: sha}, {Service: "worker", Tag: "1.1", Sha256: sha},
	}})
	a.runUpdateQueue(f, []queuedUpdate{q})
	eventually(t, "app done", func() bool { return phaseOf(a, "app") == phaseOK })
	got, _ := os.ReadFile(filepath.Join(a.cfg.StacksDir, "app", "compose.yaml"))
	if want := strings.ReplaceAll(twoServices, "1.0", "1.1"); string(got) != want {
		t.Errorf("compose = %q, want %q", got, want)
	}
}

func TestStaleReviewNeverDeploys(t *testing.T) {
	a, _ := updateServer(t, "app")
	f := &fakeBackend{Backend: a.local}
	q := queueFor(t, a, stackUpdate{Stack: "app", Edits: []updateEdit{{Service: "web", Tag: "1.1", Sha256: "stale"}}})
	a.runUpdateQueue(f, []queuedUpdate{q})
	eventually(t, "app failed", func() bool { return phaseOf(a, "app") == phaseError })
	if f.count() != 0 {
		t.Error("compose ran after the edit was refused")
	}
	if o, _, _ := a.ops.get("local", "app"); o.Retryable {
		t.Error("an update whose edit never landed must not offer a bare retry")
	}
	got, _ := os.ReadFile(filepath.Join(a.cfg.StacksDir, "app", "compose.yaml"))
	if string(got) != twoServices {
		t.Error("file was changed")
	}
}

func TestOperationsEndpoints(t *testing.T) {
	dir := t.TempDir()
	h := handlerWithStacksDir(t, dir)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/operations", nil))
	var body operationsResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || rec.Code != 200 || body.Operations == nil {
		t.Fatalf("GET operations = %d %s", rec.Code, rec.Body)
	}
	if rec := postJSON(t, h, "/api/updates/apply", map[string]any{"stacks": []any{}}); rec.Code != 400 {
		t.Errorf("empty batch = %d, want 400", rec.Code)
	}
	if rec := postJSON(t, h, "/api/updates/apply", map[string]any{"stacks": []any{map[string]any{"stack": "nope"}}}); rec.Code != 404 {
		t.Errorf("unknown stack = %d, want 404", rec.Code)
	}
	if rec := postJSON(t, h, "/api/updates/retry", map[string]any{"stack": "nope"}); rec.Code != 409 {
		t.Errorf("retry nothing = %d, want 409", rec.Code)
	}
}
