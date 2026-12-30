// components/trackerTest.ts — shared rendering for the tracker connectivity
// test (API + scrape). Used by the trackers table (compact pills) and the
// edit-tracker panel (detailed result rows). Pure helpers only — the actual
// test requests live in trackersTab.ts (table) and trackerPanel.ts (edit panel).
import { tr, th, thn } from '../i18n/i18n';
import type { CheckResult, TrackerTestResult } from '../types';
import { esc, fmtAgo, fmtStamp } from '../utils/format';
import { notStored } from '../utils/checkStatus';

/** Human-readable explanation for a check's detail code (error or reason). */
export function friendlyDetail(detail?: string): string {
  if (!detail) return '';
  const map: Record<string, string> = {
    // Not configured
    no_key: tr('trackerTest.no_api_key_set'),
    no_cookie: tr('trackerTest.no_session_cookie_set'),
    no_username: tr('trackerTest.no_username_set'),
    // Not applicable
    scrape_only: tr('trackerTest.this_tracker_has_no_api'),
    no_scrape_support: tr('trackerTest.this_tracker_type_cant_be'),
    opted_out: tr('trackerTest.the_tracker_operator_opted_out'),
    retired: tr('trackerTest.this_tracker_has_shut_down'),
    scrape_disabled: tr('trackerTest.the_tracker_operator_disabled_scraping'),
    not_approved: tr('trackerTest.this_trackers_staff_havent_approved'),
    api_only: tr('trackerTest.api_only_mode_is_on'),
    // Blocked (rate limits — no request was sent)
    cooldown: tr('trackerTest.too_soon_after_the_last'),
    daily_limit: tr('trackerTest.daily_scrape_cap_reached_try'),
    ledger_error: tr('trackerTest.no_request_sent_the_scrape'),
    // Not tried
    save_to_test: tr('trackerTest.not_tested_until_the_tracker'),
    // Failures
    session_expired: tr('common.session_cookie_expired_log_in'),
    empty_scrape: tr('trackerTest.no_stats_on_the_profile'),
    forbidden: tr('trackerTest.forbidden_403_the_cookie_is'),
    user_not_found: tr('trackerTest.profile_page_not_found_check'),
    timeout: tr('trackerTest.request_timed_out'),
    connection_error: tr('trackerTest.could_not_connect_to_the'),
    parse_error: tr('trackerTest.could_not_parse_the_response'),
    api_error: tr('trackerTest.the_tracker_api_returned_an'),
    read_error: tr('trackerTest.could_not_read_the_response'),
    no_def: tr('trackerTest.no_matching_tracker_definition'),
    // With Working: the tracker answered, Yata's own storage failed
    store_error: tr('trackerTest.the_tracker_answered_but_yata'),
    blocked_destination:
      tr('trackerTest.refused_this_trackers_definition_points'),
  };
  if (map[detail]) return map[detail];
  const http = detail.match(/^http_(\d+)$/);
  if (http) return tr('trackerTest.http_from_the_tracker', { code: http[1] });
  return detail.replace(/_/g, ' ');
}

interface PillMeta { cls: string; icon: string; word: string; }

function pillMeta(c: CheckResult): PillMeta {
  // The tracker works, but Yata's storage doesn't: amber like "Not set up",
  // since it wants action, with its own word and icon.
  if (notStored(c)) return { cls: 'cfg', icon: 'fa-triangle-exclamation', word: tr('trackerTest.not_stored') };
  switch (c.status) {
    case 'ok':             return { cls: 'ok',   icon: 'fa-circle-check',  word: tr('trackerTest.working') };
    case 'fail':           return { cls: 'fail', icon: 'fa-circle-xmark',  word: tr('trackerTest.failed') };
    // Two different amber pills reading "Not set up" and "Rate-limited" were
    // indistinguishable at a glance, which matters because they call for
    // opposite responses: one needs a credential, the other needs patience.
    // Amber keeps the one that wants action; yellow takes the one that only
    // wants time, and the hourglass is not another circle.
    case 'not_configured': return { cls: 'cfg',  icon: 'fa-circle-minus',    word: tr('common.not_set_up') };
    case 'blocked':        return { cls: 'wait', icon: 'fa-hourglass-half',  word: 'Rate-limited' };
    // Nothing recorded and nothing to say statically: the channel would be
    // tried, and has not been yet.
    case 'untested':       return { cls: 'na',   icon: 'fa-circle-question', word: tr('trackerTest.not_tried_yet') };
    default:               return { cls: 'na',   icon: 'fa-minus',         word: 'N/A' };
  }
}

/** "from the last refresh, 12m ago (2026-09-20 09:52)" — where a recorded
 *  outcome came from and when. Empty for a static state. */
function provenance(c: CheckResult): string {
  if (!c.at) return '';
  const how = c.source === 'test' ? tr('trackerTest.from_a_test') : tr('trackerTest.from_the_last_refresh');
  return `${how}, ${fmtAgo(c.at)} (${fmtStamp(c.at)})`;
}

/** A compact labelled pill ("API ✓" / "Scrape ✗") for the trackers table. */
function pill(label: string, c: CheckResult): string {
  const m = pillMeta(c);
  const detail = friendlyDetail(c.detail);
  const when = provenance(c);
  const title = `${label}: ${m.word}${detail ? ` — ${detail}` : ''}${when ? ` · ${when}` : ''}`;
  return `<span class="trk-test-pill ${m.cls}" title="${esc(title)}"><i class="fas ${m.icon}"></i>${esc(label)}</span>`;
}

/** Render the two-pill status indicator shown in the trackers table cell,
 *  with the age of the newer recorded outcome under it. The result comes
 *  from Tests and ordinary refreshes alike (and is stored), so this is the
 *  last thing that happened, not the last time someone pressed Test. */
export function renderTestPills(res: TrackerTestResult | undefined): string {
  if (!res) return `<span class="trk-test-untested">${th('trackerTest.no_contact_yet')}</span>`;
  const newest = [res.api, res.scrape].filter(c => c.at).sort((a, b) => (b.at ?? 0) - (a.at ?? 0))[0];
  const when = newest
    ? `<span class="trk-test-when" title="${esc(provenance(newest))}">${newest.source === 'test' ? th('trackerTest.tested', { ago: fmtAgo(newest.at ?? 0) }) : th('trackerTest.refreshed', { ago: fmtAgo(newest.at ?? 0) })}</span>`
    : '';
  return `<span class="trk-test-pills">${pill('API', res.api)}${pill(tr('common.scrape'), res.scrape)}</span>${when}`;
}

/** A detailed result row ("API — Working / Failed — reason") for the edit panel. */
function detailRow(label: string, c: CheckResult): string {
  const m = pillMeta(c);
  const detail = friendlyDetail(c.detail);
  const fields = c.status === 'ok' && c.fields ? ` <span class="trk-test-fields">(${thn('common.fields', c.fields)})</span>` : '';
  const reason = detail ? ` <span class="trk-test-reason">${esc(detail)}</span>` : '';
  return `<div class="trk-test-row ${m.cls}">
    <i class="fas ${m.icon}"></i>
    <span class="trk-test-label">${esc(label)}</span>
    <span class="trk-test-word">${m.word}</span>${fields}${reason}
  </div>`;
}

/** Render the detailed two-row result block shown in the edit-tracker panel. */
export function renderTestDetail(res: TrackerTestResult): string {
  return `${detailRow('API', res.api)}${detailRow(tr('trackerTest.profile_scrape'), res.scrape)}`;
}
