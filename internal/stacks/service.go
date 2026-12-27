package stacks

import (
	"context"
	"log/slog"

	"github.com/rogalinski/hivedock/internal/compose"
	"github.com/rogalinski/hivedock/internal/docker"
)

// ContainerLister is the read-only slice of the Docker client this package
// needs. Satisfied by *docker.Client; stubbed in tests.
type ContainerLister interface {
	ListContainers(ctx context.Context) ([]docker.Container, error)
}

// Manager produces the merged truth model on demand.
type Manager struct {
	stacksDir string
	docker    ContainerLister
	logger    *slog.Logger
	drift     *driftChecker
	images    *imageResolver
}

// NewManager builds the stacks manager. docker may be nil (e.g. daemon
// unavailable at startup); List then returns managed stacks with unknown status.
func NewManager(stacksDir string, dockerClient ContainerLister, logger *slog.Logger) *Manager {
	return &Manager{
		stacksDir: stacksDir,
		docker:    dockerClient,
		logger:    logger,
		drift:     newDriftChecker(nil),
		images:    newImageResolver(nil),
	}
}

// List returns all stacks (managed + external), merged with runtime state and
// drift flags.
func (s *Manager) List(ctx context.Context) ([]Stack, error) {
	scanned, err := Scan(s.stacksDir)
	if err != nil {
		return nil, err
	}

	containers, daemonOK := s.listContainers(ctx)

	// Drift only makes sense when we can compare against running containers.
	var files map[string]FileConfig
	if daemonOK {
		files = s.computeHashes(ctx, scanned, containers)
	}
	merged := Merge(scanned, containers, daemonOK, files)
	s.resolveImages(ctx, scanned, merged)
	return merged, nil
}

// computeHashes gathers on-disk config hashes for managed stacks (cached by
// file mtime). Failures are logged and skipped — a missing compose CLI must not
// break the listing, it just means no drift badges.
func (s *Manager) computeHashes(ctx context.Context, scanned []ScannedStack, containers []docker.Container) map[string]FileConfig {
	out := map[string]FileConfig{}
	version := compose.Version(ctx)
	for _, st := range scanned {
		if h, ok := s.drift.hashesFor(ctx, st, joinedNetworks(st, containers)); ok {
			out[st.Name] = FileConfig{Hashes: h, Changed: configChanged(st), ComposeVersion: version}
		}
	}
	return out
}

// Get returns a single stack by name (directory name for managed, project or
// container name for external), or false if not found.
func (s *Manager) Get(ctx context.Context, name string) (Stack, bool, error) {
	all, err := s.List(ctx)
	if err != nil {
		return Stack{}, false, err
	}
	for _, st := range all {
		if st.Name == name {
			return st, true, nil
		}
	}
	return Stack{}, false, nil
}

func (s *Manager) listContainers(ctx context.Context) ([]docker.Container, bool) {
	if s.docker == nil {
		return nil, false
	}
	containers, err := s.docker.ListContainers(ctx)
	if err != nil {
		s.logger.Warn("docker unavailable; showing on-disk stacks only", "err", err)
		return nil, false
	}
	return containers, true
}
