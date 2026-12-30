// components/capabilities.ts — "what does this tracker actually give me?"
//
// A tracker can fail to show a stat for three completely different reasons:
// Yata is broken, its API doesn't expose the stat, or its operator forbids
// scraping. Without saying which, the first explanation is the one users
// reach for. These icons say which, in the two places the question comes up:
// choosing a tracker to add, and looking at one you already have.
import { tr, th } from '../i18n/i18n';
import type { TrackerCapabilities } from '../types';
import { esc, fieldLabel } from '../utils/format';
import { localStore } from '../utils/storage';
import { registerActions } from '../utils/actions';

/** Capabilities worth their own icon, in display order. Canonical stat field
 *  names — the same vocabulary as everything else, so there is no second list
 *  to keep in step with the defs. */
const NOTABLE_ICONS: { field: string; icon: string; label: string }[] = [
  { field: 'unread_mail',          icon: 'fa-envelope', get label() { return tr('common.unread_mail'); } },
  { field: 'unread_notifications', icon: 'fa-bell',     get label() { return tr('common.unread_notifications'); } },
  { field: 'active_events',        icon: 'fa-bullhorn', get label() { return tr('capabilities.site_events_freeleech_contests'); } },
];

/** How a capability is obtained, in words. Rendering "not available" as an
 *  absence would read as "we didn't check".
 *
 *  Deliberately the same three phrases the legend under the table uses — a
 *  tooltip that paraphrases the key makes the reader check whether they mean
 *  the same thing. */
function sourceText(source: string, label: string): string {
  switch (source) {
    case 'api':    return tr('capabilities.from_the_api', { label });
    case 'scrape': return tr('capabilities.from_scraping', { label });
    default:       return tr('capabilities.not_reported', { label });
  }
}

/**
 * The compact capability row: ladder coverage, then one icon per notable
 * capability. Returns '' when nothing is known, because "we have no record"
 * and "this tracker reports nothing" are very different claims and only one
 * of them is ours to make.
 */
export function capabilityRow(
  caps: TrackerCapabilities | undefined,
  opts?: { userApiOnly?: boolean; unsanctioned?: boolean },
): string {
  if (!caps || !caps.known) return '';
  const parts: string[] = [];

  if (caps.ladder_total > 0) {
    // Two figures rather than one: scraping needs the tracker's approval and
    // a session cookie, so an API-only number understates an approved tracker
    // and a combined one flatters everything else.
    const extra = caps.scrape_possible && caps.met_scrape > caps.met_api;
    const cls = caps.met_api === caps.ladder_total ? 'cap-full'
      : caps.met_api === 0 ? 'cap-none' : 'cap-part';
    const missing = caps.missing?.length
      ? ` ${tr('capabilities.missing', { stats: caps.missing.map(fieldLabel).join(', ') })}`
      : '';
    const counts = { met: caps.met_api, total: caps.ladder_total };
    const tip = (extra ? tr('capabilities.tip_scrape', { ...counts, scraped: caps.met_scrape }) : tr('capabilities.tip', counts)) + missing;
    // The fraction stays whole and the scrape bonus follows it — "3/6 +1"
    // rather than "3+1/6", which reads as a broken fraction.
    parts.push(`<span class="cap-chip ${cls}" title="${esc(tip)}">
      <i class="fas fa-bullseye"></i>${caps.met_api}/${caps.ladder_total}${
        extra ? `<span class="cap-plus">+${caps.met_scrape - caps.met_api}</span>` : ''}</span>`);
  }

  for (const n of NOTABLE_ICONS) {
    const source = caps.notables?.[n.field] ?? '';
    const cls = source === 'api' ? 'cap-on' : source === 'scrape' ? 'cap-scrape' : 'cap-off';
    parts.push(`<span class="cap-icon ${cls}" title="${esc(sourceText(source, n.label))}">
      <i class="fas ${n.icon}"></i></span>`);
  }

  // Three ways a tracker ends up API-only, and they are not the same fact:
  // its staff haven't approved scraping, the tracker or its software doesn't
  // allow it, or the user switched it off for this tracker. Same mark, since
  // the effect on what Yata collects is identical; the tooltip says which.
  if (!caps.scrape_possible) {
    const tip = opts?.unsanctioned
      ? tr('capabilities.api_only_scraping_not_approved')
      : tr('capabilities.api_only_scraping_not_allowed');
    parts.push(`<span class="cap-icon cap-apionly" title="${esc(tip)}">
      <i class="fas fa-plug"></i></span>`);
  } else if (opts?.userApiOnly) {
    parts.push(`<span class="cap-icon cap-apionly" title="${esc(tr('capabilities.api_only_set_by_you'))}">
      <i class="fas fa-plug"></i></span>`);
  }
  return `<span class="cap-row">${parts.join('')}</span>`;
}

const CAPS_OPEN_KEY = 'yata.detail.caps-open';

/** Whether the breakdown was left open. Collapsed by default: this answers a
 *  question people ask occasionally, not daily. */
function capsOpen(): boolean {
  return localStore.get(CAPS_OPEN_KEY) === '1';
}

export function setCapsOpen(open: boolean): void {
  localStore.set(CAPS_OPEN_KEY, open ? '1' : '0');
}

/**
 * The Detail page's collapsible capability card. Closed by default with the
 * headline figure still on the summary line, so the answer to "how much of
 * this can Yata even see?" is one glance away and the full breakdown is one
 * click away — without either taking up room every day.
 */
export function capabilityCard(caps: TrackerCapabilities | undefined): string {
  if (!caps) return '';
  const chip = caps.known && caps.ladder_total > 0
    ? `<span class="cap-card-count">${caps.met_api}/${caps.ladder_total}${
        caps.scrape_possible && caps.met_scrape > caps.met_api
          ? `<span class="cap-plus">+${caps.met_scrape - caps.met_api}</span>` : ''}</span>`
    : '';
  return `<details class="cap-card"${capsOpen() ? ' open' : ''} data-toggle="capsToggled">
    <summary class="cap-card-summary" title="${th('capabilities.from_this_trackers_definition')}">
      <span>${th('capabilities.what_this_tracker_reports')}</span>${chip}
    </summary>
    ${capabilityPanel(caps)}
  </details>`;
}

/**
 * The full breakdown: every stat this tracker reports, and every promotion
 * requirement it can't. Prose rather than icons because there is room here for
 * the actual answer.
 */
export function capabilityPanel(caps: TrackerCapabilities | undefined): string {
  if (!caps || !caps.known) {
    return `<div class="cap-panel-empty">${th('capabilities.this_trackers_definition_doesnt_say')}</div>`;
  }
  const rows: string[] = [];

  if (caps.ladder_total > 0) {
    const pct = Math.round((caps.met_api / caps.ladder_total) * 100);
    const extra = caps.scrape_possible && caps.met_scrape > caps.met_api;
    rows.push(`<div class="cap-panel-row">
      <span class="cap-panel-label">${th('capabilities.promotion_tracking')}</span>
      <span class="cap-panel-val">${th('capabilities.of_requirements', { met: caps.met_api, total: caps.ladder_total })}${
        extra ? ` <span class="cap-plus-txt">(${th('capabilities.with_scraping', { met: caps.met_scrape })})</span>` : ''}</span>
      <div class="cap-bar"><div class="cap-bar-fill" style="width:${pct}%"></div></div>
    </div>`);
  }
  if (caps.missing?.length) {
    rows.push(`<div class="cap-panel-note">
      ${th('capabilities.not_reported_note', { stats: caps.missing.map(fieldLabel).join(', ') })}
    </div>`);
  }
  for (const n of NOTABLE_ICONS) {
    const source = caps.notables?.[n.field] ?? '';
    rows.push(`<div class="cap-panel-row cap-panel-row--flag">
      <span class="cap-panel-label"><i class="fas ${n.icon}"></i> ${esc(n.label)}</span>
      <span class="cap-panel-val cap-${source || 'off'}">${
        source === 'api' ? th('common.from_api') : source === 'scrape' ? th('capabilities.from_scrape') : th('capabilities.not_reported_2')}</span>
    </div>`);
  }
  if (caps.api_stats?.length) {
    rows.push(`<details class="cap-panel-details">
      <summary>${th('capabilities.stats_from_the_api', { count: caps.api_stats.length })}</summary>
      <div class="cap-stat-list">${caps.api_stats.map(f =>
        `<span>${esc(fieldLabel(f))}</span>`).join('')}</div>
    </details>`);
  }
  return `<div class="cap-panel">${rows.join('')}</div>`;
}

// The card's markup names this (utils/actions.ts). A <details> toggle doesn't
// bubble; the actions listener, in the capture phase, sees it anyway.
registerActions('toggle', {
  capsToggled: el => setCapsOpen((el as HTMLDetailsElement).open),
});
