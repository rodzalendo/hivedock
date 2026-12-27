package store

import (
	"fmt"
	"time"
)

// Activity is one line of the activity log.
type Activity struct {
	ID     int64  `json:"id"`
	At     string `json:"at"`
	User   string `json:"user,omitempty"`
	IP     string `json:"ip,omitempty"`
	Action string `json:"action"`
	Target string `json:"target,omitempty"`
	Error  string `json:"error,omitempty"`
}

const (
	activityKeep = 5000
	// Failed logins are capped separately: someone hammering the login page must
	// not be able to push real history out of the log.
	failedLoginKeep = 500
)

// ActionLoginFailed is the one action the store treats specially.
const ActionLoginFailed = "login.failed"

// AddActivity appends to the log and trims it.
func (s *Store) AddActivity(e Activity) error {
	if e.At == "" {
		e.At = time.Now().UTC().Format(time.RFC3339)
	}
	if _, err := s.db.Exec(`INSERT INTO activity (at, user, ip, action, target, error) VALUES (?, ?, ?, ?, ?, ?)`,
		e.At, e.User, e.IP, e.Action, e.Target, e.Error); err != nil {
		return fmt.Errorf("add activity: %w", err)
	}
	failed := e.Action == ActionLoginFailed
	keep := activityKeep
	if failed {
		keep = failedLoginKeep
	}
	if _, err := s.db.Exec(`DELETE FROM activity WHERE (action = ?1) = ?2 AND id NOT IN
		(SELECT id FROM activity WHERE (action = ?1) = ?2 ORDER BY id DESC LIMIT ?3)`,
		ActionLoginFailed, failed, keep); err != nil {
		return fmt.Errorf("trim activity: %w", err)
	}
	return nil
}

// ListActivity returns the newest entries first.
func (s *Store) ListActivity(limit int) ([]Activity, error) {
	rows, err := s.db.Query(`SELECT id, at, user, ip, action, target, error FROM activity ORDER BY id DESC LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list activity: %w", err)
	}
	defer rows.Close()
	out := []Activity{}
	for rows.Next() {
		var e Activity
		if err := rows.Scan(&e.ID, &e.At, &e.User, &e.IP, &e.Action, &e.Target, &e.Error); err != nil {
			return nil, fmt.Errorf("scan activity: %w", err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

// SetAdminPassword replaces the admin's password hash.
func (s *Store) SetAdminPassword(hash string) error {
	res, err := s.db.Exec(`UPDATE admin SET password_hash = ? WHERE id = 1`, hash)
	if err != nil {
		return fmt.Errorf("set password: %w", err)
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNoAdmin
	}
	return nil
}
