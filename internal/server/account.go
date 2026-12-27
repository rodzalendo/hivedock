package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/rogalinski/hivedock/internal/auth"
	"github.com/rogalinski/hivedock/internal/store"
)

// Two-step login. The secret has to be readable by the server to check a code,
// so it lives in the database like the other secrets there (SECURITY.md);
// recovery codes are stored only as hashes.

const (
	settingTOTP       = "totp"
	recoveryCodeCount = 8
	totpSetupWindow   = 10 * time.Minute
)

type totpState struct {
	Secret   string   `json:"secret"`
	LastStep int64    `json:"lastStep"`
	Recovery []string `json:"recovery"` // SHA-256 of unused codes
}

// pendingTOTP is a secret that was shown but not yet confirmed with a code.
type pendingTOTP struct {
	mu     sync.Mutex
	secret string
	at     time.Time
}

// totp returns the active two-step state, or nil when it is off. A read or parse
// failure is an error: it must never look like "off".
func (a *api) totp() (*totpState, error) {
	raw, ok, err := a.db.GetSetting(settingTOTP)
	if err != nil || !ok {
		return nil, err
	}
	var st totpState
	if err := json.Unmarshal([]byte(raw), &st); err != nil {
		return nil, err
	}
	if st.Secret == "" {
		return nil, errors.New("two-step login has no secret")
	}
	return &st, nil
}

func (a *api) saveTOTP(st *totpState) error {
	b, err := json.Marshal(st)
	if err != nil {
		return err
	}
	return a.db.SetSetting(settingTOTP, string(b))
}

// useSecondFactor checks an app code or a recovery code and spends it.
func (a *api) useSecondFactor(code string) (bool, error) {
	a.totpMu.Lock()
	defer a.totpMu.Unlock()
	st, err := a.totp()
	if err != nil || st == nil {
		return false, err
	}
	if step, ok := auth.CheckTOTP(st.Secret, code, time.Now(), st.LastStep); ok {
		st.LastStep = step
		return true, a.saveTOTP(st)
	}
	h := sha256hex([]byte(auth.NormalizeRecoveryCode(code)))
	for i, have := range st.Recovery {
		if have == h {
			st.Recovery = append(st.Recovery[:i], st.Recovery[i+1:]...)
			return true, a.saveTOTP(st)
		}
	}
	return false, nil
}

type accountResponse struct {
	TwoFactor     bool `json:"twoFactor"`
	RecoveryCodes int  `json:"recoveryCodes"` // unused ones left
	ViaProxy      bool `json:"viaProxy"`      // your proxy handles login
}

func (a *api) account(w http.ResponseWriter, r *http.Request) {
	if a.db == nil {
		writeError(w, http.StatusServiceUnavailable, "store unavailable")
		return
	}
	st, err := a.totp()
	if err != nil {
		a.accountFailed(w, err)
		return
	}
	_, proxy := a.trustedHeaderUser(r)
	resp := accountResponse{TwoFactor: st != nil, ViaProxy: proxy}
	if st != nil {
		resp.RecoveryCodes = len(st.Recovery)
	}
	writeJSON(w, http.StatusOK, resp)
}

func (a *api) accountFailed(w http.ResponseWriter, err error) {
	a.logger.Error("account", "err", err)
	writeError(w, http.StatusInternalServerError, "something went wrong; see the container log")
}

type accountBody struct {
	Password    string `json:"password"`
	NewPassword string `json:"newPassword"`
	Code        string `json:"code"`
}

// confirmIdentity re-checks the password, plus a code when two-step login is on
// and needCode is set. A stolen open browser tab must not be enough to change
// how you log in. Failures count toward the same limits as logins.
func (a *api) confirmIdentity(w http.ResponseWriter, r *http.Request, needCode bool) (accountBody, bool) {
	var body accountBody
	if a.db == nil {
		writeError(w, http.StatusServiceUnavailable, "store unavailable")
		return body, false
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return body, false
	}
	key := "account:" + a.clientIP(r)
	if d := a.login.retryAfter(key); d > 0 {
		writeError(w, http.StatusTooManyRequests, "too many attempts; try again later")
		return body, false
	}
	_, hash, err := a.db.AdminCredentials()
	if errors.Is(err, store.ErrNoAdmin) {
		writeError(w, http.StatusConflict, "there is no local account; your proxy handles login")
		return body, false
	}
	if err != nil {
		a.accountFailed(w, err)
		return body, false
	}
	// 403, not 401: the session is fine, and 401 would send the UI to the login page.
	if !auth.CheckPassword(hash, body.Password) {
		a.login.fail(key)
		time.Sleep(400 * time.Millisecond)
		writeError(w, http.StatusForbidden, "that password is wrong")
		return body, false
	}
	if needCode {
		st, err := a.totp()
		if err != nil {
			a.accountFailed(w, err)
			return body, false
		}
		if st != nil {
			ok, err := a.useSecondFactor(body.Code)
			if err != nil {
				a.accountFailed(w, err)
				return body, false
			}
			if !ok {
				a.login.fail(key)
				writeError(w, http.StatusForbidden, "that code is wrong or was already used")
				return body, false
			}
		}
	}
	a.login.reset(key)
	return body, true
}

// restartSessions logs every other browser out and keeps this one in.
func (a *api) restartSessions(w http.ResponseWriter, r *http.Request) error {
	if err := a.db.DeleteAllSessions(); err != nil {
		return err
	}
	return a.startSession(w, r)
}

func (a *api) changePassword(w http.ResponseWriter, r *http.Request) {
	body, ok := a.confirmIdentity(w, r, true)
	if !ok {
		return
	}
	if len(body.NewPassword) < auth.MinPasswordLen {
		writeError(w, http.StatusBadRequest, "password must be at least 8 characters")
		return
	}
	hash, err := auth.HashPassword(body.NewPassword)
	if err == nil {
		err = a.db.SetAdminPassword(hash)
	}
	if err == nil {
		err = a.restartSessions(w, r)
	}
	if err != nil {
		a.accountFailed(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *api) start2FA(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.confirmIdentity(w, r, false); !ok {
		return
	}
	if st, err := a.totp(); err != nil || st != nil {
		writeError(w, http.StatusConflict, "two-step login is already on")
		return
	}
	secret, err := auth.NewTOTPSecret()
	if err != nil {
		a.accountFailed(w, err)
		return
	}
	a.pending2FA.mu.Lock()
	a.pending2FA.secret, a.pending2FA.at = secret, time.Now()
	a.pending2FA.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]string{"secret": secret, "uri": auth.TOTPURI(secret, a.requestUser(r))})
}

// enable2FA turns two-step login on once a code proves the app is set up.
func (a *api) enable2FA(w http.ResponseWriter, r *http.Request) {
	var body accountBody
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || a.db == nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	a.pending2FA.mu.Lock()
	defer a.pending2FA.mu.Unlock()
	if a.pending2FA.secret == "" || time.Since(a.pending2FA.at) > totpSetupWindow {
		writeError(w, http.StatusConflict, "this setup expired; start again")
		return
	}
	step, ok := auth.CheckTOTP(a.pending2FA.secret, body.Code, time.Now(), 0)
	if !ok {
		writeError(w, http.StatusForbidden, "that code doesn't match; check that the clocks on your phone and server are right")
		return
	}
	codes, err := auth.NewRecoveryCodes(recoveryCodeCount)
	if err != nil {
		a.accountFailed(w, err)
		return
	}
	st := &totpState{Secret: a.pending2FA.secret, LastStep: step}
	for _, c := range codes {
		st.Recovery = append(st.Recovery, sha256hex([]byte(auth.NormalizeRecoveryCode(c))))
	}
	a.totpMu.Lock()
	err = a.saveTOTP(st)
	a.totpMu.Unlock()
	if err == nil {
		a.pending2FA.secret = ""
		err = a.restartSessions(w, r)
	}
	if err != nil {
		a.accountFailed(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string][]string{"recoveryCodes": codes})
}

func (a *api) disable2FA(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.confirmIdentity(w, r, true); !ok {
		return
	}
	if err := a.db.DeleteSetting(settingTOTP); err != nil {
		a.accountFailed(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// ResetTwoFactor turns two-step login off and logs everyone out. It backs the
// `hivedock reset-2fa` command, the way back in when phone and recovery codes
// are both lost: whoever can run it already controls the host.
func ResetTwoFactor(db *store.Store) error {
	if err := db.DeleteSetting(settingTOTP); err != nil {
		return err
	}
	if err := db.AddActivity(store.Activity{Action: "account.2fa.off", Target: "reset-2fa", User: "server"}); err != nil {
		return err
	}
	return db.DeleteAllSessions()
}

func (a *api) shellEnabled() bool {
	if a.db == nil {
		return true
	}
	v, ok, err := a.db.GetSetting(settingShell)
	return err == nil && (!ok || strings.TrimSpace(v) != "0")
}

const settingShell = "container_shell"
