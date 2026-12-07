// credentials.go — credential-push tokens and the two routes they unlock.
//
// A cred token ("yatac_" + 40 hex chars) is bound to ONE tracker and accepted
// on exactly two routes:
//
//	PUT /api/trackers/{id}/credentials  — replace that tracker's session
//	                                       cookie and/or API key
//	GET /api/credentials/status         — is what Yata holds still working?
//
// Everywhere else a request carrying one is refused with 403 (credTokenGate),
// so a leaked token can overwrite one tracker's credentials and learn whether
// they are stale, and nothing more. No route ever returns a stored credential;
// status exposes only a 12-hex-char fingerprint of it.
//
// These routes authenticate by bearer token alone and never look at the login
// cookie, so cross-site request forgery has nothing to ride on — which is why
// they are the one exemption from blockCrossSite. A userscript manager's
// requests can carry an extension Origin that would otherwise be refused.
//
// Only the SHA-256 hash of a token is stored; management (list/create/revoke,
// and the userscript generator in userscript.go) sits behind the session.
package api

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/Yata-Dash/Yata-Dash/internal/models"
	"github.com/Yata-Dash/Yata-Dash/internal/store"
)

// credTokenPrefix marks credential-push tokens. It deliberately does not
// start with tokenPrefix ("yata_"), so a cred token can never be mistaken for
// a read token by tokenFromRequest.
const credTokenPrefix = "yatac_"

const (
	credCookieMax  = 8 << 10 // a Cookie header past 8 KB is not a session
	credAPIKeyMax  = 1 << 10
	credBodyMax    = 16 << 10
	credPushLimit  = 30 // pushes per token per credPushWindow
	credPushWindow = time.Hour
	// fingerprintLen hex chars of SHA-256: enough to notice a change, far too
	// few to help anyone reconstruct the credential.
	fingerprintLen = 12
)

func registerCredTokens(r chi.Router, d *Deps) {
	r.Get("/cred-tokens", listCredTokens(d))
	r.Post("/cred-tokens", createCredToken(d))
	r.Delete("/cred-tokens/{id}", deleteCredToken(d))
	r.Post("/trackers/{id}/userscript", generateUserscript(d))
}

// registerCredRoutes mounts the two token-authenticated routes. They sit in
// their own group: the login session does not work here, and on an instance
// with no account they still require a token.
func registerCredRoutes(r chi.Router, d *Deps) {
	r.Group(func(cr chi.Router) {
		cr.Use(requireCredToken(d))
		cr.Put("/trackers/{id}/credentials", pushCredentials(d))
		cr.Get("/credentials/status", credentialStatus(d))
	})
}

// isCredRoute reports whether path is one of the two cred-token routes.
func isCredRoute(path string) bool {
	if path == "/api/credentials/status" {
		return true
	}
	rest, ok := strings.CutPrefix(path, "/api/trackers/")
	if !ok {
		return false
	}
	id, ok := strings.CutSuffix(rest, "/credentials")
	return ok && id != "" && !strings.Contains(id, "/")
}

// credTokenFromRequest returns a presented cred token. Bearer only: no query
// parameter (query strings end up in logs) and no X-Api-Token.
func credTokenFromRequest(r *http.Request) string {
	h := r.Header.Get("Authorization")
	if !strings.HasPrefix(h, "Bearer ") {
		return ""
	}
	if t := strings.TrimSpace(strings.TrimPrefix(h, "Bearer ")); strings.HasPrefix(t, credTokenPrefix) {
		return t
	}
	return ""
}

// credTokenGate refuses a cred token on every route but the two it is for —
// with 403, so a misconfigured client learns why rather than seeing a 401 it
// might read as "token revoked".
func credTokenGate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if credTokenFromRequest(r) != "" && !isCredRoute(r.URL.Path) {
			jsonError(w, "cred_token_not_allowed", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

type credTokenKey struct{}

// requireCredToken authenticates a cred route by token alone.
func requireCredToken(d *Deps) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			token := credTokenFromRequest(r)
			if token == "" {
				jsonError(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			// Looked up by hash: the presented value never reaches the
			// database, and a timing difference in the index lookup says
			// nothing about the plaintext.
			rec, ok, err := d.DB.CredTokenByHash(hashToken(token))
			if err != nil {
				jsonError(w, "store_error", http.StatusInternalServerError)
				return
			}
			if !ok {
				jsonError(w, "unauthorized", http.StatusUnauthorized)
				return
			}
			if now := time.Now(); now.Sub(time.Unix(rec.LastUsedAt, 0)) >= tokenTouchMinAge {
				_ = d.DB.TouchCredToken(rec.ID, now)
			}
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), credTokenKey{}, rec)))
		})
	}
}

func credTokenOf(r *http.Request) store.CredToken {
	rec, _ := r.Context().Value(credTokenKey{}).(store.CredToken)
	return rec
}

// ── Push rate limit ─────────────────────────────────────────────────────────

// credPushLimiter keeps each token's push times in the current window. In
// memory: a restart forgets it, which costs at most one extra window.
var credPushLimiter = struct {
	mu   sync.Mutex
	byID map[string][]time.Time
}{byID: map[string][]time.Time{}}

func allowCredPush(tokenID string, now time.Time) bool {
	credPushLimiter.mu.Lock()
	defer credPushLimiter.mu.Unlock()
	cut := now.Add(-credPushWindow)
	kept := credPushLimiter.byID[tokenID][:0]
	for _, t := range credPushLimiter.byID[tokenID] {
		if t.After(cut) {
			kept = append(kept, t)
		}
	}
	if len(kept) >= credPushLimit {
		credPushLimiter.byID[tokenID] = kept
		return false
	}
	credPushLimiter.byID[tokenID] = append(kept, now)
	return true
}

// ── PUT /api/trackers/{id}/credentials ──────────────────────────────────────

type credPushBody struct {
	SessionCookie *string `json:"session_cookie"`
	APIKey        *string `json:"api_key"`
	Source        string  `json:"source"`
	CapturedAt    string  `json:"captured_at"` // informational; not stored
}

// validCredValue rejects control characters. A cookie is sent verbatim as a
// Cookie header, so a CR or LF here would be header injection on every scrape.
func validCredValue(v string, max int) bool {
	if v == "" || len(v) > max || v == maskedKey {
		return false
	}
	for _, c := range v {
		if c < 0x20 || c == 0x7f {
			return false
		}
	}
	return true
}

func pushCredentials(d *Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tok := credTokenOf(r)
		id := chi.URLParam(r, "id")
		if id != tok.TrackerID {
			jsonError(w, "token_bound_to_other_tracker", http.StatusForbidden)
			return
		}
		if _, ok := d.Cfg.Tracker(id); !ok {
			jsonError(w, "tracker not found", http.StatusNotFound)
			return
		}
		now := time.Now()
		if !allowCredPush(tok.ID, now) {
			w.Header().Set("Retry-After", "3600")
			jsonError(w, "rate_limited", http.StatusTooManyRequests)
			return
		}
		var p credPushBody
		if err := json.NewDecoder(io.LimitReader(r.Body, credBodyMax)).Decode(&p); err != nil {
			jsonError(w, "invalid JSON", http.StatusBadRequest)
			return
		}
		var cookie, key *string
		if p.SessionCookie != nil {
			v := strings.TrimSpace(*p.SessionCookie)
			if !validCredValue(v, credCookieMax) {
				jsonError(w, "invalid_session_cookie", http.StatusBadRequest)
				return
			}
			cookie = &v
		}
		if p.APIKey != nil {
			v := strings.TrimSpace(*p.APIKey)
			if !validCredValue(v, credAPIKeyMax) {
				jsonError(w, "invalid_api_key", http.StatusBadRequest)
				return
			}
			key = &v
		}
		if cookie == nil && key == nil {
			jsonError(w, "nothing_to_update", http.StatusBadRequest)
			return
		}

		// Same write path as the tracker form (applyPayload), restricted to
		// the two credential fields.
		var cookieChanged, keyChanged bool
		saved, err := d.Cfg.EditTracker(id, func(t *models.Tracker) error {
			cookieChanged = cookie != nil && *cookie != t.SessionCookie
			keyChanged = key != nil && *key != t.APIKey
			if cookieChanged || keyChanged {
				applyPayload(t, trackerPayload{SessionCookie: cookie, APIKey: key})
			}
			return nil
		})
		if err != nil {
			jsonError(w, "tracker not found", http.StatusNotFound)
			return
		}
		source := sanitizeSource(p.Source)
		if cookieChanged {
			_ = d.DB.RecordCredentialPush(id, "session", source, now)
		}
		if keyChanged {
			_ = d.DB.RecordCredentialPush(id, "api_key", source, now)
		}
		if cookieChanged || keyChanged {
			// Never the value — only which half changed and through what.
			d.logInfof("credentials: %s updated %s via cred token %s (%s)",
				saved.Name, changedWhat(cookieChanged, keyChanged), tok.Prefix, source)
		}
		jsonOK(w, map[string]any{
			"ok":          true,
			"changed":     cookieChanged || keyChanged,
			"has_session": strings.TrimSpace(saved.SessionCookie) != "",
			"has_key":     strings.TrimSpace(saved.APIKey) != "",
			"updated_at":  now.UTC().Format(time.RFC3339),
		})
	}
}

func changedWhat(cookie, key bool) string {
	switch {
	case cookie && key:
		return "session cookie and API key"
	case cookie:
		return "session cookie"
	default:
		return "API key"
	}
}

// sanitizeSource keeps the client's self-description loggable: short, plain.
func sanitizeSource(s string) string {
	s = strings.TrimSpace(s)
	if s == "" {
		return "api"
	}
	var b strings.Builder
	for _, c := range s {
		if b.Len() >= 32 {
			break
		}
		if c == '-' || c == '_' || c == '.' || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') {
			b.WriteRune(c)
		}
	}
	if b.Len() == 0 {
		return "api"
	}
	return b.String()
}

// ── GET /api/credentials/status ─────────────────────────────────────────────

// credState is one credential's health as the status route reports it.
type credState struct {
	// State: "missing" (nothing stored), "ok" (not known to be failing) or
	// "outdated" (the tracker rejected it on the latest attempt).
	State       string `json:"state"`
	Since       string `json:"since,omitempty"`  // RFC 3339; outdated only
	Reason      string `json:"reason,omitempty"` // failure kind; outdated only
	Fingerprint string `json:"fingerprint,omitempty"`
	// CheckedAt is the latest attempt that used this credential ("" = none).
	CheckedAt string `json:"checked_at,omitempty"`
	// PendingVerify: a push arrived after the latest attempt, so State still
	// describes the previous value. A bad push therefore can't clear an alert.
	PendingVerify bool `json:"pending_verify"`
	// Verifiable is false when Yata never uses this credential (scraping off
	// for the tracker), so the state can never change from a check.
	Verifiable bool `json:"verifiable"`
}

func fingerprint(v string) string {
	sum := sha256.Sum256([]byte(v))
	return hex.EncodeToString(sum[:])[:fingerprintLen]
}

func rfc3339(unix int64) string {
	if unix <= 0 {
		return ""
	}
	return time.Unix(unix, 0).UTC().Format(time.RFC3339)
}

// apiKeyRejected reports whether an API failure kind means the key itself was
// refused, as opposed to the tracker being down or slow.
func apiKeyRejected(kind string) bool {
	return kind == "http_401" || kind == "http_403"
}

func credentialStatus(d *Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		tok := credTokenOf(r)
		t, ok := d.Cfg.Tracker(tok.TrackerID)
		if !ok {
			jsonError(w, "tracker not found", http.StatusNotFound)
			return
		}
		session, err := sessionState(d, t)
		if err != nil {
			jsonError(w, "store_error", http.StatusInternalServerError)
			return
		}
		apiKey, err := apiKeyState(d, t)
		if err != nil {
			jsonError(w, "store_error", http.StatusInternalServerError)
			return
		}
		jsonOK(w, map[string]any{"tracker_id": t.ID, "session": session, "api_key": apiKey})
	}
}

// sessionState derives the cookie's state from the scrape log — the same
// record that drives the "Session cookie expired" alert (cookieExpired), so
// the two can never disagree. Test-button scrapes write to it too.
func sessionState(d *Deps, t models.Tracker) (credState, error) {
	cookie := strings.TrimSpace(t.SessionCookie)
	if cookie == "" {
		return credState{State: "missing"}, nil
	}
	s := credState{State: "ok", Fingerprint: fingerprint(cookie), Verifiable: scrapeUsesCookie(d, t)}
	h, err := d.DB.GetScrapeHealth(t.ID)
	if err != nil {
		return s, err
	}
	s.CheckedAt = rfc3339(h.LastAt)
	if cookieExpired(h) {
		s.State, s.Reason = "outdated", h.LastKind
		since, err := d.DB.ScrapeFailingSince(t.ID)
		if err != nil {
			return s, err
		}
		s.Since = rfc3339(since)
	}
	pushed, err := d.DB.CredentialPushedAt(t.ID, "session")
	if err != nil {
		return s, err
	}
	s.PendingVerify = pushed > 0 && pushed >= h.LastAt
	return s, nil
}

// scrapeUsesCookie mirrors addScrapeSignals' list of reasons a tracker is
// never scraped.
func scrapeUsesCookie(d *Deps, t models.Tracker) bool {
	rs := d.Reg.ResolveScrape(t.URL, t.Type)
	return !(rs.SkipHTMLScrape || rs.DisableScraping || rs.OptedOut ||
		d.Cfg.Settings().APIOnlyMode || t.APIOnly)
}

// apiKeyState derives the key's state from the API channel's last recorded
// outcome (tracker_checks), written by both refreshes and the Test button.
func apiKeyState(d *Deps, t models.Tracker) (credState, error) {
	key := strings.TrimSpace(t.APIKey)
	if key == "" {
		return credState{State: "missing"}, nil
	}
	s := credState{State: "ok", Fingerprint: fingerprint(key), Verifiable: true}
	checks, err := d.DB.Checks()
	if err != nil {
		return s, err
	}
	var lastAt int64
	if c, ok := checks[t.ID]["api"]; ok {
		lastAt = c.At
		s.CheckedAt = rfc3339(c.At)
		if c.Status == "fail" && apiKeyRejected(c.Detail) {
			s.State, s.Reason, s.Since = "outdated", c.Detail, rfc3339(c.At)
		}
	}
	pushed, err := d.DB.CredentialPushedAt(t.ID, "api_key")
	if err != nil {
		return s, err
	}
	s.PendingVerify = pushed > 0 && pushed >= lastAt
	return s, nil
}

// ── Token management (session-authenticated) ────────────────────────────────

type credTokenView struct {
	ID          string `json:"id"`
	TrackerID   string `json:"tracker_id"`
	TrackerName string `json:"tracker_name"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Prefix      string `json:"prefix"`
	CreatedAt   int64  `json:"created_at"`
	LastUsedAt  int64  `json:"last_used_at"`
}

func toCredTokenView(d *Deps, t store.CredToken) credTokenView {
	v := credTokenView{ID: t.ID, TrackerID: t.TrackerID, Name: t.Name, Kind: t.Kind,
		Prefix: t.Prefix, CreatedAt: t.CreatedAt, LastUsedAt: t.LastUsedAt}
	if tr, ok := d.Cfg.Tracker(t.TrackerID); ok {
		v.TrackerName = tr.Name
	}
	return v
}

// mintCredToken builds a fresh token and its record. The plaintext is returned
// for the caller to hand over once; only the hash goes in the record.
func mintCredToken(trackerID, name, kind string) (string, store.CredToken) {
	raw := make([]byte, 20) // 160 bits
	_, _ = rand.Read(raw)
	token := credTokenPrefix + hex.EncodeToString(raw)
	return token, store.CredToken{
		ID:        newID(),
		TrackerID: trackerID,
		Name:      name,
		Kind:      kind,
		Prefix:    token[:len(credTokenPrefix)+8] + "…",
		Hash:      hashToken(token),
		CreatedAt: time.Now().Unix(),
	}
}

// GET /api/cred-tokens — list token metadata, newest first.
func listCredTokens(d *Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		list, err := d.DB.ListCredTokens()
		if err != nil {
			jsonError(w, "store_error", http.StatusInternalServerError)
			return
		}
		out := make([]credTokenView, 0, len(list))
		for _, t := range list {
			out = append(out, toCredTokenView(d, t))
		}
		jsonOK(w, out)
	}
}

// POST /api/cred-tokens {"tracker_id": "...", "name": "..."} — create a token
// for a client of your own. The plaintext comes back ONCE.
func createCredToken(d *Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			TrackerID string `json:"tracker_id"`
			Name      string `json:"name"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, credBodyMax)).Decode(&body)
		tr, ok := d.Cfg.Tracker(strings.TrimSpace(body.TrackerID))
		if !ok {
			jsonError(w, "tracker not found", http.StatusNotFound)
			return
		}
		name := strings.TrimSpace(body.Name)
		if name == "" {
			jsonError(w, "name_required", http.StatusBadRequest)
			return
		}
		if len(name) > tokenNameMax {
			name = name[:tokenNameMax]
		}
		token, rec := mintCredToken(tr.ID, name, "manual")
		if err := d.DB.CreateCredToken(rec); err != nil {
			jsonError(w, "store_error", http.StatusInternalServerError)
			return
		}
		d.logInfof("tokens: created credential token %q for %s (%s)", name, tr.Name, rec.Prefix)
		jsonOK(w, map[string]any{"token": token, "info": toCredTokenView(d, rec)})
	}
}

// DELETE /api/cred-tokens/{id} — revoke a token immediately.
func deleteCredToken(d *Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := chi.URLParam(r, "id")
		found, err := d.DB.DeleteCredToken(id)
		if err != nil {
			jsonError(w, "store_error", http.StatusInternalServerError)
			return
		}
		if !found {
			jsonError(w, "not_found", http.StatusNotFound)
			return
		}
		d.logInfof("tokens: credential token revoked (%s)", id)
		jsonOK(w, map[string]any{"ok": true})
	}
}
