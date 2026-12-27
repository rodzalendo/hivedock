package server

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/rogalinski/hivedock/internal/docker"
)

func ctr(service, imageID, state, status, health string) docker.Container {
	return docker.Container{Project: "app", Service: service, ImageID: imageID, State: state, Status: status, Health: health}
}

func readCompose(t *testing.T, a *api) string {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(a.cfg.StacksDir, "app", "compose.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestUpdateThenUndoRestoresFileAndExactImage(t *testing.T) {
	a, d := updateServer(t, "app")
	d.tags["nginx:1.0"] = "sha256:old"
	d.set(ctr("web", "sha256:old", "running", "Up", ""), ctr("worker", "sha256:old", "running", "Up", ""))
	f := &fakeBackend{Backend: a.local, gate: map[string]chan error{"app": make(chan error, 2)}}
	f.gate["app"] <- nil
	q := queueFor(t, a, stackUpdate{Stack: "app", Images: []string{"nginx:1.0"}, Edits: []updateEdit{
		{Service: "web", Tag: "1.1", Sha256: sha256hex([]byte(twoServices))},
	}})
	a.runUpdateQueue(f, []queuedUpdate{q})
	eventually(t, "updated", func() bool { return phaseOf(a, "app") == phaseOK })
	if !strings.Contains(readCompose(t, a), "nginx:1.1 # keep") {
		t.Fatal("update did not land")
	}
	points := a.listUndo()
	if len(points) != 1 || len(points[0].Services) != 1 || points[0].Services[0].To != "nginx:1.1" {
		t.Fatalf("undo points = %+v, want just web", points)
	}

	delete(d.tags, "nginx:1.0") // the registry tag may be gone or moved by now
	eventually(t, "lock free", func() bool { return !a.runner.Running(lockKey("local", "app")) })
	release, _ := a.runner.Start(lockKey("local", "app"))
	a.ops.begin(operation{ID: "u", Host: "local", Stack: "app", Kind: kindUpdate, Undo: true, Phase: phaseRestarting})
	f.gate["app"] <- nil
	a.runUndo(f, points[0], "u", release)

	if got := phaseOf(a, "app"); got != phaseOK {
		o, _, _ := a.ops.get("local", "app")
		t.Fatalf("undo = %q (%s)", got, o.Error)
	}
	if got := readCompose(t, a); got != twoServices {
		t.Errorf("compose after undo = %q", got)
	}
	if d.tags["nginx:1.0"] != "sha256:old" {
		t.Error("old reference does not point at the old image")
	}
	if len(a.listUndo()) != 0 || d.tags[undoTag("app", "web")] != "" {
		t.Error("undo point or kept image left behind")
	}
}

func TestUndoReportsWhenNewImageCameBack(t *testing.T) {
	a, d := updateServer(t, "app")
	d.tags["kept"] = "sha256:old"
	d.set(ctr("web", "sha256:new", "running", "Up", ""))
	p := undoPoint{Stack: "app", At: nowRFC3339(), Services: []undoService{
		{Service: "web", From: "nginx:1.0", To: "nginx:1.0", ImageID: "sha256:old", KeptAs: "kept"},
	}}
	_ = a.editUndoPoints(func(m map[string]undoPoint) { m["app"] = p })
	f := &fakeBackend{Backend: a.local, gate: map[string]chan error{"app": make(chan error, 1)}}
	f.gate["app"] <- nil
	a.ops.begin(operation{ID: "u", Host: "local", Stack: "app", Kind: kindUpdate, Undo: true})
	a.runUndo(f, p, "u", func() {})
	o, _, _ := a.ops.get("local", "app")
	if o.Phase != phaseError || !strings.Contains(o.Error, "still running the newer image") {
		t.Errorf("undo = %+v", o)
	}
	if len(a.listUndo()) != 1 {
		t.Error("a failed undo must stay available")
	}
}

func TestUndoRefusesIfImageWasEditedSince(t *testing.T) {
	a, _ := updateServer(t, "app")
	err := a.restoreVersions(context.Background(), a.local, undoPoint{Stack: "app", Services: []undoService{
		{Service: "web", From: "nginx:0.8", To: "nginx:0.9"},
	}})
	if err == nil || readCompose(t, a) != twoServices {
		t.Errorf("err = %v; the user's own edit must win", err)
	}
}

func TestWatchHealth(t *testing.T) {
	cases := []struct {
		name string
		c    docker.Container
		err  string
		note string
	}{
		{"running", ctr("web", "", "running", "Up", ""), "", ""},
		{"healthy", ctr("web", "", "running", "Up", "healthy"), "", ""},
		{"finished job", ctr("web", "", "exited", "Exited (0) 2 seconds ago", ""), "", ""},
		{"crashed", ctr("web", "", "exited", "Exited (1) 2 seconds ago", ""), "stopped right after", ""},
		{"crash loop", ctr("web", "", "restarting", "Restarting (1)", ""), "keeps crashing", ""},
		{"unhealthy", ctr("web", "", "running", "Up", "unhealthy"), "health check is failing", ""},
		{"slow start", ctr("web", "", "running", "Up", "starting"), "", "still starting"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			a, d := updateServer(t, "app")
			d.set(tc.c)
			note, err := a.watchHealth(context.Background(), a.local, "app")
			if (err != nil) != (tc.err != "") || (err != nil && !strings.Contains(err.Error(), tc.err)) {
				t.Errorf("err = %v, want %q", err, tc.err)
			}
			if !strings.Contains(note, tc.note) || (tc.note == "" && note != "") {
				t.Errorf("note = %q, want %q", note, tc.note)
			}
		})
	}
}

func TestUndoExpires(t *testing.T) {
	a, d := updateServer(t, "app")
	d.tags["kept"] = "sha256:old"
	old := time.Now().Add(-undoLifetime - time.Hour).UTC().Format(time.RFC3339)
	_ = a.editUndoPoints(func(m map[string]undoPoint) {
		m["app"] = undoPoint{Stack: "app", At: old, Services: []undoService{{Service: "web", KeptAs: "kept"}}}
		m["fresh"] = undoPoint{Stack: "fresh", At: nowRFC3339()}
	})
	a.expireUndo(context.Background())
	if left := a.listUndo(); len(left) != 1 || left[0].Stack != "fresh" {
		t.Errorf("left = %+v", left)
	}
	if _, ok := d.tags["kept"]; ok {
		t.Error("expired image still kept")
	}
}

func TestFailedUpdateGoesBackByItselfOnlyWhenAsked(t *testing.T) {
	for _, auto := range []bool{false, true} {
		a, d := updateServer(t, "app")
		if auto {
			if err := a.db.SetSetting(autoUndoKey, `["app"]`); err != nil {
				t.Fatal(err)
			}
		}
		d.tags["nginx:1.0"] = "sha256:old"
		d.set(ctr("web", "sha256:old", "running", "Up", ""), ctr("worker", "sha256:old", "running", "Up", ""))
		f := &fakeBackend{Backend: a.local, gate: map[string]chan error{"app": make(chan error, 2)}}
		f.gate["app"] <- errors.New("port is already allocated") // the update
		f.gate["app"] <- nil                                     // going back
		q := queueFor(t, a, stackUpdate{Stack: "app", Images: []string{"nginx:1.0"}, Edits: []updateEdit{
			{Service: "web", Tag: "1.1", Sha256: sha256hex([]byte(twoServices))},
		}})
		a.runUpdateQueue(f, []queuedUpdate{q})
		eventually(t, "settled", func() bool {
			o, _, _ := a.ops.get("local", "app")
			return !a.runner.Running(lockKey("local", "app")) && o.finished() && (!auto || o.Undo)
		})
		o, _, _ := a.ops.get("local", "app")
		if !auto {
			if o.Phase != phaseError || o.Undo || !strings.Contains(readCompose(t, a), "nginx:1.1") {
				t.Errorf("without the setting nothing may change by itself: %+v", o)
			}
			continue
		}
		if o.Phase != phaseOK || !strings.Contains(o.AutoUndo, "manifest unknown") {
			t.Errorf("auto undo = %+v, want finished with the reason", o)
		}
		if got := readCompose(t, a); got != twoServices {
			t.Errorf("compose file after going back = %q", got)
		}
	}
}
