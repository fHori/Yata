// utils/overview.ts — the numbers behind the overview's chart and ranked list
import type { SeriesUnit } from './series';
import { metricUnit, portfolioSeries } from './series';

type Points = [number, number][];
export interface FieldSeries { tracker_id: string; field: string; points: Points }

/** What each total charts, and how its list ranks the trackers. */
export const OVERVIEW_METRICS: Record<string, { label: string; list: string; by: 'change' | 'low' | 'high' }> = {
  uploaded:      { label: 'Uploaded',      list: 'Most uploaded',     by: 'change' },
  downloaded:    { label: 'Downloaded',    list: 'Most downloaded',   by: 'change' },
  buffer:        { label: 'Buffer',        list: 'Buffer change',     by: 'change' },
  ratio:         { label: 'Ratio',         list: 'Lowest ratio',      by: 'low' },
  avg_seed_time: { label: 'Avg seed time', list: 'Longest seed time', by: 'high' },
  uptime:        { label: 'Uptime',        list: 'Lowest uptime',     by: 'low' },
};

/** Sum over trackers. One first recorded inside the window counts from the start
 *  at its first value: adding a tracker is not a gain. */
function total(lists: Points[]): Points {
  const full = lists.filter(p => p.length);
  if (!full.length) return [];
  const start = Math.min(...full.map(p => p[0][0]));
  return portfolioSeries(full.map(p => p[0][0] > start ? [[start, p[0][1]] as [number, number], ...p] : p));
}

/** Combines two totals at every time either has a point. */
function combine(a: Points, b: Points, fn: (x: number, y: number) => number | null): Points {
  const at = (p: Points) => {
    let i = 0;
    return (t: number) => { while (i + 1 < p.length && p[i + 1][0] <= t) i++; return p[i][1]; };
  };
  if (!a.length || !b.length) return [];
  const va = at(a), vb = at(b);
  return [...new Set([...a, ...b].map(p => p[0]))].sort((x, y) => x - y).flatMap(t => {
    const v = fn(va(t), vb(t));
    return v === null ? [] : [[t, v] as [number, number]];
  });
}

/** The line for one total, measured as its card's number is: buffer is all
 *  uploads minus all downloads, ratio one divided by the other, seed time an
 *  average weighted by what each tracker seeds now, uptime a plain average. */
export function totalSeries(metric: string, series: FieldSeries[], seeding: Record<string, number>): Points {
  const of = (field: string) => series.filter(s => s.field === field);
  const sum = (field: string) => total(of(field).map(s => s.points));
  switch (metric) {
    case 'buffer': return combine(sum('uploaded'), sum('downloaded'), (u, d) => u - d);
    case 'ratio':  return combine(sum('uploaded'), sum('downloaded'), (u, d) => d > 0 ? u / d : null);
    case 'avg_seed_time': {
      const list = of(metric).filter(s => s.points.length && (seeding[s.tracker_id] ?? 0) > 0);
      const all = list.reduce((n, s) => n + seeding[s.tracker_id], 0);
      return total(list.map(s => s.points.map(([t, v]) => [t, v * seeding[s.tracker_id] / all])));
    }
    case 'uptime': {
      const days = new Map<number, number[]>();
      for (const s of of(metric)) for (const [t, v] of s.points) days.set(t, [...(days.get(t) ?? []), v]);
      return [...days].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, v.reduce((x, y) => x + y, 0) / v.length]);
    }
    default: return sum(metric);
  }
}

/** What one tracker added to a total: the total without its change, and how
 *  much of the whole change is its own (null when that says nothing, as when
 *  others went the other way). Only for totals that add up. */
export function shareOf(metric: string, series: FieldSeries[], id: string, line: Points): { points: Points; gain: number; part: number | null } | null {
  if (!['uploaded', 'downloaded', 'buffer'].includes(metric) || line.length < 2) return null;
  const own = totalSeries(metric, series.filter(s => s.tracker_id === id), {});
  if (!own.length) return null;
  let i = 0;
  const points = line.map(([t, v]): [number, number] => {
    while (i + 1 < own.length && own[i + 1][0] <= t) i++;
    return [t, v - (own[i][1] - own[0][1])];
  });
  const end = line.length - 1;
  const gain = line[end][1] - points[end][1];
  const all = line[end][1] - line[0][1];
  const part = all ? gain / all : 0;
  return gain ? { points, gain, part: part > 0 && part <= 1 ? part : null } : null;
}

export interface Ranked { id: string; value: number; share: number; unit: SeriesUnit; change: boolean }

/** The trackers that matter most to a total, first the one that does most. */
export function rankTrackers(metric: string, series: FieldSeries[], max: number): Ranked[] {
  const by = OVERVIEW_METRICS[metric].by;
  const rows = series.filter(s => s.field === metric && s.points.length > (by === 'change' ? 1 : 0)).map(s => {
    const last = s.points[s.points.length - 1][1];
    const value = by === 'change' ? last - s.points[0][1]
      : metric === 'uptime' ? s.points.reduce((n, p) => n + p[1], 0) / s.points.length : last;
    return { id: s.tracker_id, value };
  }).filter(r => by !== 'change' || r.value !== 0);
  rows.sort((a, b) => by === 'low' ? a.value - b.value : by === 'high' ? b.value - a.value : Math.abs(b.value) - Math.abs(a.value));
  const top = rows.slice(0, max);
  const scale = metric === 'uptime' ? 100 : Math.max(...top.map(r => Math.abs(r.value)), 1e-9);
  return top.map(r => ({ ...r, share: Math.min(1, Math.abs(r.value) / scale), unit: metricUnit(metric), change: by === 'change' }));
}
