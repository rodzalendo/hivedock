package registry

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// acceptManifests is the Accept header for manifest requests: multi-arch indexes
// first, then single manifests, in both OCI and Docker media types. We only need
// the digest from the HEAD response, so any of these is fine.
const acceptManifests = "application/vnd.oci.image.index.v1+json, " +
	"application/vnd.docker.distribution.manifest.list.v2+json, " +
	"application/vnd.oci.image.manifest.v1+json, " +
	"application/vnd.docker.distribution.manifest.v2+json"

// HostConfig is the optional per-registry configuration a caller can supply:
// credentials for private registries (§6.1) and TLS trust for self-signed
// homelab registries (§6.2). The zero value means anonymous + strict TLS.
type HostConfig struct {
	Username     string
	Password     string
	CABundlePath string // extra CA cert(s) to trust for this host
	Insecure     bool   // skip TLS verification for this host (homelab escape hatch)
}

// ConfigResolver returns the HostConfig for a registry host ("" fields = none).
type ConfigResolver func(host string) HostConfig

// Client talks to Docker Registry v2 APIs. Anonymous bearer-token auth by
// default, or per-registry credentials + TLS trust via a ConfigResolver. It
// caches per-repository tokens, limits concurrency per registry host, and backs
// off on 429/5xx (Docker Hub rate limits are real — see PLAN risk register).
type Client struct {
	http        *http.Client
	perHost     int           // max concurrent requests per registry host
	maxRetry    int           // retry attempts on 429/5xx/network error
	baseBackoff time.Duration // initial backoff (doubles each retry)
	resolve     ConfigResolver

	mu          sync.Mutex
	tokens      map[string]string        // "host|repo" -> bearer token
	sems        map[string]chan struct{} // host -> concurrency semaphore
	hostClients map[string]*http.Client  // host -> TLS-configured client (per §6.2)
}

// SetConfigResolver installs a per-registry credential/TLS resolver. Safe to call
// once at construction, before use.
func (c *Client) SetConfigResolver(r ConfigResolver) { c.resolve = r }

// hostConfig returns the resolved config for host (zero value if no resolver).
func (c *Client) hostConfig(host string) HostConfig {
	if c.resolve == nil {
		return HostConfig{}
	}
	return c.resolve(host)
}

// clientForHost returns the http.Client to use for host — the default one unless
// the host has custom TLS trust (a CA bundle or the insecure toggle), in which
// case a dedicated client is built and cached.
func (c *Client) clientForHost(host string) *http.Client {
	cfg := c.hostConfig(host)
	if cfg.CABundlePath == "" && !cfg.Insecure {
		return c.http
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if hc, ok := c.hostClients[host]; ok {
		return hc
	}
	tlsCfg := &tls.Config{InsecureSkipVerify: cfg.Insecure} //nolint:gosec // opt-in per-host homelab escape hatch (§6.2)
	if cfg.CABundlePath != "" {
		if pem, err := os.ReadFile(cfg.CABundlePath); err == nil {
			pool := x509.NewCertPool()
			if pool.AppendCertsFromPEM(pem) {
				tlsCfg.RootCAs = pool
			}
		}
	}
	hc := &http.Client{
		Timeout:   c.http.Timeout,
		Transport: &http.Transport{TLSClientConfig: tlsCfg},
	}
	c.hostClients[host] = hc
	return hc
}

// NewClient builds a Client. Pass nil to use a default http.Client; pass a
// custom one (e.g. with a mock Transport) for tests.
func NewClient(hc *http.Client) *Client {
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{
		http:        hc,
		perHost:     2, // per-registry concurrency limit (risk register)
		maxRetry:    3,
		baseBackoff: 500 * time.Millisecond,
		tokens:      map[string]string{},
		sems:        map[string]chan struct{}{},
		hostClients: map[string]*http.Client{},
	}
}

// Digest resolves the manifest digest for ref's tag via a HEAD request. This is
// the cheap path for mutable tags (`latest`): the digest changes when the image
// is republished. Uses "latest" if ref has no tag.
func (c *Client) Digest(ctx context.Context, ref Ref) (string, error) {
	reference := ref.Tag
	if ref.Digest != "" {
		reference = ref.Digest
	}
	if reference == "" {
		reference = "latest"
	}
	u := fmt.Sprintf("https://%s/v2/%s/manifests/%s", ref.Registry, ref.Repo, reference)
	resp, err := c.doAuthed(ctx, http.MethodHead, ref, u, acceptManifests)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("manifest HEAD %s: %s", ref, resp.Status)
	}
	d := resp.Header.Get("Docker-Content-Digest")
	if d == "" {
		return "", fmt.Errorf("manifest for %s has no Docker-Content-Digest", ref)
	}
	return d, nil
}

// Created resolves the build timestamp of ref's repository at `tag` by walking
// manifest → (index: first real platform manifest) → config blob `created`.
// Used as a sanity check on semver candidates: a "newer" version tag whose
// image was built long before the current one is a stale legacy tag (e.g.
// linuxserver's old Ubuntu-era 20.04.1), not an update.
func (c *Client) Created(ctx context.Context, ref Ref, tag string) (time.Time, error) {
	man, err := c.fetchManifest(ctx, ref, tag)
	if err != nil {
		return time.Time{}, err
	}

	// Multi-arch index: descend into the first genuine platform manifest
	// (attestation/provenance entries advertise architecture "unknown").
	if len(man.Manifests) > 0 {
		sub := ""
		for _, m := range man.Manifests {
			if m.Platform.Architecture != "" && m.Platform.Architecture != "unknown" {
				sub = m.Digest
				break
			}
		}
		if sub == "" {
			return time.Time{}, fmt.Errorf("index for %s:%s has no platform manifests", ref.Repo, tag)
		}
		if man, err = c.fetchManifest(ctx, ref, sub); err != nil {
			return time.Time{}, err
		}
	}
	if man.Config.Digest == "" {
		return time.Time{}, fmt.Errorf("manifest for %s:%s has no config", ref.Repo, tag)
	}

	u := fmt.Sprintf("https://%s/v2/%s/blobs/%s", ref.Registry, ref.Repo, man.Config.Digest)
	resp, err := c.doAuthed(ctx, http.MethodGet, ref, u, "application/json")
	if err != nil {
		return time.Time{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return time.Time{}, fmt.Errorf("config blob %s: %s", ref.Repo, resp.Status)
	}
	var cfg struct {
		Created time.Time `json:"created"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&cfg); err != nil {
		return time.Time{}, fmt.Errorf("decode config for %s:%s: %w", ref.Repo, tag, err)
	}
	return cfg.Created, nil
}

// manifestDoc is the union of an OCI/Docker image manifest and an index —
// whichever fields are present tell us which one we got.
type manifestDoc struct {
	Manifests []struct {
		Digest   string `json:"digest"`
		Platform struct {
			Architecture string `json:"architecture"`
			OS           string `json:"os"`
		} `json:"platform"`
	} `json:"manifests"`
	Config struct {
		Digest string `json:"digest"`
	} `json:"config"`
}

func (c *Client) fetchManifest(ctx context.Context, ref Ref, reference string) (manifestDoc, error) {
	u := fmt.Sprintf("https://%s/v2/%s/manifests/%s", ref.Registry, ref.Repo, reference)
	resp, err := c.doAuthed(ctx, http.MethodGet, ref, u, acceptManifests)
	if err != nil {
		return manifestDoc{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return manifestDoc{}, fmt.Errorf("manifest GET %s@%s: %s", ref.Repo, reference, resp.Status)
	}
	var doc manifestDoc
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil {
		return manifestDoc{}, fmt.Errorf("decode manifest %s@%s: %w", ref.Repo, reference, err)
	}
	return doc, nil
}

// Tags lists all tags for ref's repository, following v2 Link-header pagination.
//
// Pages are large because some projects publish a tag per commit: Immich has
// over 35,000, which took minutes at 100 per page. A registry that rejects the
// size gets asked again with a small one.
func (c *Client) Tags(ctx context.Context, ref Ref) ([]string, error) {
	first := fmt.Sprintf("https://%s/v2/%s/tags/list?n=", ref.Registry, ref.Repo)
	next := first + "1000"
	var all []string
	for next != "" {
		resp, err := c.doAuthed(ctx, http.MethodGet, ref, next, "application/json")
		if err != nil {
			return nil, err
		}
		if resp.StatusCode == http.StatusBadRequest && next == first+"1000" {
			resp.Body.Close()
			next = first + "100"
			continue
		}
		if resp.StatusCode != http.StatusOK {
			resp.Body.Close()
			return nil, fmt.Errorf("tags list %s: %s", ref.Repo, resp.Status)
		}
		var body struct {
			Tags []string `json:"tags"`
		}
		if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
			resp.Body.Close()
			return nil, fmt.Errorf("decode tags for %s: %w", ref.Repo, err)
		}
		link := resp.Header.Get("Link")
		resp.Body.Close()
		all = append(all, body.Tags...)
		next = nextPageURL(link, ref.Registry)
	}
	return all, nil
}

// doAuthed performs a request, transparently handling the v2 token challenge:
// it tries with any cached token, and on a 401 Bearer challenge fetches a fresh
// token, caches it, and retries once.
func (c *Client) doAuthed(ctx context.Context, method string, ref Ref, reqURL, accept string) (*http.Response, error) {
	scopeKey := ref.Registry + "|" + ref.Repo
	hc := c.clientForHost(ref.Registry)

	authHeader := ""
	if tok := c.getToken(scopeKey); tok != "" {
		authHeader = "Bearer " + tok
	}
	resp, err := c.attempt(ctx, method, ref.Registry, reqURL, accept, authHeader, hc)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusUnauthorized {
		return resp, nil
	}

	ch := parseChallenge(resp.Header.Get("WWW-Authenticate"))
	resp.Body.Close()
	if ch == nil {
		return nil, fmt.Errorf("registry %s returned 401 without a bearer challenge", ref.Registry)
	}
	token, err := c.fetchToken(ctx, ch, ref, hc)
	if err != nil {
		return nil, err
	}
	c.setToken(scopeKey, token)
	return c.attempt(ctx, method, ref.Registry, reqURL, accept, "Bearer "+token, hc)
}

// attempt sends one request (with per-host concurrency) using hc, retrying on
// 429/5xx and network errors with exponential backoff (honoring Retry-After on
// 429). authHeader, when non-empty, is the full Authorization header value.
func (c *Client) attempt(ctx context.Context, method, host, reqURL, accept, authHeader string, hc *http.Client) (*http.Response, error) {
	backoff := c.baseBackoff
	var lastErr error

	for i := 0; i <= c.maxRetry; i++ {
		release := c.acquire(host)
		req, err := http.NewRequestWithContext(ctx, method, reqURL, nil)
		if err != nil {
			release()
			return nil, err
		}
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		if authHeader != "" {
			req.Header.Set("Authorization", authHeader)
		}
		resp, err := hc.Do(req)
		release()

		switch {
		case err != nil:
			lastErr = err
		case resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500:
			wait := backoff
			if ra := resp.Header.Get("Retry-After"); ra != "" {
				if secs, e := strconv.Atoi(strings.TrimSpace(ra)); e == nil {
					wait = time.Duration(secs) * time.Second
				}
			}
			lastErr = fmt.Errorf("registry %s: %s", host, resp.Status)
			resp.Body.Close()
			if i == c.maxRetry {
				return nil, lastErr
			}
			if err := sleep(ctx, wait); err != nil {
				return nil, err
			}
			backoff *= 2
			continue
		default:
			return resp, nil
		}

		// Network error path: back off and retry.
		if i == c.maxRetry {
			break
		}
		if err := sleep(ctx, backoff); err != nil {
			return nil, err
		}
		backoff *= 2
	}
	return nil, fmt.Errorf("request to %s failed after %d attempts: %w", host, c.maxRetry+1, lastErr)
}

// fetchToken performs the OAuth2 token exchange for a Bearer challenge. When the
// registry (ref.Registry) has configured credentials, it authenticates the token
// request with HTTP Basic — the standard way to obtain a scoped token for a
// private repo (§6.1). Otherwise it's the anonymous exchange.
func (c *Client) fetchToken(ctx context.Context, ch *challenge, ref Ref, hc *http.Client) (string, error) {
	u, err := url.Parse(ch.realm)
	if err != nil {
		return "", fmt.Errorf("bad token realm %q: %w", ch.realm, err)
	}
	q := u.Query()
	if ch.service != "" {
		q.Set("service", ch.service)
	}
	if ch.scope != "" {
		q.Set("scope", ch.scope)
	}
	u.RawQuery = q.Encode()

	basic := ""
	if cfg := c.hostConfig(ref.Registry); cfg.Username != "" || cfg.Password != "" {
		basic = "Basic " + base64.StdEncoding.EncodeToString([]byte(cfg.Username+":"+cfg.Password))
	}
	resp, err := c.attempt(ctx, http.MethodGet, u.Host, u.String(), "application/json", basic, hc)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("token endpoint %s: %s", u.Host, resp.Status)
	}
	var body struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		return "", fmt.Errorf("decode token: %w", err)
	}
	if body.Token != "" {
		return body.Token, nil
	}
	if body.AccessToken != "" {
		return body.AccessToken, nil
	}
	return "", fmt.Errorf("token endpoint %s returned no token", u.Host)
}

func (c *Client) getToken(key string) string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.tokens[key]
}

func (c *Client) setToken(key, token string) {
	c.mu.Lock()
	c.tokens[key] = token
	c.mu.Unlock()
}

// acquire blocks until a concurrency slot for host is free, returning a release.
func (c *Client) acquire(host string) func() {
	c.mu.Lock()
	sem, ok := c.sems[host]
	if !ok {
		sem = make(chan struct{}, c.perHost)
		c.sems[host] = sem
	}
	c.mu.Unlock()

	sem <- struct{}{}
	return func() { <-sem }
}

// sleep waits for d or until ctx is cancelled.
func sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// challenge is a parsed WWW-Authenticate Bearer challenge.
type challenge struct {
	realm   string
	service string
	scope   string
}

// parseChallenge parses `Bearer realm="…",service="…",scope="…"`.
func parseChallenge(header string) *challenge {
	const prefix = "Bearer "
	if !strings.HasPrefix(header, prefix) {
		return nil
	}
	ch := &challenge{}
	for _, part := range splitParams(header[len(prefix):]) {
		eq := strings.IndexByte(part, '=')
		if eq < 0 {
			continue
		}
		key := strings.TrimSpace(part[:eq])
		val := strings.Trim(strings.TrimSpace(part[eq+1:]), `"`)
		switch key {
		case "realm":
			ch.realm = val
		case "service":
			ch.service = val
		case "scope":
			ch.scope = val
		}
	}
	if ch.realm == "" {
		return nil
	}
	return ch
}

// splitParams splits challenge params on commas that are not inside quotes.
func splitParams(s string) []string {
	var out []string
	var cur strings.Builder
	inQuotes := false
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case '"':
			inQuotes = !inQuotes
			cur.WriteByte(s[i])
		case ',':
			if inQuotes {
				cur.WriteByte(s[i])
			} else {
				out = append(out, cur.String())
				cur.Reset()
			}
		default:
			cur.WriteByte(s[i])
		}
	}
	if cur.Len() > 0 {
		out = append(out, cur.String())
	}
	return out
}

// nextPageURL extracts the `rel="next"` target from a v2 Link header and makes
// it absolute against the registry host. Returns "" when there is no next page.
func nextPageURL(link, host string) string {
	if link == "" {
		return ""
	}
	for _, part := range strings.Split(link, ",") {
		part = strings.TrimSpace(part)
		if !strings.Contains(part, `rel="next"`) {
			continue
		}
		start := strings.IndexByte(part, '<')
		end := strings.IndexByte(part, '>')
		if start < 0 || end < 0 || end <= start {
			continue
		}
		target := part[start+1 : end]
		if strings.HasPrefix(target, "http://") || strings.HasPrefix(target, "https://") {
			return target
		}
		return "https://" + host + target
	}
	return ""
}
