// components/profile.ts — unified merged-stats panel (expanded rows + cards)
// All values come from statsCache[id].fields (StatField objects). There is no
// separate profile cache anymore — API and scraped values arrive pre-merged.
import { tr, th, intlLocale } from '../i18n/i18n';
import type { AppSettings, StatField, Tracker, TrackerStatsResponse } from '../types';
import { MANUAL_TYPE, usesAPIKey } from '../types';
import { hideSecondRankRow } from '../utils/group';
import { esc, fieldLabel, fmtRatio, fmtSeedTime, isEstimate, parseRatio, ratioColor, ratioColorFor, srcDot } from '../utils/format';
import { parseSeedTime } from '../utils/parse';
import { displaySize } from '../utils/units';
import { scrapeStatus } from '../state';

/** Known canonical fields in display order, with label/colour/formatting. */
interface StatRowDef {
  key: string;
  label: string;
  color: string | ((v: string) => string);
  fmt?: (v: string) => string;
}

const fmtDuration = (v: string): string => {
  const s = parseSeedTime(v);
  return s !== null ? fmtSeedTime(s) : v;
};

export const STAT_ROW_DEFS: StatRowDef[] = [
  // Sizes render through displaySize so the size_units setting can relabel
  // them; every other surface that prints one of these does the same.
  { key: 'uploaded',        get label() { return tr('common.uploaded'); },        color: 'green',  fmt: displaySize },
  { key: 'downloaded',      get label() { return tr('common.downloaded'); },      color: 'purple', fmt: displaySize },
  { key: 'buffer',          get label() { return tr('common.buffer'); },          color: 'blue',   fmt: displaySize },
  { key: 'ratio',           get label() { return tr('common.ratio'); },           color: v => ratioColor(parseRatio(v)), fmt: v => fmtRatio(parseRatio(v)) },
  { key: 'required_ratio',  get label() { return tr('profile.required_ratio'); },  color: 'amber', fmt: v => fmtRatio(parseRatio(v)) },
  { key: 'real_ratio',      get label() { return tr('common.real_ratio'); },      color: v => ratioColor(parseRatio(v)), fmt: v => fmtRatio(parseRatio(v)) },
  // Pre-freeleech transfer — the numbers Real Ratio is computed from, so they
  // sit with it and borrow Uploaded/Downloaded's colours.
  { key: 'real_uploaded',   get label() { return tr('common.real_uploaded'); },   color: 'green',  fmt: displaySize },
  { key: 'real_downloaded', get label() { return tr('common.real_downloaded'); }, color: 'purple', fmt: displaySize },
  { key: 'bonus_points',    get label() { return tr('common.bonus_points'); },    color: 'orange' },
  // NexusPHP's second currency (做种积分): accumulated, never spent, and what
  // its class ladder promotes on — so it sits beside bonus, not in its place.
  { key: 'seeding_points',  get label() { return tr('profile.seeding_points'); },  color: 'orange' },
  { key: 'seeding',         get label() { return tr('common.seeding'); },         color: 'blue'   },
  { key: 'leeching',        get label() { return tr('common.leeching'); },        color: 'amber'  },
  { key: 'hit_and_runs',    get label() { return tr('common.hit_and_runs'); },      color: v => (parseInt(v) || 0) >= 1 ? 'red' : 'green' },
  { key: 'active_hit_and_runs', get label() { return tr('profile.active_hit_and_runs'); }, color: v => (parseInt(v) || 0) >= 1 ? 'red' : 'green' },
  { key: 'seed_size',       get label() { return tr('common.seed_size'); },       color: 'teal',   fmt: displaySize },
  { key: 'avg_seed_time',   get label() { return tr('common.avg_seed_time'); },   color: 'pink',  fmt: fmtDuration },
  { key: 'total_seedtime',  get label() { return tr('common.total_seed_time'); }, color: 'pink',  fmt: fmtDuration },
  { key: 'snatched',        get label() { return tr('common.snatched'); },        color: 'amber'  },
  // Grabbed sits with Snatched because trackers reporting both mean them as a
  // pair. Deliberately no tooltip: "grabbed" and "snatched" are canonical
  // field names shared across every tracker, and each site decides what counts
  // as which — so any explanation here would be a claim about all of them, and
  // wrong for some. The tracker's own site is the authority on its stats.
  { key: 'grabbed',         get label() { return tr('profile.grabbed'); },         color: 'amber'  },
  { key: 'upload_snatches', get label() { return tr('common.upload_snatches'); }, color: 'green'  },
  { key: 'fl_tokens',       get label() { return tr('common.fl_tokens'); },       color: 'teal'   },
  { key: 'invites',         get label() { return tr('common.invites'); },         color: 'blue'   },
  { key: 'warnings',        get label() { return tr('common.warnings'); },        color: v => (parseInt(v) || 0) > 0 ? 'red' : 'text3' },
  { key: 'uploads_approved', get label() { return tr('common.total_uploads'); },  color: 'green'  },
  { key: 'adoptions',       get label() { return tr('common.adoptions'); },       color: 'teal'   },
  { key: 'requests_filled', get label() { return tr('profile.requests_filled'); }, color: 'purple' },
  { key: 'forum_posts',     get label() { return tr('common.forum_posts'); },     color: 'text2'  },
];

// last_login and api_key_expires_at deliberately aren't stat rows. Neither is
// a number about the account's standing — one is when you were last here, the
// other is credential metadata — so both live in the Info column beside Join
// Date and Last API Update (see views/table.ts), and on the Detail page beside
// the facts they belong with.

/** Fields never shown as stat rows (rendered elsewhere: header, info, beacon).
 *  unread_* render as card icons + expanded-Info rows, not raw true/false. */
const NON_ROW_FIELDS = new Set([
  'username', 'group', 'join_date', 'active_event', 'active_event_ends_at',
  // The structured event list renders as banners on the Detail page. As a
  // generic stat row it stringified to "[object Object],[object Object]".
  'active_events',
  'user_id', 'unread_mail', 'unread_notifications',
  // Derived day counts (internal/stats/account.go). They exist so alert rules
  // can compare one number across trackers with different policies; as rows
  // they would just restate the two dated rows above as bare integers.
  'days_since_login', 'login_days_remaining', 'api_key_expiry_days', 'login_immune',
  // Derived hit and run state (internal/stats/hnr.go), shown as the highlight
  // and in the count's tooltip rather than as rows.
  'new_hit_and_runs', 'hnr_attention',
  // Account information, rendered in the Info column instead (see above).
  'last_login', 'api_key_expires_at',
  // The current group's own styling, reported alongside the rank by platforms
  // whose ladder endpoint doesn't carry colours yet. It drives the badge, the
  // styled username and the perk icons; as rows it would print a hex code and
  // a Font Awesome class.
  'group_color', 'group_icon',
]);

export interface StatRow {
  key: string;
  label: string;
  value: string;   // formatted display value
  color: string;   // CSS var name suffix
  field: StatField;
}

/**
 * Build display rows for ALL merged fields of a tracker — known canonical
 * fields first (in canonical order), then any tracker-specific extras
 * rendered generically. `exclude` lets the grid card skip fields it already
 * shows in its compact stats grid.
 */
export function buildStatRows(
  resp: TrackerStatsResponse | undefined,
  exclude: Set<string> = new Set(),
  minRatio?: number,
  settings?: AppSettings,
): StatRow[] {
  const fields = resp?.fields ?? {};
  const rows: StatRow[] = [];
  const seen = new Set<string>();
  const liveRequiredRatio = parseRatio(String(fields.required_ratio?.value ?? ''));
  const effectiveMinRatio = !isNaN(liveRequiredRatio) && liveRequiredRatio > 0
    ? liveRequiredRatio
    : minRatio;

  const push = (key: string, label: string, colorDef: StatRowDef['color'], fmt?: (v: string) => string) => {
    const f = fields[key];
    if (!f || f.value == null || f.value === '') return;
    const raw = String(f.value);
    rows.push({
      key, label,
      value: (isEstimate(key, f) ? '≈ ' : '') + (fmt ? fmt(raw) : raw),
      color: typeof colorDef === 'function' ? colorDef(raw) : colorDef,
      field: f,
    });
  };

  for (const def of STAT_ROW_DEFS) {
    seen.add(def.key);
    if (exclude.has(def.key)) continue;
    // min_ratio-aware colouring for the main ratio stat (item 7)
    const colorDef = def.key === 'ratio' && effectiveMinRatio && effectiveMinRatio > 0
      ? (v: string) => ratioColorFor(parseRatio(v), effectiveMinRatio)
      // Highlight toggle for hit & runs — neutral instead of red when off.
      : (def.key === 'hit_and_runs' || def.key === 'active_hit_and_runs') && settings?.highlight_hnr === false
      ? (v: string) => (parseInt(v) || 0) >= 1 ? 'text3' : 'green'
      : def.color;
    push(def.key, def.label, colorDef, def.fmt);
  }
  // Tracker-specific extras — render generically.
  for (const key of Object.keys(fields)) {
    if (seen.has(key) || NON_ROW_FIELDS.has(key) || exclude.has(key)) continue;
    push(key, fieldLabel(key), 'text2');
  }
  return rows;
}

/** Render rows as the .prof-list style stat list (used by expanded rows). */
export function renderStatRowsList(rows: StatRow[], settings: AppSettings): string {
  return rows.map(r => `<div class="prof-row">
    <span class="prof-label">${esc(r.label)}</span>
    <span class="prof-val" style="color:var(--${r.color})">${esc(r.value)}${srcDot(r.field, settings)}</span>
  </div>`).join('');
}

/** Scrape-status-aware refresh button (triggers a profile scrape). */
export function buildScrapeRefreshBtn(tracker: Tracker): string {
  if (!tracker.supports_html_scrape || tracker.enabled === false) return '';
  const ss = scrapeStatus[tracker.id];
  if (ss?.reason === 'no_scrape_support') return '';
  if (ss && !ss.allowed) {
    // Missing-credential reasons are setup states, not errors — muted hint.
    if (ss.reason === 'no_cookie' || ss.reason === 'no_username') {
      const tip = ss.reason === 'no_cookie'
        ? tr('common.profile_scraping_off_add_your')
        : tr('common.profile_scraping_off_add_your_2');
      return `<button class="btn btn-ghost btn-sm prof-refresh prof-refresh--setup" disabled data-focus-key="scrape:${esc(tracker.id)}" title="${esc(tip)}" style="opacity:.55;cursor:help">${th('profile.profile_scraping_off')}</button>`;
    }
    let tip: string;
    switch (ss.reason) {
      case 'retired':           tip = tr('profile.tracker_has_shut_down_your'); break;
      case 'not_approved':      tip = tr('profile.scraping_not_approved_by_this'); break;
      case 'api_only':          tip = tr('profile.api_only_mode'); break;
      case 'scrape_disabled':   tip = tr('profile.scrape_disabled_by_tracker_operator'); break;
      case 'ledger_error':      tip = tr('profile.scraping_paused_the_scrape_log'); break;
      case 'daily_limit':       tip = tr('common.daily_scrape_limit_reached'); break;
      case 'cooldown': {
        if (ss.next_allowed_at) {
          const d = new Date(ss.next_allowed_at * 1000);
          tip = tr('profile.next_scrape', { time: d.toLocaleTimeString(intlLocale(), { hour: '2-digit', minute: '2-digit' }) });
        } else { tip = tr('profile.scrape_cooldown_active'); }
        break;
      }
      default: tip = tr('common.scraping_blocked');
    }
    return `<button class="btn btn-ghost btn-sm prof-refresh" disabled data-focus-key="scrape:${esc(tracker.id)}" data-focus-then="expand:${esc(tracker.id)} card-name:${esc(tracker.id)}" title="${esc(tip)}" style="opacity:.45;cursor:not-allowed">↻ ${esc(tip)}</button>`;
  }
  if (!tracker.supports_html_scrape) return '';
  return `<button class="btn btn-ghost btn-sm prof-refresh" data-focus-key="scrape:${esc(tracker.id)}" data-focus-then="expand:${esc(tracker.id)} card-name:${esc(tracker.id)}" data-click="scrapeProfile" data-id="${esc(tracker.id)}">${th('profile.scrape_now')}</button>`;
}

/**
 * Build the full unified stats panel for an expanded row: every merged field
 * plus a footer with field count and the scrape refresh button.
 */
export function buildStatsPanel(
  tracker: Tracker,
  resp: TrackerStatsResponse | undefined,
  settings: AppSettings,
): string {
  const rows = buildStatRows(resp, hideSecondRankRow(tracker), tracker.min_ratio, settings);

  if (!rows.length) {
    let hint: string;
    if (tracker.type === MANUAL_TYPE) {
      hint = `${th('common.no_stats_entered_yet')} <button class="btn btn-ghost btn-sm" data-focus-key="edit:${esc(tracker.id)}" data-focus-then="expand:${esc(tracker.id)} card-name:${esc(tracker.id)}" data-click="openEditModal" data-id="${esc(tracker.id)}">${th('common.add_stats')}</button>`;
    } else if (!tracker.has_key && usesAPIKey(tracker)) {
      hint = `${th('profile.no_api_key_configured')} <button class="btn btn-ghost btn-sm" data-focus-key="edit:${esc(tracker.id)}" data-focus-then="expand:${esc(tracker.id)} card-name:${esc(tracker.id)}" data-click="openEditModal" data-id="${esc(tracker.id)}">${th('common.configure')}</button>`;
    } else if (!resp) {
      hint = tr('common.loading');
    } else {
      hint = tr('profile.no_stats_available_yet');
    }
    return `<div class="prof-hint">${hint}</div>`;
  }

  return `<div class="prof-list">${renderStatRowsList(rows, settings)}</div>
    <div class="prof-footer">
      <span class="prof-meta">${th('profile.fields', { count: rows.length })}</span>
      ${buildScrapeRefreshBtn(tracker)}
    </div>`;
}
