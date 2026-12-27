package stacks

import (
	"context"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/rogalinski/hivedock/internal/compose"
)

// resolveRetry is how long a failed lookup is remembered. The reason may lie
// outside the files we watch, so it has to be tried again eventually.
const resolveRetry = time.Minute

// ImageFunc returns the image of every service with variables filled in.
type ImageFunc func(ctx context.Context, composeFile, projectDir string) (map[string]string, error)

// imageResolver fills in images whose version lives in .env (x:${TAG}), so they
// can be checked for updates like any other. Compose itself does the filling in.
// Results are cached until the compose file or its .env changes.
type imageResolver struct {
	fn ImageFunc

	mu    sync.Mutex
	cache map[string]resolvedEntry // keyed by compose file path
}

type resolvedEntry struct {
	stamp  int64
	at     time.Time
	images map[string]string
	err    error
}

func newImageResolver(fn ImageFunc) *imageResolver {
	if fn == nil {
		fn = compose.Images
	}
	return &imageResolver{fn: fn, cache: map[string]resolvedEntry{}}
}

// HasVariable reports whether an image reference depends on a variable. "$" is
// not allowed in a real reference, so this can't misfire.
func HasVariable(image string) bool { return strings.Contains(image, "$") }

// imagesFor returns the filled-in images of a stack, or nil when none of its
// images use variables.
func (r *imageResolver) imagesFor(ctx context.Context, s ScannedStack) (map[string]string, error) {
	needed := false
	for _, svc := range s.Services {
		needed = needed || HasVariable(svc.Image)
	}
	if !needed {
		return nil, nil
	}
	stamp := newestMtime(s.ComposeFile, filepath.Join(s.Dir, ".env"))
	r.mu.Lock()
	e, found := r.cache[s.ComposeFile]
	r.mu.Unlock()
	if found && e.stamp == stamp && (e.err == nil || time.Since(e.at) < resolveRetry) {
		return e.images, e.err
	}
	images, err := r.fn(ctx, s.ComposeFile, s.Dir)
	if ctx.Err() != nil {
		return images, err // the caller went away; that says nothing about the files
	}
	r.mu.Lock()
	r.cache[s.ComposeFile] = resolvedEntry{stamp: stamp, at: time.Now(), images: images, err: err}
	r.mu.Unlock()
	return images, err
}

// resolveImages sets ResolvedImage on every service whose image uses variables.
// A stack that can't be resolved keeps its raw references, which the UI shows as
// not checked.
func (s *Manager) resolveImages(ctx context.Context, scanned []ScannedStack, merged []Stack) {
	byName := make(map[string]ScannedStack, len(scanned))
	for _, sc := range scanned {
		byName[sc.Name] = sc
	}
	for i := range merged {
		if merged[i].Origin != OriginManaged {
			continue
		}
		images, err := s.images.imagesFor(ctx, byName[merged[i].Name])
		if err != nil {
			s.logger.Debug("could not fill in image variables", "stack", merged[i].Name, "err", err)
			continue
		}
		for j := range merged[i].Services {
			svc := &merged[i].Services[j]
			if img := images[svc.Name]; HasVariable(svc.Image) && !HasVariable(img) {
				svc.ResolvedImage = img
			}
		}
	}
}
