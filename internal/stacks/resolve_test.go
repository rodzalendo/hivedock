package stacks

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestImagesWithVariablesAreFilledIn(t *testing.T) {
	root := t.TempDir()
	writeStack(t, root, "immich", "compose.yaml", "services:\n  server:\n    image: immich:${IMMICH_VERSION:-release}\n  db:\n    image: postgres:14\n")
	writeStack(t, root, "plain", "compose.yaml", "services:\n  web:\n    image: nginx:1.27\n")
	env := filepath.Join(root, "immich", ".env")
	if err := os.WriteFile(env, []byte("IMMICH_VERSION=v3.3.5\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	calls := 0
	version := "v3.3.5"
	var fail error
	m := NewManager(root, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	m.images = newImageResolver(func(_ context.Context, file, _ string) (map[string]string, error) {
		calls++
		if filepath.Base(filepath.Dir(file)) != "immich" {
			t.Errorf("asked compose about %s, which uses no variables", file)
		}
		return map[string]string{"server": "immich:" + version, "db": "postgres:14"}, fail
	})
	server := func() Service {
		t.Helper()
		st, ok, err := m.Get(context.Background(), "immich")
		if err != nil || !ok {
			t.Fatalf("get: %v %v", ok, err)
		}
		for _, s := range st.Services {
			if s.Name == "db" && s.ResolvedImage != "" {
				t.Errorf("db has no variable but got %q", s.ResolvedImage)
			}
		}
		return st.Services[1]
	}

	got := server()
	if got.ResolvedImage != "immich:v3.3.5" || got.Image != "immich:${IMMICH_VERSION:-release}" {
		t.Fatalf("server = %+v", got)
	}
	server()
	if calls != 1 {
		t.Errorf("compose ran %d times for unchanged files, want 1", calls)
	}

	// Editing .env alone must be noticed.
	version = "v3.4.3"
	later := time.Now().Add(time.Hour)
	if err := os.Chtimes(env, later, later); err != nil {
		t.Fatal(err)
	}
	if got := server(); got.ResolvedImage != "immich:v3.4.3" {
		t.Errorf("after editing .env: %q", got.ResolvedImage)
	}

	// A failure leaves the raw reference alone instead of guessing.
	fail = errors.New("env file missing")
	later = later.Add(time.Hour)
	if err := os.Chtimes(env, later, later); err != nil {
		t.Fatal(err)
	}
	if got := server(); got.ResolvedImage != "" {
		t.Errorf("unresolvable stack got %q", got.ResolvedImage)
	}
}

func TestCancelledLookupIsNotRemembered(t *testing.T) {
	calls := 0
	r := newImageResolver(func(ctx context.Context, _, _ string) (map[string]string, error) {
		calls++
		return map[string]string{"a": "x:1"}, ctx.Err()
	})
	s := ScannedStack{ComposeFile: "none", Services: map[string]ScannedSvc{"a": {Image: "x:$V"}}}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := r.imagesFor(ctx, s); err == nil {
		t.Fatal("want the cancellation")
	}
	if img, err := r.imagesFor(context.Background(), s); err != nil || img["a"] != "x:1" || calls != 2 {
		t.Errorf("img=%v err=%v calls=%d", img, err, calls)
	}
}
