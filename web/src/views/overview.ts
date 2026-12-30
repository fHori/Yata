// views/overview.ts — the overview layout's top half: the totals pick what one
// chart shows, with the trackers behind it, the ranks coming up and what needs
// a look beneath. Only for themes that ask for it (utils/layout.ts).
import * as api from '../api';
import { renderChart } from '../components/chart';
import { appSettings, fieldOf, groupDefs, historyData, numOf, scrapeStatus, statsCache, strOf, trackers } from '../state';
import type { Tracker } from '../types';
import { loginDue } from '../utils/account';
import { isOff, trackerStatus } from '../utils/filters';
import { errLabel, esc, fmtEtaDays, fmtTrackerName, parseRatio } from '../utils/format';
import { hnrView } from '../utils/hnr';
import { overviewLayout } from '../utils/layout';
import { go } from '../utils/nav';
import { OVERVIEW_METRICS, rankTrackers, totalSeries } from '../utils/overview';
import type { FieldSeries } from '../utils/overview';
import { fmtSignedDelta, fmtUnitValue, HISTORY_RANGES, metricUnit } from '../utils/series';
import type { HistoryRangeKey } from '../utils/series';
import { localStore } from '../utils/storage';
import type { HistorySeriesResponse } from '../types';
import { drawRowSparks, nextRank } from './grid';
import type { TgtRow } from './grid';
import { presetHistory } from './history';

const METRIC_KEY = 'yata.overview.metric';
const RANGE_KEY = 'yata.overview.range';
const ROWS = 6;

const savedMetric = localStore.get(METRIC_KEY) ?? '';
let metric = Object.keys(OVERVIEW_METRICS).includes(savedMetric) ? savedMetric : 'uploaded';
let range: HistoryRangeKey = HISTORY_RANGES.find(r => r.key === localStore.get(RANGE_KEY))?.key ?? '30d';
let resp: HistorySeriesResponse | null = null;
let respRange = '';
let failed = false;
let loading = false;
let seq = 0;

const cards = () => document.querySelectorAll<HTMLElement>('#grid-agg-cards [data-metric]');
const label = (t: Tracker) => esc(fmtTrackerName(t.name, t.abbr ?? '', appSettings.tracker_name_mode));

/** Reads the history again: on a new range, and when the totals' own is read. */
export async function loadOverview(): Promise<void> {
  if (!overviewLayout()) return;
  const turn = ++seq;
  const asked = range;
  loading = true;
  const { ok, data } = await api.fetchHistorySeries({
    fields: ['uploaded', 'downloaded', 'buffer', 'ratio', 'avg_seed_time', 'uptime'], range: asked,
  });
  if (turn !== seq) return;
  loading = false;
  failed = !ok || !Array.isArray(data?.series);
  if (!failed) { resp = data; respRange = asked; }
  renderOverview();
}

/** Draws it from what is loaded, or takes it away when the theme has no use for it. */
export function renderOverview(): void {
  const root = document.getElementById('overview');
  if (!root) return;
  const on = overviewLayout();
  cards().forEach(c => {
    if (!on) { ['role', 'tabindex', 'aria-pressed'].forEach(a => c.removeAttribute(a)); return; }
    c.setAttribute('role', 'button');
    c.tabIndex = 0;
    c.setAttribute('aria-pressed', String(c.dataset['metric'] === metric));
  });
  const used = trackers.filter(t => !isOff(t));
  if (!on || !used.length) { root.innerHTML = ''; return; }
  if (!root.clientWidth) return; // another page is up; drawn on the way back
  if (respRange !== range && !loading && !failed) void loadOverview();
  drawRowSparks(historyData);

  if (!root.firstElementChild) build(root);
  root.querySelectorAll<HTMLElement>('[data-ov-range]').forEach(b => {
    const active = b.dataset['ovRange'] === range;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
  const ids = new Set(used.map(t => t.id));
  const series: FieldSeries[] = respRange === range ? (resp?.series ?? []).filter(s => ids.has(s.tracker_id)) : [];
  drawTotal(series, used);
  set('ov-ranked-title', OVERVIEW_METRICS[metric].list);
  set('ov-ranked', rankedHtml(series, used));
  set('ov-next', nextHtml(used));
  set('ov-attention', attentionHtml(used));
}

function build(root: HTMLElement): void {
  root.innerHTML = `<section class="ov-chart-card">
      <div class="ov-chart-head">
        <h2 id="ov-chart-title"></h2>
        <button type="button" class="ov-link" id="ov-history">Open in History</button>
        <div class="history-ranges" role="group" aria-label="Range">${HISTORY_RANGES.map(r =>
          `<button type="button" class="history-range-btn" data-ov-range="${r.key}">${esc(r.label)}</button>`).join('')}</div>
      </div>
      <div id="ov-chart"></div>
    </section>
    <div class="ov-panels">
      <section class="ov-panel"><h2 id="ov-ranked-title"></h2><div id="ov-ranked"></div></section>
      <section class="ov-panel"><h2>Needs attention</h2><div id="ov-attention"></div></section>
      <section class="ov-panel ov-panel-wide"><h2>Next ranks</h2><div id="ov-next"></div></section>
    </div>`;
  root.querySelectorAll<HTMLElement>('[data-ov-range]').forEach(b => {
    b.onclick = () => {
      range = b.dataset['ovRange'] as HistoryRangeKey;
      localStore.set(RANGE_KEY, range);
      failed = false;
      void loadOverview();
      renderOverview();
    };
  });
  document.getElementById('ov-history')!.onclick = () => {
    presetHistory(metric, trackers.filter(t => !isOff(t)).map(t => t.id), 'value');
    go({ page: 'view', view: 'history' });
  };
}

function set(id: string, html: string): void {
  const el = document.getElementById(id);
  if (el && el.innerHTML !== html) el.innerHTML = html;
}

function drawTotal(series: FieldSeries[], used: Tracker[]): void {
  const el = document.getElementById('ov-chart');
  if (!el) return;
  set('ov-chart-title', OVERVIEW_METRICS[metric].label);
  const seeding = Object.fromEntries(used.map(t => [t.id, numOf(statsCache[t.id], 'seeding') ?? 0]));
  const points = totalSeries(metric, series, seeding);
  if (points.length < 2) {
    el.innerHTML = `<div class="ov-empty ov-chart-empty">${
      respRange === range ? 'Not enough history yet' : failed ? 'Couldn’t load the history' : 'Loading…'}</div>`;
    return;
  }
  const unit = metricUnit(metric);
  renderChart(el, {
    series: [{ id: 'total', label: OVERVIEW_METRICS[metric].label, color: '--accent', unit, points,
      ...(unit === 'percent' ? { gapSec: 1.5 * 86400 } : {}) }],
    from: points[0][0], to: resp!.range.to, height: 300, pins: [], tooltip: true, fit: true,
  });
}

/** One line of a panel: a tracker, a figure, a bar. The whole line opens it. */
const row = (t: Tracker, figure: string, bar: number | null, sub = '') =>
  `<button type="button" class="ov-item" data-click="openTrackerDetail" data-id="${esc(t.id)}">
    <span class="ov-item-name">${label(t)}</span><span class="ov-item-fig">${figure}</span>
    ${sub ? `<span class="ov-item-sub">${sub}</span>` : ''}
    ${bar === null ? '' : `<span class="ov-bar"><span style="width:${(bar * 100).toFixed(1)}%"></span></span>`}
  </button>`;

const empty = (text: string) => `<div class="ov-empty">${text}</div>`;

function rankedHtml(series: FieldSeries[], used: Tracker[]): string {
  const rows = rankTrackers(metric, series, ROWS);
  if (!rows.length) return empty(respRange === range ? (OVERVIEW_METRICS[metric].by === 'change' ? 'No change in this range' : 'No history yet') : failed ? 'Couldn’t load the history' : 'Loading…');
  return rows.map(r => {
    const t = used.find(x => x.id === r.id)!;
    return row(t, esc(r.change ? fmtSignedDelta(r.unit, r.value) : fmtUnitValue(r.unit, r.value)), r.share);
  }).join('');
}

/** What is left for a rank, in words: what takes work, then what only takes time. */
export function planHtml(left: TgtRow[], either: TgtRow[][]): string {
  const say = (r: TgtRow, first: boolean) => {
    if (r.unavailable || !r.need) return `${esc(r.label)} <b>${esc(r.tgt)}</b>${r.unavailable ? ', not reported here' : ''}`;
    const { verb, amount, what } = r.need;
    // A verb goes on in small letters after the first; a stat's name stays as it is.
    return `${esc(first || verb.endsWith(':') ? verb : verb[0].toLowerCase() + verb.slice(1))} <b>${esc(amount)}</b>${what ? ` ${esc(what)}` : ''}`;
  };
  const list = (rows: TgtRow[], first: boolean) => rows.map((r, i) => say(r, first && !i)).join(' and ');
  const time = (r: TgtRow) => !!(r.etaExact || r.etaApprox);
  const parts = [...left.filter(r => !time(r)), ...left.filter(time)].map(r => [r]);
  return [
    ...parts.map(p => list(p, true)),
    ...(either.length ? [either.map((w, i) => list(w, !i)).join(', or ')] : []),
  ].map(p => `<span class="ov-do">${p}</span>`).join('');
}

function nextHtml(used: Tracker[]): string {
  const order = (n: { ready: boolean; days: number; pct: number }) => n.ready ? -1 : n.days > 0 ? n.days : 1e6 - n.pct;
  const list = used.flatMap(t => {
    const n = t.target_group ? nextRank(t, statsCache[t.id], groupDefs) : null;
    return n ? [{ t, n }] : [];
  }).sort((a, b) => order(a.n) - order(b.n));
  if (!list.length) return empty('No target ranks set');
  const etas = appSettings.show_target_etas !== false;
  return list.slice(0, ROWS).map(({ t, n }) => `<button type="button" class="ov-item ov-plan" data-click="openTrackerDetail" data-id="${esc(t.id)}">
    <span class="ov-plan-who"><span class="ov-item-name">${label(t)}</span><span class="ov-item-sub">to ${esc(t.target_group ?? '')}</span></span>
    <span class="ov-plan-do">${n.ready ? '<span class="ov-ready">Eligible now</span>' : planHtml(n.left, n.either)}</span>
    <span class="ov-bar"><span style="width:${n.pct.toFixed(1)}%"></span></span>
    <span class="ov-item-fig">${n.ready ? '' : etas && n.days > 0 ? `≈ ${esc(fmtEtaDays(n.days))}${n.more ? '+' : ''}` : `${Math.floor(n.pct)}%`}</span>
  </button>`).join('') + (list.length > ROWS ? empty(`${list.length - ROWS} more`) : '');
}

/** What is wrong with a tracker or waiting on it, worst first. */
function issues(t: Tracker): { text: string; bad: boolean }[] {
  const s = statsCache[t.id], ss = scrapeStatus[t.id];
  const out: { text: string; bad: boolean }[] = [];
  if (trackerStatus(t, s) === 'unreachable') out.push({ text: errLabel(s?.error_kind || s?.error || 'error'), bad: true });
  const hnr = hnrView(s, appSettings);
  if (hnr.attention) out.push({ text: `${hnr.active ?? hnr.total ?? 0} hit and run${(hnr.active ?? hnr.total) === 1 ? '' : 's'}`, bad: true });
  const ratio = parseRatio(strOf(s, 'ratio'));
  const required = parseRatio(strOf(s, 'required_ratio'));
  const min = required > 0 ? required : t.min_ratio ?? 0;
  if (min > 0 && ratio < min) out.push({ text: `Ratio under ${min}`, bad: true });
  if (ss?.cookie_expired) out.push({ text: 'Cookie expired', bad: false });
  if (loginDue(s)) out.push({ text: 'Login due', bad: false });
  const flag = (key: string) => String(fieldOf(s, key)?.value ?? '') === 'true';
  if (appSettings.show_unread_mail !== false && flag('unread_mail')) out.push({ text: 'Unread mail', bad: false });
  if (appSettings.show_unread_notifications !== false && flag('unread_notifications')) out.push({ text: 'Unread notifications', bad: false });
  return out;
}

function attentionHtml(used: Tracker[]): string {
  const list = used.map(t => ({ t, is: issues(t) })).filter(x => x.is.length)
    .sort((a, b) => b.is.filter(i => i.bad).length - a.is.filter(i => i.bad).length);
  if (!list.length) return empty('Nothing right now');
  return list.slice(0, ROWS).map(({ t, is }) => row(t,
    `<span class="sdot ${is.some(i => i.bad) ? 'red' : 'amber'}"></span>`, null, esc(is.map(i => i.text).join(' · ')))).join('')
    + (list.length > ROWS ? empty(`${list.length - ROWS} more`) : '');
}

function pick(e: Event): void {
  if (!overviewLayout()) return;
  const card = (e.target as HTMLElement).closest<HTMLElement>('[data-metric]');
  if (!card) return;
  metric = card.dataset['metric']!;
  localStore.set(METRIC_KEY, metric);
  renderOverview();
}

export function wireOverview(): void {
  const strip = document.getElementById('grid-agg-cards');
  strip?.addEventListener('click', pick);
  strip?.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    pick(e);
  });
}
