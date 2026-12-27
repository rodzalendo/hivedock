package compose

import (
	"encoding/json"
	"fmt"
	"strings"
)

// progressEvent is one line of `docker compose --progress json`.
type progressEvent struct {
	ID      string `json:"id"`
	Text    string `json:"text"`
	Details string `json:"details"`
	Current int64  `json:"current"`
	Total   int64  `json:"total"`

	Error   bool   `json:"error"`
	Message string `json:"message"`
}

// plainLines turns a JSON progress line into the readable form people know from
// the terminal ("7d521a4de7e1 Downloading 2.1MB/11.6MB"). Compose's own plain
// output dropped the total size, and without it there is no honest percentage.
// Anything that isn't a progress event passes through untouched.
func plainLines(line string) []string {
	if !strings.HasPrefix(line, "{") {
		return []string{line}
	}
	var e progressEvent
	if err := json.Unmarshal([]byte(line), &e); err != nil {
		return []string{line}
	}
	switch {
	case e.Error && e.Message != "":
		return strings.Split(strings.TrimRight(e.Message, "\n"), "\n")
	case e.ID == "" || e.Text == "":
		return []string{line}
	case e.Total > 0:
		return []string{fmt.Sprintf(" %s %s %s/%s", e.ID, e.Text, humanSize(e.Current), humanSize(e.Total))}
	case e.Details != "" && e.Details != "0B":
		return []string{fmt.Sprintf(" %s %s %s", e.ID, e.Text, e.Details)}
	}
	return []string{fmt.Sprintf(" %s %s", e.ID, e.Text)}
}

func humanSize(n int64) string {
	switch {
	case n >= 1e9:
		return fmt.Sprintf("%.2fGB", float64(n)/1e9)
	case n >= 1e6:
		return fmt.Sprintf("%.1fMB", float64(n)/1e6)
	case n >= 1e3:
		return fmt.Sprintf("%.1fkB", float64(n)/1e3)
	}
	return fmt.Sprintf("%dB", n)
}
