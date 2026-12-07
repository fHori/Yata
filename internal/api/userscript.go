// userscript.go — generates a Tampermonkey userscript that keeps one tracker's
// session cookie in Yata current.
//
// The script runs only on the tracker's own origin (@match), reads that
// origin's cookies with GM_cookie (which, unlike document.cookie, includes
// HttpOnly ones such as the session cookie), asks Yata for the stored cookie's
// fingerprint, and pushes the cookie only when it differs or Yata reports it
// outdated. It talks to Yata alone (@connect), anonymously — the browser's
// Yata login cookie never travels — authenticated by a cred token minted for
// it. Generating again revokes the previous script's token.
package api

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"text/template"

	"github.com/go-chi/chi/v5"

	"github.com/Yata-Dash/Yata-Dash/internal/version"
)

// POST /api/trackers/{id}/userscript {"yata_url": "https://yata.example.com"}
//
// POST, not GET: it mints a token and revokes the last one, and a GET would
// let any page trigger that with a link (SameSite=Lax sends the session on
// top-level navigations). yata_url is the address the browser reaches Yata
// at — the SPA sends its own origin — defaulting to this request's.
func generateUserscript(d *Deps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		t, ok := d.Cfg.Tracker(chi.URLParam(r, "id"))
		if !ok {
			jsonError(w, "tracker not found", http.StatusNotFound)
			return
		}
		var body struct {
			YataURL string `json:"yata_url"`
		}
		_ = json.NewDecoder(io.LimitReader(r.Body, credBodyMax)).Decode(&body)

		yataURL := strings.TrimSpace(body.YataURL)
		if yataURL == "" {
			scheme := "http"
			if requestIsHTTPS(d, r) {
				scheme = "https"
			}
			yataURL = scheme + "://" + r.Host
		}
		yata, err := parseOrigin(yataURL)
		if err != nil {
			jsonError(w, "invalid_yata_url", http.StatusBadRequest)
			return
		}
		tracker, err := parseOrigin(t.URL)
		if err != nil || tracker.Scheme != "https" {
			// GM_cookie and crypto.subtle both need a secure tracker page.
			jsonError(w, "tracker_url_not_https", http.StatusBadRequest)
			return
		}

		token, rec := mintCredToken(t.ID, "Userscript", "userscript")
		var buf bytes.Buffer
		if err := userscriptTmpl.Execute(&buf, userscriptData{
			Name:       headerSafe(t.Name),
			Version:    headerSafe(version.Version),
			Match:      tracker.Scheme + "://" + tracker.Host + "/*",
			Connect:    yata.Hostname(),
			YataURL:    jsString(yata.Scheme + "://" + yata.Host),
			TrackerID:  jsString(t.ID),
			TrackerURL: jsString(tracker.Scheme + "://" + tracker.Host + "/"),
			Token:      jsString(token),
		}); err != nil {
			jsonError(w, "render_error", http.StatusInternalServerError)
			return
		}
		// Store only once the script exists: a failed render must not revoke
		// the working script's token.
		if err := d.DB.ReplaceCredTokens(rec); err != nil {
			jsonError(w, "store_error", http.StatusInternalServerError)
			return
		}
		d.logInfof("tokens: generated userscript for %s (%s); previous userscript token revoked", t.Name, rec.Prefix)

		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="yata-`+fileSafe(t.Name)+`.user.js"`)
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write(buf.Bytes())
	}
}

// parseOrigin accepts an absolute http(s) URL and returns it parsed.
func parseOrigin(raw string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return nil, err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return nil, errBadOrigin
	}
	return u, nil
}

type originError struct{}

func (originError) Error() string { return "not an http(s) origin" }

var errBadOrigin = originError{}

// headerSafe keeps a value on one userscript metadata line.
func headerSafe(s string) string {
	return strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, s)
}

// fileSafe makes a tracker name usable in a download filename.
func fileSafe(s string) string {
	out := strings.Map(func(r rune) rune {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9', r == '-':
			return r
		case r >= 'A' && r <= 'Z':
			return r + ('a' - 'A')
		}
		return '-'
	}, s)
	out = strings.Trim(out, "-")
	if out == "" {
		return "tracker"
	}
	return out
}

// jsString renders s as a JavaScript string literal. JSON is valid JS, and
// json.Marshal escapes <, > and & as well as quotes and line terminators.
func jsString(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}

type userscriptData struct {
	Name, Version, Match, Connect         string // metadata block (plain text)
	YataURL, TrackerID, TrackerURL, Token string // JS literals
}

var userscriptTmpl = template.Must(template.New("userscript").Parse(`// ==UserScript==
// @name         Yata cookie sync — {{.Name}}
// @namespace    yata
// @version      {{.Version}}
// @description  Keeps the {{.Name}} session cookie in Yata current. Generated by Yata; regenerate there rather than editing.
// @match        {{.Match}}
// @connect      {{.Connect}}
// @grant        GM_cookie
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// @noframes
// ==/UserScript==

(async () => {
  'use strict';

  const YATA_URL = {{.YataURL}};
  const TRACKER_ID = {{.TrackerID}};
  const TRACKER_URL = {{.TrackerURL}};
  const TOKEN = {{.Token}};
  const MIN_GAP_MS = 10 * 60 * 1000; // check at most every 10 minutes

  const last = GM_getValue('lastCheck', 0);
  if (Date.now() - last < MIN_GAP_MS) return;
  GM_setValue('lastCheck', Date.now());

  function toast(text, ok) {
    const el = document.createElement('div');
    el.textContent = 'Yata: ' + text;
    el.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;' +
      'border-radius:6px;font:13px/1.4 system-ui,sans-serif;color:#fff;box-shadow:0 2px 8px rgba(0,0,0,.3);' +
      'background:' + (ok ? '#2e7d32' : '#c62828');
    document.body.appendChild(el);
    setTimeout(() => el.remove(), ok ? 4000 : 10000);
  }

  // Never logs or shows the cookie: only status codes and Yata's error kind.
  function yata(method, path, body) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url: YATA_URL + path,
        anonymous: true, // the browser's Yata login cookie stays out of it
        headers: Object.assign({ Authorization: 'Bearer ' + TOKEN },
          body ? { 'Content-Type': 'application/json' } : {}),
        data: body ? JSON.stringify(body) : undefined,
        timeout: 15000,
        onload: (r) => {
          let json = null;
          try { json = JSON.parse(r.responseText); } catch (_) { /* not JSON */ }
          if (r.status >= 200 && r.status < 300 && json) resolve(json);
          else reject(new Error((json && json.error) || ('HTTP ' + r.status)));
        },
        onerror: () => reject(new Error('Yata unreachable')),
        ontimeout: () => reject(new Error('Yata timed out')),
      });
    });
  }

  async function sha256(text) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  try {
    const cookies = await new Promise((resolve, reject) =>
      GM_cookie.list({ url: TRACKER_URL }, (list, err) => (err ? reject(new Error(String(err))) : resolve(list || []))));
    if (!cookies.length) {
      toast('no cookies readable. Allow cookie access for this script in Tampermonkey.', false);
      return;
    }
    const header = cookies.map((c) => c.name + '=' + c.value).join('; ');
    const fp = (await sha256(header)).slice(0, 12);

    const st = await yata('GET', '/api/credentials/status');
    if (st.session.fingerprint === fp) {
      // Yata already holds this exact cookie. If the tracker rejected it,
      // sending it again changes nothing.
      if (st.session.state === 'outdated' && !st.session.pending_verify)
        toast('the tracker rejected this session in Yata. Log out and back in here to get a new one.', false);
      return;
    }

    await yata('PUT', '/api/trackers/' + encodeURIComponent(TRACKER_ID) + '/credentials',
      { session_cookie: header, source: 'userscript', captured_at: new Date().toISOString() });
    toast('session cookie updated.', true);
  } catch (e) {
    const msg = e && e.message === 'unauthorized'
      ? 'token rejected. Generate a new script in Yata.'
      : 'cookie sync failed (' + (e && e.message) + ').';
    toast(msg, false);
  }
})();
`))
