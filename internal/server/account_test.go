package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/rogalinski/hivedock/internal/auth"
)

// browser is a minimal cookie-keeping client.
type browser struct {
	t       *testing.T
	h       http.Handler
	cookies map[string]string
}

func (b *browser) do(method, path string, body any) *httptest.ResponseRecorder {
	b.t.Helper()
	payload, _ := json.Marshal(body)
	r := httptest.NewRequest(method, path, strings.NewReader(string(payload)))
	for k, v := range b.cookies {
		r.AddCookie(&http.Cookie{Name: k, Value: v})
	}
	r.Header.Set(csrfHeader, b.cookies[csrfCookie])
	rec := httptest.NewRecorder()
	b.h.ServeHTTP(rec, r)
	for _, c := range rec.Result().Cookies() {
		if b.cookies == nil {
			b.cookies = map[string]string{}
		}
		b.cookies[c.Name] = c.Value
	}
	return rec
}

func (b *browser) want(code int, method, path string, body any) *httptest.ResponseRecorder {
	b.t.Helper()
	rec := b.do(method, path, body)
	if rec.Code != code {
		b.t.Fatalf("%s %s = %d (%s), want %d", method, path, rec.Code, rec.Body, code)
	}
	return rec
}

type creds map[string]string

func TestTwoStepLogin(t *testing.T) {
	a := authTestServer(t)
	me := &browser{t: t, h: a.mux}
	me.want(200, "POST", "/api/auth/setup", creds{"username": "me", "password": "correct-horse", "token": a.setupToken})
	other := &browser{t: t, h: a.mux}
	other.want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})

	me.want(403, "POST", "/api/account/2fa/start", creds{"password": "wrong"})
	var setup struct{ Secret, URI string }
	if err := json.Unmarshal(me.want(200, "POST", "/api/account/2fa/start", creds{"password": "correct-horse"}).Body.Bytes(), &setup); err != nil {
		t.Fatal(err)
	}
	// Shown but not confirmed: still off, so nobody locks themselves out.
	me.want(403, "POST", "/api/account/2fa/enable", creds{"code": "000000x"})
	(&browser{t: t, h: a.mux}).want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})

	var on struct {
		RecoveryCodes []string `json:"recoveryCodes"`
	}
	rec := me.want(200, "POST", "/api/account/2fa/enable", creds{"code": auth.CodeAt(setup.Secret, time.Now())})
	if err := json.Unmarshal(rec.Body.Bytes(), &on); err != nil || len(on.RecoveryCodes) != recoveryCodeCount {
		t.Fatalf("recovery codes: %v %s", err, rec.Body)
	}
	me.want(200, "GET", "/api/account", nil)    // this browser stays in
	other.want(401, "GET", "/api/account", nil) // every other one is out

	fresh := &browser{t: t, h: a.mux}
	rec = fresh.want(401, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})
	if !strings.Contains(rec.Body.String(), `"needCode":true`) {
		t.Fatalf("login should ask for a code: %s", rec.Body)
	}
	if rec = fresh.want(401, "POST", "/api/auth/login", creds{"username": "me", "password": "bad", "code": "123456"}); strings.Contains(rec.Body.String(), "needCode") {
		t.Error("a wrong password must not reveal that two-step login is on")
	}
	fresh.want(401, "GET", "/api/stacks", nil)
	// The code that switched it on is spent; the next one works once.
	fresh.want(401, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse", "code": auth.CodeAt(setup.Secret, time.Now())})
	next := auth.CodeAt(setup.Secret, time.Now().Add(30*time.Second))
	fresh.want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse", "code": next})
	(&browser{t: t, h: a.mux}).want(401, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse", "code": next})

	// Each recovery code works once.
	rc := strings.ToUpper(on.RecoveryCodes[0])
	(&browser{t: t, h: a.mux}).want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse", "code": rc})
	(&browser{t: t, h: a.mux}).want(401, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse", "code": rc})
	if raw, _, _ := a.db.GetSetting(settingTOTP); strings.Contains(raw, auth.NormalizeRecoveryCode(on.RecoveryCodes[1])) {
		t.Error("recovery codes are stored readable")
	}

	me.want(403, "POST", "/api/account/2fa/disable", creds{"password": "correct-horse"}) // needs a code too
	me.want(204, "POST", "/api/account/2fa/disable", creds{"password": "correct-horse", "code": on.RecoveryCodes[1]})
	(&browser{t: t, h: a.mux}).want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})
}

func TestTwoStepGuessingIsLimitedAcrossAddresses(t *testing.T) {
	a := authTestServer(t)
	(&browser{t: t, h: a.mux}).want(200, "POST", "/api/auth/setup", creds{"username": "me", "password": "correct-horse", "token": a.setupToken})
	secret, _ := auth.NewTOTPSecret()
	if err := a.saveTOTP(&totpState{Secret: secret}); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 5; i++ {
		a.login.fail("2fa:me") // failures from five different addresses
	}
	(&browser{t: t, h: a.mux}).want(429, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse", "code": auth.CodeAt(secret, time.Now())})
}

func TestBrokenTwoStepStateFailsClosed(t *testing.T) {
	a := authTestServer(t)
	(&browser{t: t, h: a.mux}).want(200, "POST", "/api/auth/setup", creds{"username": "me", "password": "correct-horse", "token": a.setupToken})
	if err := a.db.SetSetting(settingTOTP, "{broken"); err != nil {
		t.Fatal(err)
	}
	(&browser{t: t, h: a.mux}).want(500, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})
	if err := ResetTwoFactor(a.db); err != nil {
		t.Fatal(err)
	}
	(&browser{t: t, h: a.mux}).want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})
}

func TestChangePassword(t *testing.T) {
	a := authTestServer(t)
	me, other := &browser{t: t, h: a.mux}, &browser{t: t, h: a.mux}
	me.want(200, "POST", "/api/auth/setup", creds{"username": "me", "password": "correct-horse", "token": a.setupToken})
	other.want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})
	me.want(403, "POST", "/api/account/password", creds{"password": "nope", "newPassword": "battery-staple"})
	me.want(400, "POST", "/api/account/password", creds{"password": "correct-horse", "newPassword": "short"})
	me.want(204, "POST", "/api/account/password", creds{"password": "correct-horse", "newPassword": "battery-staple"})
	me.want(200, "GET", "/api/account", nil)
	other.want(401, "GET", "/api/account", nil)
	other.want(401, "POST", "/api/auth/login", creds{"username": "me", "password": "correct-horse"})
	other.want(200, "POST", "/api/auth/login", creds{"username": "me", "password": "battery-staple"})
}

func TestActivityLogAndShellSwitch(t *testing.T) {
	a := authTestServer(t)
	me := &browser{t: t, h: a.mux}
	me.want(200, "POST", "/api/auth/setup", creds{"username": "me", "password": "correct-horse", "token": a.setupToken})
	(&browser{t: t, h: a.mux}).want(401, "POST", "/api/auth/login", creds{"username": "secret-typed-here", "password": "x"})
	me.do("DELETE", "/api/stacks/ghost", creds{"confirm": "ghost"})
	me.want(200, "PUT", "/api/settings", map[string]bool{"containerShell": false})
	if rec := me.want(403, "GET", "/api/containers/abc/exec", nil); !strings.Contains(rec.Body.String(), "turned off") {
		t.Errorf("shell: %s", rec.Body)
	}
	body := me.want(200, "GET", "/api/activity", nil).Body.String()
	for _, want := range []string{`"account.create"`, `"login.failed"`, `"stack.delete"`, `"ghost"`, `"settings.change"`, `"user":"me"`} {
		if !strings.Contains(body, want) {
			t.Errorf("activity log misses %s: %s", want, body)
		}
	}
	if strings.Contains(body, "secret-typed-here") {
		t.Error("a name typed at login must not be logged")
	}
	(&browser{t: t, h: a.mux}).want(401, "GET", "/api/activity", nil)
}
