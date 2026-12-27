package server

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/rogalinski/hivedock/internal/compose"
	"github.com/rogalinski/hivedock/internal/store"
)

// Operation phases. Everything the UI says about a running deploy or update
// comes from here: the browser never infers "done" from a timer or from a
// WebSocket message it may have missed.
const (
	phaseWaiting     = "waiting"
	phasePulling     = "pulling"
	phaseRestarting  = "restarting"
	phaseChecking    = "checking" // containers are up; watching that they stay up
	phaseOK          = "ok"
	phaseError       = "error"
	phaseInterrupted = "interrupted" // HiveDock stopped before the operation finished
)

// Operation kinds: an "update" came from the Updates page (and is listed there),
// an "action" is any other compose operation.
const (
	kindAction = "action"
	kindUpdate = "update"
)

const (
	operationsKey = "operations" // settings key holding the persisted operations
	maxOpLines    = 2000
)

// operation is the latest compose operation on one stack.
type operation struct {
	ID        string   `json:"id"`
	Host      string   `json:"host"`
	Stack     string   `json:"stack"`
	Action    string   `json:"action"`
	Service   string   `json:"service,omitempty"`
	Kind      string   `json:"kind"`
	Images    []string `json:"images,omitempty"`
	Phase     string   `json:"phase"`
	Percent   *int     `json:"percent,omitempty"` // download progress; nil when unknown
	Error     string   `json:"error,omitempty"`
	Note      string   `json:"note,omitempty"`      // finished, but worth a mention
	Undo      bool     `json:"undo,omitempty"`      // this operation restores the previous version
	AutoUndo  string   `json:"autoUndo,omitempty"`  // why HiveDock started this undo by itself
	Retryable bool     `json:"retryable,omitempty"` // the compose edits landed, so re-running the action is enough
	StartedAt string   `json:"startedAt"`
	EndedAt   string   `json:"endedAt,omitempty"`

	lines    []string
	progress pullProgress
}

func (o *operation) finished() bool {
	return o.Phase == phaseOK || o.Phase == phaseError || o.Phase == phaseInterrupted
}

// opTracker remembers the latest operation per host/stack. It is persisted at
// each start and finish (not per progress line), so a restart mid-operation is
// reported as interrupted instead of vanishing.
type opTracker struct {
	mu     sync.Mutex
	ops    map[string]*operation
	db     *store.Store // may be nil
	logger *slog.Logger
}

func newOpTracker(db *store.Store, logger *slog.Logger) *opTracker {
	t := &opTracker{ops: map[string]*operation{}, db: db, logger: logger}
	if db == nil {
		return t
	}
	raw, ok, err := db.GetSetting(operationsKey)
	if err != nil || !ok {
		return t
	}
	var saved []*operation
	if err := json.Unmarshal([]byte(raw), &saved); err != nil {
		logger.Warn("operations: ignoring unreadable saved state", "err", err)
		return t
	}
	for _, o := range saved {
		if !o.finished() {
			o.Phase = phaseInterrupted
			o.Percent = nil
			o.EndedAt = nowRFC3339()
		}
		t.ops[lockKey(o.Host, o.Stack)] = o
	}
	t.saveLocked()
	return t
}

func nowRFC3339() string { return time.Now().UTC().Format(time.RFC3339) }

// begin registers an operation, replacing the stack's previous one. The caller
// holds the per-stack lock, so the previous one is always finished.
func (t *opTracker) begin(o operation) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if o.StartedAt == "" {
		o.StartedAt = nowRFC3339()
	}
	t.ops[lockKey(o.Host, o.Stack)] = &o
	t.saveLocked()
}

// update mutates the operation with this id, if it is still the current one.
func (t *opTracker) update(host, stack, id string, save bool, fn func(*operation)) {
	t.mu.Lock()
	defer t.mu.Unlock()
	o := t.ops[lockKey(host, stack)]
	if o == nil || o.ID != id {
		return
	}
	fn(o)
	if save {
		t.saveLocked()
	}
}

// line feeds one output line into the operation. It reports whether the line
// belongs in the transcript: byte-counter lines only move the progress bar, as
// a large pull emits thousands of them.
func (t *opTracker) line(host, stack, id, line string) (keep bool) {
	keep = !isProgressBarLine(line)
	t.update(host, stack, id, false, func(o *operation) {
		if phase := o.progress.feed(line); phase != "" {
			o.Phase = phase
		}
		o.Percent = o.progress.percent()
		if keep {
			o.lines = append(o.lines, line)
			if len(o.lines) > maxOpLines {
				o.lines = append([]string(nil), o.lines[len(o.lines)-maxOpLines:]...)
			}
		}
	})
	return keep
}

// checkError is a problem HiveDock itself found; its own text is the message.
type checkError struct{ error }

func (t *opTracker) finish(host, stack, id, note string, err error) {
	t.update(host, stack, id, true, func(o *operation) {
		o.EndedAt = nowRFC3339()
		o.Percent = nil
		if err == nil {
			o.Phase = phaseOK
			o.Note = note
			return
		}
		o.Phase = phaseError
		o.Error = failureMessage(o.lines, err)
		var own checkError
		if errors.As(err, &own) {
			o.Error = own.Error()
		}
	})
}

// failureMessage prefers the last real line docker printed ("manifest unknown",
// "port is already allocated") over the bare exit status.
func failureMessage(lines []string, err error) string {
	for i := len(lines) - 1; i >= 0; i-- {
		if l := strings.TrimSpace(lines[i]); l != "" {
			return l
		}
	}
	return err.Error()
}

func (t *opTracker) list() []operation {
	t.mu.Lock()
	defer t.mu.Unlock()
	out := make([]operation, 0, len(t.ops))
	for _, o := range t.ops {
		c := *o
		c.lines = nil
		c.progress = pullProgress{}
		out = append(out, c)
	}
	sort.Slice(out, func(i, j int) bool {
		return lockKey(out[i].Host, out[i].Stack) < lockKey(out[j].Host, out[j].Stack)
	})
	return out
}

func (t *opTracker) get(host, stack string) (operation, []string, bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	o := t.ops[lockKey(host, stack)]
	if o == nil {
		return operation{}, nil, false
	}
	c := *o
	c.progress = pullProgress{}
	return c, append([]string{}, o.lines...), true
}

// clearFinished forgets finished updates. okOnly keeps failures, so starting a
// new batch never hides an earlier failure nobody has dealt with.
func (t *opTracker) clearFinished(okOnly bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	for k, o := range t.ops {
		if o.Kind == kindUpdate && o.finished() && (!okOnly || o.Phase == phaseOK) {
			delete(t.ops, k)
		}
	}
	t.saveLocked()
}

func (t *opTracker) saveLocked() {
	if t.db == nil {
		return
	}
	list := make([]*operation, 0, len(t.ops))
	for _, o := range t.ops {
		list = append(list, o)
	}
	b, err := json.Marshal(list)
	if err == nil {
		err = t.db.SetSetting(operationsKey, string(b))
	}
	if err != nil {
		t.logger.Warn("operations: save state", "err", err)
	}
}

// --- parsing compose's plain progress output ---

var (
	// " 13716412c0fe Downloading [====>     ]  1.049MB/8.566MB"
	layerLine = regexp.MustCompile(`^\s*([0-9a-f]{12}) (.+?)\s*$`)
	byteCount = regexp.MustCompile(`([\d.]+)\s*([kKMGT]?B)/([\d.]+)\s*([kKMGT]?B)$`)
	// " Container app-1  Recreate"; networks and volumes precede containers.
	resourceLine = regexp.MustCompile(`^\s*(Container|Network|Volume) \S+\s+\S+`)
	imageLine    = regexp.MustCompile(`^\s*\S.* Pulling\s*$`)
)

func isProgressBarLine(line string) bool {
	m := layerLine.FindStringSubmatch(line)
	return m != nil && (strings.HasPrefix(m[2], "Downloading") || strings.HasPrefix(m[2], "Extracting"))
}

// pullProgress turns compose's per-layer lines into one percentage. Every layer
// counts equally: layer sizes only become known once each download begins, so
// weighting by bytes would make the bar jump backwards.
type pullProgress struct {
	layers map[string]float64
	best   int
}

// feed consumes a line and returns the phase it implies ("" = no change).
func (p *pullProgress) feed(line string) string {
	if resourceLine.MatchString(line) {
		return phaseRestarting
	}
	m := layerLine.FindStringSubmatch(line)
	if m == nil {
		if imageLine.MatchString(line) {
			return phasePulling
		}
		return ""
	}
	if p.layers == nil {
		p.layers = map[string]float64{}
	}
	id, status := m[1], m[2]
	done := p.layers[id]
	switch {
	case strings.HasPrefix(status, "Pull complete"), strings.HasPrefix(status, "Already exists"):
		done = 1
	case strings.HasPrefix(status, "Download complete"), strings.HasPrefix(status, "Verifying"), strings.HasPrefix(status, "Extracting"):
		done = max(done, 0.9)
	case strings.HasPrefix(status, "Downloading"):
		done = max(done, 0.9*downloadFraction(status))
	}
	p.layers[id] = done
	return phasePulling
}

// percent is nil until layers are known, never goes backwards, and stops at 99:
// only the operation finishing means finished.
func (p *pullProgress) percent() *int {
	if len(p.layers) == 0 {
		return nil
	}
	sum := 0.0
	for _, v := range p.layers {
		sum += v
	}
	p.best = max(p.best, min(99, int(100*sum/float64(len(p.layers)))))
	v := p.best
	return &v
}

func downloadFraction(status string) float64 {
	m := byteCount.FindStringSubmatch(status)
	if m == nil {
		return 0
	}
	cur, total := parseSize(m[1], m[2]), parseSize(m[3], m[4])
	if total <= 0 {
		return 0
	}
	return min(1, cur/total)
}

func parseSize(num, unit string) float64 {
	n, err := strconv.ParseFloat(num, 64)
	if err != nil {
		return 0
	}
	switch strings.ToUpper(unit) {
	case "KB":
		return n * 1e3
	case "MB":
		return n * 1e6
	case "GB":
		return n * 1e9
	case "TB":
		return n * 1e12
	}
	return n
}

// startPhase is what an operation is doing before compose prints anything.
func startPhase(action string) string {
	switch compose.Action(action) {
	case compose.ActionPull, compose.ActionUpdate:
		return phasePulling
	default:
		return phaseRestarting
	}
}

// --- handlers ---

type operationsResponse struct {
	Operations []operation `json:"operations"`
	Checking   bool        `json:"checking"` // a registry check is running
	Undo       []undoPoint `json:"undo"`     // updates that can still be undone
	AutoUndo   []string    `json:"autoUndo"` // stacks that go back by themselves when an update fails
}

// listOperations is the browser's source of truth for what is running. It is
// polled while anything is active, and works the same after a page reload.
func (a *api) listOperations(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, operationsResponse{Operations: a.ops.list(), Checking: a.checking.Load(), Undo: a.listUndo(), AutoUndo: a.autoUndoStacks()})
}

// operationLog returns the transcript of a stack's latest operation, so the
// Operation pane can fill in output it missed.
func (a *api) operationLog(w http.ResponseWriter, r *http.Request) {
	host := r.URL.Query().Get("host")
	if host == "" {
		host = "local"
	}
	o, lines, ok := a.ops.get(host, r.URL.Query().Get("stack"))
	if !ok {
		writeError(w, http.StatusNotFound, "no operation recorded for this stack")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"id": o.ID, "lines": lines})
}

// dismissOperations clears finished updates from the Updates page.
func (a *api) dismissOperations(w http.ResponseWriter, r *http.Request) {
	a.ops.clearFinished(false)
	w.WriteHeader(http.StatusNoContent)
}
