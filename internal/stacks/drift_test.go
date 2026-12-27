package stacks

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/rogalinski/hivedock/internal/docker"
)

func TestMergeFlagsDrift(t *testing.T) {
	scanned := []ScannedStack{
		{Name: "app", Project: "app", Services: map[string]ScannedSvc{
			"web": {Image: "nginx"},
			"api": {Image: "api"},
		}},
	}
	containers := []docker.Container{
		// web: running config-hash matches the file -> no drift
		{ID: "web000000000", Name: "app-web-1", State: "running", Project: "app", Service: "web", ConfigHash: "HASH_WEB"},
		// api: running config-hash differs from the file -> drift
		{ID: "api000000000", Name: "app-api-1", State: "running", Project: "app", Service: "api", ConfigHash: "OLD_HASH"},
	}
	files := map[string]FileConfig{
		"app": {Hashes: map[string]string{"web": "HASH_WEB", "api": "NEW_HASH"}},
	}

	stacks := Merge(scanned, containers, true, files)
	app, ok := findStack(stacks, "app")
	if !ok {
		t.Fatal("app stack missing")
	}
	if !app.Drifted {
		t.Fatal("expected stack Drifted=true")
	}
	for _, svc := range app.Services {
		switch svc.Name {
		case "web":
			if svc.Drifted {
				t.Error("web should not be drifted")
			}
		case "api":
			if !svc.Drifted {
				t.Error("api should be drifted")
			}
		}
	}
}

func TestMergeNoDriftWhenContainerHashMissing(t *testing.T) {
	// A container without a config-hash label (e.g. not compose-created in the
	// usual way) must not be falsely flagged as drifted.
	scanned := []ScannedStack{
		{Name: "app", Project: "app", Services: map[string]ScannedSvc{"web": {Image: "nginx"}}},
	}
	containers := []docker.Container{
		{ID: "web000000000", Name: "app-web-1", State: "running", Project: "app", Service: "web", ConfigHash: ""},
	}
	files := map[string]FileConfig{"app": {Hashes: map[string]string{"web": "SOMEHASH"}}}

	stacks := Merge(scanned, containers, true, files)
	app, _ := findStack(stacks, "app")
	if app.Drifted {
		t.Fatal("must not flag drift when container has no config-hash")
	}
}

func TestDriftCheckerCachesByMtime(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "compose.yaml")
	if err := os.WriteFile(file, []byte("services: {}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	stack := ScannedStack{Name: "app", Dir: dir, ComposeFile: file}

	calls := 0
	fn := func(_ context.Context, _, _ string, _ map[string]string) (map[string]string, error) {
		calls++
		return map[string]string{"web": "H"}, nil
	}
	dc := newDriftChecker(fn)

	// First call computes; second (unchanged file) is cached.
	dc.hashesFor(context.Background(), stack, nil)
	dc.hashesFor(context.Background(), stack, nil)
	if calls != 1 {
		t.Fatalf("expected 1 compute (cached), got %d", calls)
	}

	// Touch the file with a newer mtime -> cache invalidated, recompute.
	newer := time.Unix(0, newestMtime(file)).Add(2 * time.Second)
	if err := os.Chtimes(file, newer, newer); err != nil {
		t.Fatal(err)
	}
	dc.hashesFor(context.Background(), stack, nil)
	if calls != 2 {
		t.Fatalf("expected recompute after mtime change, got %d calls", calls)
	}
}

func TestDriftAcrossComposeVersions(t *testing.T) {
	created := time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC)
	before, after := created.Add(-time.Hour).UnixNano(), created.Add(time.Hour).UnixNano()
	tests := []struct {
		name         string
		ours, theirs string
		hash         string
		changed      int64
		want         bool
	}{
		{"same version, different config", "5.7.2", "5.7.2", "old", before, true},
		{"other version, files untouched", "5.7.2", "2.27.0", "old", before, false},
		{"other version, file edited since", "5.7.2", "2.27.0", "old", after, true},
		{"other version, same hash", "5.7.2", "2.27.0", "new", after, false},
		{"our version unknown", "", "2.27.0", "old", before, true},
		{"container without a version label", "5.7.2", "", "old", before, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := FileConfig{Hashes: map[string]string{"web": "new"}, Changed: tt.changed, ComposeVersion: tt.ours}
			ct := docker.Container{ConfigHash: tt.hash, ComposeVersion: tt.theirs, Created: created.Unix()}
			if got := f.drifted("web", ct); got != tt.want {
				t.Errorf("drifted = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestJoinedNetworks(t *testing.T) {
	// qBittorrent behind gluetun: Compose hashes it with gluetun's container ID.
	s := ScannedStack{Project: "dl", Services: map[string]ScannedSvc{
		"qbittorrent": {NetworkFrom: "gluetun"},
		"gluetun":     {},
		"lonely":      {NetworkFrom: "missing"},
	}}
	cts := []docker.Container{
		{ID: "other", Project: "elsewhere", Service: "gluetun"},
		{ID: "oneoff", Project: "dl", Service: "gluetun", Oneoff: true},
		{ID: "vpn1", Project: "dl", Service: "gluetun"},
	}
	got := joinedNetworks(s, cts)
	if len(got) != 1 || got["qbittorrent"] != "vpn1" {
		t.Fatalf("joined = %v", got)
	}

	calls := 0
	dc := newDriftChecker(func(_ context.Context, _, _ string, joined map[string]string) (map[string]string, error) {
		calls++
		return map[string]string{"qbittorrent": joined["qbittorrent"]}, nil
	})
	s.ComposeFile = filepath.Join(t.TempDir(), "compose.yaml")
	for _, id := range []string{"vpn1", "vpn1", "vpn2"} {
		if h, _ := dc.hashesFor(context.Background(), s, map[string]string{"qbittorrent": id}); h["qbittorrent"] != id {
			t.Fatalf("hash for %s = %v", id, h)
		}
	}
	if calls != 2 {
		t.Fatalf("hashed %d times, want 2 (a replaced gluetun must be noticed, nothing else recomputed)", calls)
	}
}
