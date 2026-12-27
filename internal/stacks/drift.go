package stacks

import (
	"context"
	"maps"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/rogalinski/hivedock/internal/compose"
	"github.com/rogalinski/hivedock/internal/docker"
)

// HashFunc computes per-service config hashes for a compose file. Injectable so
// the drift checker is testable without a real `docker compose`.
type HashFunc func(ctx context.Context, composeFile, projectDir string, joined map[string]string) (map[string]string, error)

// driftChecker computes and caches on-disk compose config hashes. Recomputing
// shells out to `docker compose config --hash`, so results are cached and only
// refreshed when the compose file or its .env changes (mtime-keyed), or when a
// container whose network is shared was replaced. This keeps
// List cheap even though it's called on every change/poll.
type driftChecker struct {
	hashFn HashFunc

	mu    sync.Mutex
	cache map[string]driftEntry // keyed by compose file path
}

type driftEntry struct {
	stamp  int64             // newest mtime (unix nanos) of composeFile + .env
	joined map[string]string // the container IDs the hashes were computed with
	hashes map[string]string // service -> hash ("" entry means "compute failed")
	ok     bool
}

func newDriftChecker(hashFn HashFunc) *driftChecker {
	if hashFn == nil {
		hashFn = compose.ConfigHashes
	}
	return &driftChecker{hashFn: hashFn, cache: map[string]driftEntry{}}
}

// hashesFor returns the on-disk per-service hashes for a stack, using the cache
// when the files are unchanged. ok=false means hashes couldn't be computed
// (e.g. compose CLI missing) — callers should then not claim drift.
func (d *driftChecker) hashesFor(ctx context.Context, s ScannedStack, joined map[string]string) (map[string]string, bool) {
	if s.ComposeFile == "" {
		return nil, false
	}
	stamp := newestMtime(s.ComposeFile, filepath.Join(s.Dir, ".env"))

	d.mu.Lock()
	if e, found := d.cache[s.ComposeFile]; found && e.stamp == stamp && maps.Equal(e.joined, joined) {
		d.mu.Unlock()
		return e.hashes, e.ok
	}
	d.mu.Unlock()

	hashes, err := d.hashFn(ctx, s.ComposeFile, s.Dir, joined)
	entry := driftEntry{stamp: stamp, joined: joined, hashes: hashes, ok: err == nil}

	if ctx.Err() != nil {
		return hashes, entry.ok // the caller went away; don't remember that as a failure
	}
	d.mu.Lock()
	d.cache[s.ComposeFile] = entry
	d.mu.Unlock()

	return hashes, entry.ok
}

// joinedNetworks finds the container behind each `network_mode: service:X`.
func joinedNetworks(s ScannedStack, containers []docker.Container) map[string]string {
	var joined map[string]string
	for name, def := range s.Services {
		if def.NetworkFrom == "" {
			continue
		}
		for _, ct := range containers {
			if !ct.Oneoff && ct.Project == s.Project && ct.Service == def.NetworkFrom {
				if joined == nil {
					joined = map[string]string{}
				}
				joined[name] = ct.ID
				break
			}
		}
	}
	return joined
}

// FileConfig is what the files on disk say about a stack's services right now.
type FileConfig struct {
	Hashes         map[string]string // service -> config hash
	Changed        int64             // newest change to a compose or env file (unix nanos)
	ComposeVersion string            // the Compose that computed Hashes ("" = unknown)
}

// drifted reports whether a running container no longer matches its file.
//
// Different Compose versions can hash the very same config differently, so after
// a Compose upgrade (ours, or a stack started by another tool) a hash mismatch
// alone proves nothing. In that case the files have to have changed since the
// container was created.
func (f FileConfig) drifted(service string, ct docker.Container) bool {
	hash, ok := f.Hashes[service]
	if !ok || ct.ConfigHash == "" || hash == ct.ConfigHash {
		return false
	}
	if f.ComposeVersion == "" || ct.ComposeVersion == "" || f.ComposeVersion == ct.ComposeVersion || ct.Created == 0 {
		return true
	}
	return f.Changed > time.Unix(ct.Created, 0).UnixNano()
}

// configChanged is when the stack's configuration files were last touched.
func configChanged(s ScannedStack) int64 {
	paths := []string{s.ComposeFile}
	for _, pattern := range []string{"*.yml", "*.yaml", "*.env", ".env*"} {
		m, _ := filepath.Glob(filepath.Join(s.Dir, pattern))
		paths = append(paths, m...)
	}
	return newestMtime(paths...)
}

func newestMtime(paths ...string) int64 {
	var newest int64
	for _, p := range paths {
		if info, err := os.Stat(p); err == nil {
			if m := info.ModTime().UnixNano(); m > newest {
				newest = m
			}
		}
	}
	return newest
}
