package auth

import (
	"strings"
	"testing"
	"time"
)

func TestTOTPMatchesRFC6238(t *testing.T) {
	// RFC 6238 appendix B, SHA-1, truncated to 6 digits.
	secret := totpEncoding.EncodeToString([]byte("12345678901234567890"))
	for at, want := range map[int64]string{59: "287082", 1111111109: "081804", 1234567890: "005924", 2000000000: "279037"} {
		if _, ok := CheckTOTP(secret, want, time.Unix(at, 0), 0); !ok {
			t.Errorf("code %s refused at %d", want, at)
		}
	}
}

func TestTOTPWindowAndReplay(t *testing.T) {
	secret, err := NewTOTPSecret()
	if err != nil {
		t.Fatal(err)
	}
	key, _ := totpEncoding.DecodeString(secret)
	now := time.Unix(1_800_000_000, 0)
	step := now.Unix() / totpStep
	for off, want := range map[int64]bool{-2: false, -1: true, 0: true, 1: true, 2: false} {
		if _, ok := CheckTOTP(secret, totpCode(key, step+off), now, 0); ok != want {
			t.Errorf("offset %d: ok = %v, want %v", off, ok, want)
		}
	}
	code := totpCode(key, step)
	used, ok := CheckTOTP(secret, code[:3]+" "+code[3:], now, 0)
	if !ok {
		t.Fatal("a code typed with a space must work")
	}
	if _, ok := CheckTOTP(secret, code, now, used); ok {
		t.Error("the same code worked twice")
	}
	for _, bad := range []string{"", "12345", "abcdef"} {
		if _, ok := CheckTOTP(secret, bad, now, 0); ok {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, ok := CheckTOTP("", code, now, 0); ok {
		t.Error("empty secret accepted a code")
	}
}

func TestRecoveryCodes(t *testing.T) {
	codes, err := NewRecoveryCodes(8)
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{}
	for _, c := range codes {
		if len(c) != 11 || seen[c] {
			t.Errorf("bad or repeated code %q", c)
		}
		seen[c] = true
	}
	if NormalizeRecoveryCode(" "+strings.ToUpper(codes[0])+" ") != NormalizeRecoveryCode(codes[0]) {
		t.Error("typing style should not matter")
	}
	if !strings.HasPrefix(TOTPURI("ABC", "a b"), "otpauth://totp/HiveDock:a%20b?") {
		t.Error(TOTPURI("ABC", "a b"))
	}
}
