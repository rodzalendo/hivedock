// Package compose runs read-only `docker compose` subcommands. Phase 1 uses
// only `config --hash` for drift detection; the mutating runner (up/down/etc.)
// arrives in Phase 3. Compose operations always shell out — never a
// reimplementation (see docs/CLAUDE.md).
package compose

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os/exec"
	"strings"
	"sync"
	"time"
)

// ConfigHashes returns the canonical per-service config hash for a compose
// file, computed against the RESOLVED config (env interpolation included) —
// this is what Docker Compose stamps onto containers as
// com.docker.compose.config-hash, so it's the correct thing to diff for drift.
//
// It runs: docker compose -f <file> --project-directory <dir> config --hash '*'
// which prints "service<TAB>hash" lines and does not touch the daemon.
//
// joined maps a service that uses another service's network (network_mode:
// service:X) to X's container ID. Compose fills that ID in before it hashes a
// container, so without it such a service would look changed forever.
func ConfigHashes(ctx context.Context, composeFile, projectDir string, joined map[string]string) (map[string]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	args := []string{"compose", "-f", composeFile}
	var override []byte
	if len(joined) > 0 {
		services := map[string]any{}
		for name, id := range joined {
			services[name] = map[string]string{"network_mode": "container:" + id}
		}
		var err error
		if override, err = json.Marshal(map[string]any{"services": services}); err != nil { // JSON is valid YAML
			return nil, fmt.Errorf("network override: %w", err)
		}
		args = append(args, "-f", "-")
	}
	args = append(args, "--project-directory", projectDir, "config", "--hash", "*")
	cmd := exec.CommandContext(ctx, "docker", args...)
	cmd.Stdin = bytes.NewReader(override)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("docker compose config --hash: %w: %s", err, strings.TrimSpace(stderr.String()))
	}

	hashes := map[string]string{}
	sc := bufio.NewScanner(&stdout)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		// Output is "service<whitespace>hash".
		fields := strings.Fields(line)
		if len(fields) >= 2 {
			hashes[fields[0]] = fields[len(fields)-1]
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("scan config --hash output: %w", err)
	}
	return hashes, nil
}

// Images returns every service's image with variables filled in, exactly as
// Compose would use them. Services behind a profile are included.
func Images(ctx context.Context, composeFile, projectDir string) (map[string]string, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "docker", "compose", "-f", composeFile,
		"--project-directory", projectDir, "--profile", "*", "config", "--format", "json")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("docker compose config: %w: %s", err, strings.TrimSpace(stderr.String()))
	}
	// Only the images are decoded: the full output also holds the app's secrets.
	var doc struct {
		Services map[string]struct {
			Image string `json:"image"`
		} `json:"services"`
	}
	if err := json.Unmarshal(stdout.Bytes(), &doc); err != nil {
		return nil, fmt.Errorf("parse docker compose config output: %w", err)
	}
	images := make(map[string]string, len(doc.Services))
	for name, svc := range doc.Services {
		images[name] = svc.Image
	}
	return images, nil
}

var composeVersion struct {
	sync.Mutex
	v string
}

// Version returns the Compose version HiveDock runs ("" if it can't be asked).
// It can't change while we run, so a successful answer is kept.
func Version(ctx context.Context) string {
	composeVersion.Lock()
	defer composeVersion.Unlock()
	if composeVersion.v == "" {
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if out, err := exec.CommandContext(ctx, "docker", "compose", "version", "--short").Output(); err == nil {
			composeVersion.v = strings.TrimPrefix(strings.TrimSpace(string(out)), "v")
		}
	}
	return composeVersion.v
}
