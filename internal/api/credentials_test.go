package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/Yata-Dash/Yata-Dash/internal/logging"
	"github.com/Yata-Dash/Yata-Dash/internal/models"
)

const (
	credTestCookie  = "session=alice-session-1; remember=alice-remember"
	credTestCookie2 = "session=alice-session-2; remember=alice-remember"
)

type credEnv struct {
	t       *testing.T
	d       *Deps
	router  http.Handler
	session *http.Cookie
	logBuf  *bytes.Buffer
}

// newCredEnv builds a configured (login-protected) instance with two trackers
// on made-up hosts.
func newCredEnv(t *testing.T) *credEnv {
	t.Helper()
	resetCredPushLimiter()
	d := testDeps(t)
	var buf bytes.Buffer
	lg, err := logging.New("", logging.Trace, 1000, &buf, 1<<20, 1)
	if err != nil {
		t.Fatal(err)
	}
	d.Log = lg
	for _, tr := range []models.Tracker{
		{ID: "trk-a", Name: "Alpha", URL: "https://alpha.example.com", Type: "unit3d", Username: "alice", Enabled: true},
		{ID: "trk-b", Name: "Bravo", URL: "https://bravo.example.com", Type: "unit3d", Username: "alice", Enabled: true},
	} {
		if err := d.Cfg.AddTracker(tr); err != nil {
			t.Fatal(err)
		}
	}
	router := NewRouter(d)
	return &credEnv{t: t, d: d, router: router, session: configureAccount(t, router), logBuf: &buf}
}

func resetCredPushLimiter() {
	credPushLimiter.mu.Lock()
	credPushLimiter.byID = map[string][]time.Time{}
	credPushLimiter.mu.Unlock()
}

// do sends a request. bearer "" sends none; useSession adds the login cookie.
func (e *credEnv) do(method, path, body, bearer string, useSession bool, hdr ...string) *httptest.ResponseRecorder {
	e.t.Helper()
	var rd *strings.Reader
	if body != "" {
		rd = strings.NewReader(body)
	} else {
		rd = strings.NewReader("")
	}
	req := httptest.NewRequest(method, path, rd)
	req.Header.Set("Content-Type", "application/json")
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	if useSession {
		req.AddCookie(e.session)
	}
	for i := 0; i+1 < len(hdr); i += 2 {
		req.Header.Set(hdr[i], hdr[i+1])
	}
	rec := httptest.NewRecorder()
	e.router.ServeHTTP(rec, req)
	return rec
}

func (e *credEnv) mint(trackerID string) string {
	e.t.Helper()
	rec := e.do("POST", "/api/cred-tokens", `{"tracker_id":"`+trackerID+`","name":"test client"}`, "", true)
	if rec.Code != 200 {
		e.t.Fatalf("mint: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	if !strings.HasPrefix(out.Token, credTokenPrefix) || len(out.Token) != len(credTokenPrefix)+40 {
		e.e("token format = %q", out.Token)
	}
	return out.Token
}

func (e *credEnv) e(format string, a ...any) { e.t.Helper(); e.t.Errorf(format, a...) }

func pushBody(cookie string) string {
	b, _ := json.Marshal(map[string]string{"session_cookie": cookie, "source": "userscript"})
	return string(b)
}

func (e *credEnv) status(token string) (session, apiKey credState) {
	e.t.Helper()
	rec := e.do("GET", "/api/credentials/status", "", token, false)
	if rec.Code != 200 {
		e.t.Fatalf("status: %d %s", rec.Code, rec.Body.String())
	}
	var out struct {
		Session credState `json:"session"`
		APIKey  credState `json:"api_key"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return out.Session, out.APIKey
}

func TestCredPushIdempotent(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")

	rec := e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"changed":true`) {
		t.Fatalf("first push: %d %s", rec.Code, rec.Body.String())
	}
	if tr, _ := e.d.Cfg.Tracker("trk-a"); tr.SessionCookie != credTestCookie {
		t.Errorf("stored cookie = %q", tr.SessionCookie)
	}
	rec = e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false)
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"changed":false`) {
		t.Errorf("identical push: %d %s", rec.Code, rec.Body.String())
	}
	// Absent api_key leaves the key alone.
	if tr, _ := e.d.Cfg.Tracker("trk-a"); tr.APIKey != "" {
		t.Errorf("api key touched: %q", tr.APIKey)
	}
	if strings.Contains(e.logBuf.String(), "alice-session") {
		t.Errorf("cookie value reached the log:\n%s", e.logBuf.String())
	}
}

func TestCredTokenScope(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")

	// Every other route refuses a cred token with 403.
	for _, c := range []struct{ method, path string }{
		{"GET", "/api/trackers"},
		{"PUT", "/api/trackers/trk-a"},
		{"GET", "/api/summary"},
		{"GET", "/api/settings"},
		{"GET", "/api/cred-tokens"},
		{"POST", "/api/trackers/trk-a/userscript"},
		{"POST", "/api/config/export"},
	} {
		if rec := e.do(c.method, c.path, "{}", tok, false); rec.Code != http.StatusForbidden {
			t.Errorf("%s %s with cred token: %d, want 403", c.method, c.path, rec.Code)
		}
	}
	// Bound to one tracker.
	if rec := e.do("PUT", "/api/trackers/trk-b/credentials", pushBody(credTestCookie), tok, false); rec.Code != http.StatusForbidden {
		t.Errorf("push to other tracker: %d, want 403", rec.Code)
	}
	// The login session does not unlock the cred routes, nor does a read token.
	if rec := e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), "", true); rec.Code != http.StatusUnauthorized {
		t.Errorf("push with session only: %d, want 401", rec.Code)
	}
	readTok, _ := mintToken(t, e.d, "reader")
	if rec := e.do("GET", "/api/credentials/status", "", readTok, false); rec.Code != http.StatusUnauthorized {
		t.Errorf("status with read token: %d, want 401", rec.Code)
	}
	// Query-string tokens are not accepted.
	if rec := e.do("GET", "/api/credentials/status?token="+tok, "", "", false); rec.Code != http.StatusUnauthorized {
		t.Errorf("status with ?token=: %d, want 401", rec.Code)
	}
	// Status never carries the cookie itself.
	e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false)
	if body := e.do("GET", "/api/credentials/status", "", tok, false).Body.String(); strings.Contains(body, "alice-session") {
		t.Errorf("status leaks the cookie: %s", body)
	}
}

func TestCredPushValidation(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")
	for name, body := range map[string]string{
		"not json":     "nope",
		"empty":        `{}`,
		"blank cookie": `{"session_cookie":"  "}`,
		"crlf":         pushBody("session=x\r\nX-Injected: 1"),
		"masked":       pushBody(maskedKey),
		"too long":     pushBody("session=" + strings.Repeat("a", credCookieMax)),
	} {
		if rec := e.do("PUT", "/api/trackers/trk-a/credentials", body, tok, false); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: %d, want 400", name, rec.Code)
		}
	}
	if tr, _ := e.d.Cfg.Tracker("trk-a"); tr.SessionCookie != "" {
		t.Errorf("a rejected push was stored: %q", tr.SessionCookie)
	}
}

func TestCredPushCrossSiteAllowed(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")
	// A userscript manager's request can look cross-site; the cred route
	// ignores cookies, so it must still work…
	rec := e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false,
		"Origin", "chrome-extension://abcdef", "Sec-Fetch-Site", "cross-site")
	if rec.Code != 200 {
		t.Errorf("cross-site push: %d %s", rec.Code, rec.Body.String())
	}
	// …while the ordinary tracker save stays protected.
	rec = e.do("PUT", "/api/trackers/trk-a", `{"session_cookie":"x"}`, "", true,
		"Origin", "https://evil.example.net", "Sec-Fetch-Site", "cross-site")
	if rec.Code != http.StatusForbidden {
		t.Errorf("cross-site tracker save: %d, want 403", rec.Code)
	}
}

func TestCredPushRateLimit(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")
	for i := 0; i < credPushLimit; i++ {
		if rec := e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false); rec.Code != 200 {
			t.Fatalf("push %d: %d", i, rec.Code)
		}
	}
	if rec := e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false); rec.Code != http.StatusTooManyRequests {
		t.Errorf("push over the limit: %d, want 429", rec.Code)
	}
}

func TestCredStatusLifecycle(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")

	if s, k := e.status(tok); s.State != "missing" || k.State != "missing" {
		t.Fatalf("fresh tracker: session %q, api key %q; want missing", s.State, k.State)
	}

	e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie), tok, false)
	s, _ := e.status(tok)
	if s.State != "ok" || !s.PendingVerify || s.Fingerprint != fingerprint(credTestCookie) || len(s.Fingerprint) != fingerprintLen {
		t.Errorf("after push: %+v", s)
	}

	// The tracker serves its login page on the next scrape. Times are whole
	// seconds, so each step lands in a later second than the one before.
	_ = e.d.DB.RecordScrape("trk-a", time.Now().Add(-time.Hour), true, "") // an older success
	failAt := time.Now().Add(time.Second)
	_ = e.d.DB.RecordScrape("trk-a", failAt, false, "session_expired")
	s, _ = e.status(tok)
	if s.State != "outdated" || s.PendingVerify || s.Reason != "session_expired" || s.Since != rfc3339(failAt.Unix()) {
		t.Errorf("after failed scrape: %+v", s)
	}

	// A new cookie arrives: still outdated until a scrape confirms it.
	time.Sleep(2100 * time.Millisecond)
	e.do("PUT", "/api/trackers/trk-a/credentials", pushBody(credTestCookie2), tok, false)
	s, _ = e.status(tok)
	if s.State != "outdated" || !s.PendingVerify {
		t.Errorf("after second push: %+v; want outdated + pending_verify", s)
	}

	_ = e.d.DB.RecordScrape("trk-a", time.Now().Add(time.Minute), true, "")
	s, _ = e.status(tok)
	if s.State != "ok" || s.PendingVerify || s.Fingerprint != fingerprint(credTestCookie2) {
		t.Errorf("after confirming scrape: %+v", s)
	}
}

func TestCredTokensDieWithTracker(t *testing.T) {
	e := newCredEnv(t)
	tok := e.mint("trk-a")
	if rec := e.do("DELETE", "/api/trackers/trk-a", "", "", true); rec.Code != 200 {
		t.Fatalf("delete tracker: %d", rec.Code)
	}
	if rec := e.do("GET", "/api/credentials/status", "", tok, false); rec.Code != http.StatusUnauthorized {
		t.Errorf("token after tracker delete: %d, want 401", rec.Code)
	}
}

func TestUserscriptGeneration(t *testing.T) {
	e := newCredEnv(t)
	gen := func() (string, string) {
		rec := e.do("POST", "/api/trackers/trk-a/userscript", `{"yata_url":"http://192.0.2.1:8420"}`, "", true)
		if rec.Code != 200 {
			t.Fatalf("generate: %d %s", rec.Code, rec.Body.String())
		}
		js := rec.Body.String()
		i := strings.Index(js, `const TOKEN = "`)
		if i < 0 {
			t.Fatalf("no token in script:\n%s", js)
		}
		tok := js[i+len(`const TOKEN = "`):]
		return js, tok[:strings.IndexByte(tok, '"')]
	}
	js, tok1 := gen()
	for _, want := range []string{
		"// @match        https://alpha.example.com/*",
		"// @connect      192.0.2.1",
		"// @grant        GM_cookie",
		`const YATA_URL = "http://192.0.2.1:8420";`,
		"anonymous: true",
	} {
		if !strings.Contains(js, want) {
			t.Errorf("script missing %q", want)
		}
	}
	if rec := e.do("GET", "/api/credentials/status", "", tok1, false); rec.Code != 200 {
		t.Errorf("generated token rejected: %d", rec.Code)
	}

	// A manual token survives regeneration; the old script's token does not.
	manual := e.mint("trk-a")
	_, tok2 := gen()
	if tok2 == tok1 {
		t.Fatal("regeneration reused the token")
	}
	if rec := e.do("GET", "/api/credentials/status", "", tok1, false); rec.Code != http.StatusUnauthorized {
		t.Errorf("old script token after regenerate: %d, want 401", rec.Code)
	}
	for _, tk := range []string{tok2, manual} {
		if rec := e.do("GET", "/api/credentials/status", "", tk, false); rec.Code != 200 {
			t.Errorf("token %s… after regenerate: %d, want 200", tk[:10], rec.Code)
		}
	}

	// Refused without a session, and as a GET.
	if rec := e.do("POST", "/api/trackers/trk-a/userscript", `{}`, "", false); rec.Code != http.StatusUnauthorized {
		t.Errorf("generate without session: %d, want 401", rec.Code)
	}
	if rec := e.do("GET", "/api/trackers/trk-a/userscript", "", "", true); rec.Code == 200 {
		t.Error("GET generated a script")
	}
	if rec := e.do("POST", "/api/trackers/trk-a/userscript", `{"yata_url":"javascript:alert(1)"}`, "", true); rec.Code != http.StatusBadRequest {
		t.Errorf("bad yata_url: %d, want 400", rec.Code)
	}
}

func TestIsCredRoute(t *testing.T) {
	for path, want := range map[string]bool{
		"/api/credentials/status":           true,
		"/api/trackers/abc/credentials":     true,
		"/api/trackers//credentials":        false,
		"/api/trackers/a/b/credentials":     false,
		"/api/trackers/abc":                 false,
		"/api/trackers/abc/credentials/x":   false,
		"/api/credentials/status/../export": false,
	} {
		if got := isCredRoute(path); got != want {
			t.Errorf("isCredRoute(%q) = %v, want %v", path, got, want)
		}
	}
}
