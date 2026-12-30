// views/coach.ts — the Detail page's progression coach: what each rank still
// asks of the account, what to work on now, and what only takes time. It
// shows and suggests; nothing here changes a target.
import { tr, th, html, listOf } from '../i18n/i18n';
import type { AppSettings, GroupDef, GroupRequirements, Tracker, TrackerGroupMap, TrackerStatsResponse } from '../types';
import { strOf } from '../state';
import { esc, fmtDueDate, fmtEtaDays, fmtGib, fmtGoalAmount } from '../utils/format';
import { groupRequirementsToTargets, renderGroupBadge } from '../utils/group';
import { localStore } from '../utils/storage';
import { anyOfBlock, buildPerkIcons, countRowsFor, renderTargetRow, targetRowsFor } from './grid';
import type { TgtRow } from './grid';

/** Ranks shown open, as the ones to work toward. */
const COMING_UP = 3;

/** How far ahead "carry on as you are" looks. A pace held for longer than two
 *  years says little about where an account will land. */
const HORIZON_DAYS = 2 * 365;

// ── What a rank still asks ──────────────────────────────────────────────────

export interface RankOutlook {
  def: GroupDef;
  met: boolean;
  /** Every one of these is needed… */
  rows: TgtRow[];
  /** …and all the rows of any one of these. Empty once one is met. */
  anyOf: TgtRow[][];
  /** The days that nothing but waiting shortens: account age, seed times. */
  wait: number;
  /** The wait rests on a seed time, which only grows while you seed. */
  waitApprox: boolean;
  /** A seed time it waits on is qui's estimate, which reads high. */
  waitEstimated: boolean;
  /** Days until it is met at the present pace; undefined when some of it is
   *  getting no closer, or can't be measured. */
  days: number | undefined;
}

const unmet = (r: TgtRow) => !!r.unavailable || r.pct < 100;
const takesTime = (r: TgtRow) => !!(r.etaExact || r.etaApprox) && r.etaDays != null;
/** Will be done before the rank's waiting is, at its present pace. */
const onCourse = (r: TgtRow) => r.pacing?.state === 'on_track';

/** Whether a rank can be worked toward, rather than only being given. */
export function canBeEarned(g: GroupDef): boolean {
  const req = g.requirements ?? {};
  return Object.keys(groupRequirementsToTargets(req)).length > 0 || !!req.any_of?.length || !!req.min_counts?.length;
}

export function rankOutlook(def: GroupDef, t: Tracker, stats: TrackerStatsResponse | undefined): RankOutlook {
  const req = def.requirements ?? {};
  const measure = (deadline?: string) => {
    const rowsFor = (r: GroupRequirements, always: boolean) => {
      const targets = groupRequirementsToTargets(r);
      const deadlines = deadline ? Object.fromEntries(Object.keys(targets).map(k => [k, deadline])) : {};
      return targetRowsFor(targets, stats, t.min_ratio, always, deadlines);
    };
    return { rows: [...rowsFor(req, false), ...countRowsFor(def, stats)], anyOf: (req.any_of ?? []).map(r => rowsFor(r, true)) };
  };

  let { rows, anyOf } = measure();
  const waiting = rows.filter(r => unmet(r) && takesTime(r));
  const wait = Math.ceil(Math.max(0, ...waiting.map(r => r.etaDays!)));
  const waitApprox = waiting.some(r => !r.etaExact && Math.ceil(r.etaDays!) >= wait);
  const waitEstimated = waiting.some(r => r.estimated);
  // The wait is the time there is for everything else: measure it against that.
  if (wait > 0) ({ rows, anyOf } = measure(new Date(Date.now() + wait * 86400_000).toISOString().slice(0, 10)));

  if (anyOf.some(alt => alt.length > 0 && !alt.some(unmet))) anyOf = [];
  const daysFor = (rs: TgtRow[]): number | undefined => {
    let days = 0;
    for (const r of rs.filter(unmet)) {
      const d = r.etaDays ?? (onCourse(r) ? wait : undefined);
      if (d === undefined) return undefined;
      days = Math.max(days, d);
    }
    return days;
  };
  const altDays = anyOf.map(daysFor).filter((d): d is number => d !== undefined);
  const base = daysFor(rows);
  const days = base === undefined || (anyOf.length > 0 && !altDays.length) ? undefined
    : Math.max(base, altDays.length ? Math.min(...altDays) : 0);

  return { def, rows, anyOf, wait, waitApprox, waitEstimated, days, met: !rows.some(unmet) && !anyOf.length };
}

const trackOf = (g: GroupDef | undefined) => g?.track ?? '';
const indexOfRank = (groups: GroupDef[], name: string) =>
  groups.findIndex(g => g.name.toLowerCase() === name.trim().toLowerCase());

/** The ranks to work toward from the one held: those after it on its track.
 *  From a rank the def doesn't know, the whole main ladder, and the same from
 *  a side-track rank with nothing to earn after it (one staff give): it says
 *  nothing about where the account stands on the main ladder. The server's
 *  /api/standing picks the same ones (internal/api/goal.go). */
export function ranksAhead(groups: GroupDef[], held: string): GroupDef[] {
  const at = indexOfRank(groups, held);
  const ahead = groups.filter((g, i) => i > at && trackOf(g) === trackOf(groups[at]) && canBeEarned(g));
  if (ahead.length || trackOf(groups[at]) === '') return ahead;
  return groups.filter(g => trackOf(g) === '' && canBeEarned(g));
}

// ── Suggestions ─────────────────────────────────────────────────────────────

const name = (o: RankOutlook) => html(`<b>${esc(o.def.name)}</b>`);

/** The part of a rank that waiting alone won't do, in words. */
function workLeft(o: RankOutlook): string[] {
  const word = (r: TgtRow) => r.unavailable ? th('coach.unseen', { stat: r.label, target: r.tgt })
    : r.estimated ? th('coach.estimated', { stat: r.label, target: r.tgt })
    : th('coach.progress', { stat: r.label, now: r.cur, target: r.tgt });
  const work = (rs: TgtRow[]) => rs.filter(r => unmet(r) && !takesTime(r) && !onCourse(r));
  const out = work(o.rows).map(word);
  const alts = o.anyOf.map(work);
  if (alts.length && alts.every(a => a.length)) {
    const list = listOf(alts.map(a => listOf(a.map(word))), 'or');
    out.push(alts.length > 1 ? th('coach.either', { list: html(list) }) : list);
  }
  return out;
}

const onlyTime = (o: RankOutlook) => o.wait > 0 && !workLeft(o).length;

function describe(o: RankOutlook): string {
  const left = workLeft(o);
  const work = html(listOf(left));
  const rank = name(o);
  if (!o.wait) return left.length ? th('coach.still_needs', { rank, work }) : th('coach.only_time', { rank });
  const time = fmtEtaDays(o.wait);
  const rest = o.rows.some(r => unmet(r) && !takesTime(r)) || o.anyOf.length > 0;
  const said = o.waitApprox
    ? left.length ? th('coach.about_then', { rank, time, work }) : rest ? th('coach.about_rest', { rank, time }) : th('coach.about', { rank, time })
    : left.length ? th('coach.at_least', { rank, time, work }) : rest ? th('coach.away_rest', { rank, time }) : th('coach.away', { rank, time });
  return o.waitEstimated ? `${said} ${th('coach.estimate')}` : said;
}

/** What to do, from the ranks ahead in order: the next one, the one after
 *  it, and where the account is heading anyway. As HTML. */
export function coachTips(ahead: RankOutlook[]): string[] {
  if (!ahead.length) return [tr('coach.there_is_no_higher_rank')];
  const tips: string[] = [];
  const first = ahead.findIndex(o => !o.met);
  const ready = ahead[(first < 0 ? ahead.length : first) - 1];
  if (ready) tips.push(th('coach.met_all', { rank: name(ready) }));

  const rest = first < 0 ? [] : ahead.slice(first).filter(o => !o.met);
  const [next, then] = rest;
  if (next) tips.push(describe(next));
  if (then) tips.push(th('coach.further', { advice: html(describe(then)) }));

  const heading = rest.filter(o => o.days !== undefined && o.days <= HORIZON_DAYS).pop();
  const said = heading && (heading === next || heading === then) && onlyTime(heading);
  if (heading && !said) tips.push(th('coach.carry_on', { rank: name(heading), time: fmtEtaDays(heading.days!) }));
  return tips;
}

// ── Drawing ─────────────────────────────────────────────────────────────────

/** What's needed of a row while the rank's waiting lasts. */
function paceLine(r: TgtRow): string {
  const p = r.pacing;
  if (!p || r.unavailable || !unmet(r) || takesTime(r)) return '';
  const by = fmtDueDate(r.deadline ?? '');
  const text = p.state === 'on_track' ? tr('coach.on_course_for', { by })
    : p.state === 'ratio_info' ? (p.neededUploadGiB > 0 ? tr('coach.more_upload', { amount: fmtGib(p.neededUploadGiB) }) : '')
    : p.required > 0 ? tr('coach.more_by', { amount: fmtGoalAmount(r.key ?? '', p.required * p.daysLeft), date: by }) : '';
  return text ? `<div class="target-goal-line${p.state === 'on_track' ? ' coach-on-course' : ''}">${esc(text)}</div>` : '';
}

function rankBody(o: RankOutlook, settings: AppSettings): string {
  const row = (r: TgtRow) => renderTargetRow({ ...r, pacing: undefined }, settings) + paceLine(r);
  const left = o.rows.filter(unmet);
  const done = o.rows.filter(r => !unmet(r)).map(r => r.label);
  const req = o.def.requirements ?? {};
  return `<div class="coach-rank-body">
    ${left.filter(r => !takesTime(r)).map(row).join('')}
    ${o.anyOf.length ? anyOfBlock(o.anyOf.map(alt => alt.map(row).join(''))) : ''}
    ${left.filter(takesTime).map(row).join('')}
    ${done.length ? `<div class="coach-done"><i class="fas fa-check" aria-hidden="true"></i> ${esc(listOf(done))}</div>` : ''}
    ${req.note ? `<div class="target-group-desc">${esc(req.note)}</div>` : ''}
    ${canBeEarned(o.def) ? '' : `<div class="detail-empty">${esc(req.description || tr('coach.no_requirements_listed'))}</div>`}
  </div>`;
}

/** A rank's standing, for the corner of its card. */
function standing(o: RankOutlook): string {
  if (o.met) return `<span class="targets-eta targets-eta--ready">${th('coach.requirements_met')}</span>`;
  if (o.days !== undefined) {
    const exact = o.rows.filter(unmet).every(r => r.etaExact) && !o.anyOf.length;
    return `<span class="targets-eta">${exact ? th('common.in', { time: fmtEtaDays(o.days) }) : `≈ ${esc(fmtEtaDays(o.days))}`}</span>`;
  }
  return o.wait ? `<span class="targets-eta" title="${th('coach.at_the_earliest')}">${esc(fmtEtaDays(o.wait))}+</span>` : '';
}

const rankName = (o: RankOutlook, settings: AppSettings) =>
  `<span class="coach-rank-name">${renderGroupBadge(o.def, o.def.name, settings)}${buildPerkIcons(o.def, settings)}</span>`;

const OPEN_KEY = 'yata.detail.coach';
/** The sections the user has open, kept across the page's redraws. */
const opened = new Set<string>(localStore.get(OPEN_KEY) === '1' ? ['coach'] : []);
const details = (key: string, cls: string, summary: string, body: string) =>
  `<details class="${cls}" data-coach="${esc(key)}"${opened.has(key) ? ' open' : ''}><summary>${summary}</summary>${body}</details>`;

/** Forget which ranks were opened, for another tracker's page. */
export function resetCoach(): void {
  for (const key of opened) if (key.startsWith('rank:')) opened.delete(key);
}

/** The coach, closed until the user opens it; empty for a tracker with no
 *  ladder, or no stats yet to measure against one. */
export function coachHtml(t: Tracker, stats: TrackerStatsResponse | undefined, groupDefs: TrackerGroupMap, settings: AppSettings): string {
  const groups = groupDefs[t.def_key ?? ''] ?? [];
  if (!groups.some(canBeEarned) || !Object.keys(stats?.fields ?? {}).length) return '';

  const held = strOf(stats, 'group');
  const at = indexOfRank(groups, held);
  const outlooks = new Map(groups.map(g => [g, rankOutlook(g, t, stats)]));
  const ahead = ranksAhead(groups, held).map(g => outlooks.get(g)!);

  const cards = ahead.filter(o => !o.met).slice(0, COMING_UP).map(o => `<div class="coach-rank">
      <div class="coach-rank-head">${rankName(o, settings)}${standing(o)}</div>
      ${rankBody(o, settings)}
    </div>`).join('');

  // The main ladder, then those to work up, then the ranks that are only given.
  const place = (track: string) => !track ? 0 : groups.some(g => trackOf(g) === track && canBeEarned(g)) ? 1 : 2;
  const tracks = [...new Set(groups.map(trackOf))].sort((a, b) => place(a) - place(b));
  const every = tracks.map(track => `${track ? `<div class="coach-track">${esc(track)}</div>` : ''}
    ${groups.map((g, i) => {
      if (trackOf(g) !== track) return '';
      const o = outlooks.get(g)!;
      const status = i === at ? `<span class="targets-eta targets-eta--ready">${th('coach.your_rank')}</span>`
        : !canBeEarned(g) || (i < at && track === trackOf(groups[at])) ? '' : standing(o);
      return details(`rank:${g.name}`, `coach-rank${i === at ? ' is-held' : ''}`, `${rankName(o, settings)}${status}`, rankBody(o, settings));
    }).join('')}`).join('');

  return details('coach', 'coach', tr('coach.progression_coach'), `<div class="coach-body">
    <ul class="coach-tips">${coachTips(ahead).map(tip => `<li>${tip}</li>`).join('')}</ul>
    ${at < 0 ? `<div class="detail-empty">${th('coach.yata_doesnt_know_your_rank')}</div>` : ''}
    ${cards ? `<div class="coach-ranks">${cards}</div>` : ''}
    ${details('every', 'coach-every', tr('coach.every_rank'), `<div class="coach-list">${every}</div>`)}
  </div>`);
}

/** Remember what's opened and closed inside root, which outlives its content. */
export function wireCoach(root: HTMLElement): void {
  if (root.dataset['coachWired']) return;
  root.dataset['coachWired'] = '1';
  // "toggle" doesn't bubble, so it's caught on its way down.
  root.addEventListener('toggle', e => {
    const el = e.target as HTMLDetailsElement;
    const key = el.dataset?.['coach'];
    if (!key) return;
    if (el.open) opened.add(key); else opened.delete(key);
    if (key === 'coach') localStore.set(OPEN_KEY, el.open ? '1' : '0');
  }, true);
}
