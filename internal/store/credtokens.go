package store

import (
	"database/sql"
	"time"
)

// CredToken is a credential-push token: it may write one tracker's session
// cookie or API key and read whether they still work, nothing else (see
// internal/api/credentials.go). Only the SHA-256 hash is stored.
type CredToken struct {
	ID         string
	TrackerID  string
	Name       string
	Kind       string // "manual" | "userscript"
	Prefix     string // display hint: the first characters of the token
	Hash       string // sha256 hex of the full token
	CreatedAt  int64  // unix seconds
	LastUsedAt int64  // unix seconds; 0 = never used
}

const credTokenCols = `id, tracker_id, name, kind, prefix, hash, created_at, last_used_at`

func scanCredToken(row interface{ Scan(...any) error }) (CredToken, error) {
	var t CredToken
	err := row.Scan(&t.ID, &t.TrackerID, &t.Name, &t.Kind, &t.Prefix, &t.Hash, &t.CreatedAt, &t.LastUsedAt)
	return t, err
}

// CreateCredToken stores a new token record.
func (d *DB) CreateCredToken(t CredToken) error {
	_, err := d.sql.Exec(
		`INSERT INTO cred_tokens (`+credTokenCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		t.ID, t.TrackerID, t.Name, t.Kind, t.Prefix, t.Hash, t.CreatedAt, t.LastUsedAt)
	return err
}

// ReplaceCredTokens revokes every token of the given kind for the tracker and
// stores t in one transaction, so regenerating a userscript never leaves two
// live tokens or none.
func (d *DB) ReplaceCredTokens(t CredToken) error {
	tx, err := d.sql.Begin()
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.Exec(`DELETE FROM cred_tokens WHERE tracker_id = ? AND kind = ?`, t.TrackerID, t.Kind); err != nil {
		return err
	}
	if _, err := tx.Exec(
		`INSERT INTO cred_tokens (`+credTokenCols+`) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		t.ID, t.TrackerID, t.Name, t.Kind, t.Prefix, t.Hash, t.CreatedAt, t.LastUsedAt); err != nil {
		return err
	}
	return tx.Commit()
}

// ListCredTokens returns every token record, newest first.
func (d *DB) ListCredTokens() ([]CredToken, error) {
	rows, err := d.sql.Query(`SELECT ` + credTokenCols + ` FROM cred_tokens ORDER BY created_at DESC, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []CredToken
	for rows.Next() {
		t, err := scanCredToken(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

// CredTokenByHash resolves a presented token's hash to its record.
func (d *DB) CredTokenByHash(hash string) (CredToken, bool, error) {
	t, err := scanCredToken(d.sql.QueryRow(`SELECT `+credTokenCols+` FROM cred_tokens WHERE hash = ?`, hash))
	if err == sql.ErrNoRows {
		return CredToken{}, false, nil
	}
	if err != nil {
		return CredToken{}, false, err
	}
	return t, true, nil
}

// TouchCredToken records that a token was just used.
func (d *DB) TouchCredToken(id string, at time.Time) error {
	_, err := d.sql.Exec(`UPDATE cred_tokens SET last_used_at = ? WHERE id = ?`, at.Unix(), id)
	return err
}

// DeleteCredToken revokes a token. Returns whether it existed.
func (d *DB) DeleteCredToken(id string) (bool, error) {
	res, err := d.sql.Exec(`DELETE FROM cred_tokens WHERE id = ?`, id)
	if err != nil {
		return false, err
	}
	n, _ := res.RowsAffected()
	return n > 0, nil
}

// RecordCredentialPush notes that a credential of the given kind ("session"
// or "api_key") changed through a cred token at time at.
func (d *DB) RecordCredentialPush(trackerID, kind, source string, at time.Time) error {
	_, err := d.sql.Exec(
		`INSERT INTO credential_pushes (tracker_id, kind, pushed_at, source) VALUES (?, ?, ?, ?)
		 ON CONFLICT(tracker_id, kind) DO UPDATE SET pushed_at = excluded.pushed_at, source = excluded.source`,
		trackerID, kind, at.Unix(), source)
	return err
}

// CredentialPushedAt returns when a credential last arrived through a cred
// token (0 = never).
func (d *DB) CredentialPushedAt(trackerID, kind string) (int64, error) {
	var at int64
	err := d.sql.QueryRow(
		`SELECT pushed_at FROM credential_pushes WHERE tracker_id = ? AND kind = ?`, trackerID, kind).Scan(&at)
	if err == sql.ErrNoRows {
		return 0, nil
	}
	return at, err
}

// ScrapeFailingSince returns the time of the first failed scrape after the
// last successful one (0 when the latest attempt succeeded or none exist).
func (d *DB) ScrapeFailingSince(trackerID string) (int64, error) {
	var at sql.NullInt64
	err := d.sql.QueryRow(
		`SELECT MIN(scraped_at) FROM scrape_log WHERE tracker_id = ? AND ok = 0 AND scraped_at >
		   COALESCE((SELECT MAX(scraped_at) FROM scrape_log WHERE tracker_id = ? AND ok = 1), 0)`,
		trackerID, trackerID).Scan(&at)
	return at.Int64, err
}
