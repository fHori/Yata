// utils/targets.ts — which stats a tracker can have a target on, and how a
// target's value reads and is stored. Shared by the edit panel's target builder
// and the dashboard's targets popover; no DOM, so it can be tested.
import { tr } from '../i18n/i18n';
import type { Tracker, TrackerStatsResponse } from '../types';
import { fieldLabel, fmtAgeDays, fmtSeedTime } from './format';
import { parseAgeDays, parseSeedTime } from './parse';

export interface TargetSpec {
  key: string;         // targets-map key
  label: string;
  placeholder: string;
  hint?: string;
}

/** The classic targets with friendly labels/formats. Availability is still
 *  gated on the tracker reporting the backing stat. */
const CORE_TARGET_SPECS: TargetSpec[] = [
  { key: 'uploaded',      get label() { return tr('common.uploaded'); },      get placeholder() { return tr('targets.e_g_500_gib'); } },
  { key: 'downloaded',    get label() { return tr('common.downloaded'); },    get placeholder() { return tr('targets.e_g_100_gib'); } },
  { key: 'ratio',         get label() { return tr('common.ratio'); },         get placeholder() { return tr('common.example', { value: '5.00' }); } },
  { key: 'seed_size',     get label() { return tr('common.seed_size'); },     get placeholder() { return tr('targets.e_g_5_tib'); } },
  { key: 'total_uploads', get label() { return tr('common.total_uploads'); }, get placeholder() { return tr('common.example', { value: '50' }); } },
  { key: 'avg_seed',      get label() { return tr('common.avg_seed_time'); }, get placeholder() { return tr('targets.e_g_3m_or_90d'); } },
  { key: 'total_seedtime', get label() { return tr('common.total_seed_time'); }, get placeholder() { return tr('targets.e_g_2y_or_700d'); }, get hint() { return tr('targets.every_torrents_seed_time_added'); } },
  { key: 'days',          get label() { return tr('common.account_age'); },   get placeholder() { return tr('targets.e_g_1y_6m_or'); }, get hint() { return tr('targets.y_m_w_d_or'); } },
  { key: 'bonus_points',  get label() { return tr('common.bonus_points'); },  get placeholder() { return tr('common.example', { value: '25000' }); } },
  { key: 'snatched',      get label() { return tr('common.snatched'); },      get placeholder() { return tr('common.example', { value: '100' }); } },
  { key: 'adoptions',     get label() { return tr('common.adoptions'); },     get placeholder() { return tr('common.example', { value: '10' }); } },
  // Backed by the monthly_uploads stat where a tracker reports it (Aither's
  // torrent_uploads_month); still offered where none does, so the requirement
  // can be recorded — it just renders as an untrackable row there.
  { key: 'monthly_uploads', get label() { return tr('targets.monthly_uploads'); }, get placeholder() { return tr('common.example', { value: '4' }); }, get hint() { return tr('targets.uploads_this_month_where_the'); } },
];

/** Merged stat field that backs each core target key. */
const TARGET_BACKING_FIELD: Record<string, string> = {
  uploaded: 'uploaded', downloaded: 'downloaded', ratio: 'ratio',
  seed_size: 'seed_size', total_uploads: 'uploads_approved',
  avg_seed: 'avg_seed_time', total_seedtime: 'total_seedtime', days: 'join_date', bonus_points: 'bonus_points',
  snatched: 'snatched', adoptions: 'adoptions', monthly_uploads: 'monthly_uploads',
};

/** Fields that never make sense as numeric targets (identity and meta). */
const TARGET_EXCLUDED_FIELDS = new Set([
  'username', 'group', 'join_date', 'user_id', 'active_event',
  'active_event_ends_at', 'active_events', 'unread_mail', 'unread_notifications',
]);

/** How to label and prompt for a target: as one of the tracker's available
 *  stats, or a core one it doesn't report, or else by the key's own name. */
export function targetSpecFor(key: string, available: TargetSpec[]): TargetSpec {
  return available.find(s => s.key === key)
    ?? CORE_TARGET_SPECS.find(s => s.key === key)
    ?? { key, label: fieldLabel(key), placeholder: tr('common.example', { value: '100' }) };
}

/** Stats this tracker can target: the core set (where the backing stat is
 *  reported — or all of it before any stats exist) plus every numeric
 *  tracker-specific extra (fl_tokens, upload_snatches, HUNO's *_seeds, …). */
export function buildAvailableTargetSpecs(t: Tracker, resp: TrackerStatsResponse | undefined): TargetSpec[] {
  const fields = resp?.fields ?? {};
  const noStats = Object.keys(fields).length === 0;
  const have = (f: string) =>
    fields[f]?.value != null || (f === 'join_date' && !!t.join_date);

  const out: TargetSpec[] = [];
  for (const spec of CORE_TARGET_SPECS) {
    // monthly_uploads stays offered even where the tracker doesn't report it,
    // so the requirement can still be recorded against a ladder that uses it.
    if (spec.key === 'monthly_uploads' || noStats || have(TARGET_BACKING_FIELD[spec.key])) out.push(spec);
  }
  const coreBacked = new Set(Object.values(TARGET_BACKING_FIELD));
  for (const key of Object.keys(fields).sort()) {
    if (coreBacked.has(key) || TARGET_EXCLUDED_FIELDS.has(key)) continue;
    const n = parseFloat(String(fields[key]?.value ?? '').replace(/,/g, ''));
    if (isNaN(n)) continue;
    out.push({ key, label: fieldLabel(key), placeholder: tr('common.example', { value: '100' }) });
  }
  return out;
}

/** Targets that are durations, stored as plain seconds. */
const DURATION_TARGETS = new Set(['avg_seed', 'total_seedtime']);

/** Stored value → what the input shows (days and durations are stored normalized). */
export function targetDisplayValue(key: string, stored: string): string {
  if (key === 'days') {
    const d = parseAgeDays(stored);
    return d != null ? fmtAgeDays(d) : stored;
  }
  if (DURATION_TARGETS.has(key)) {
    const s = parseSeedTime(stored);
    return s !== null ? fmtSeedTime(s) : stored;
  }
  return stored;
}

/** Normalize a raw target input to its stored form (days and durations parse to a
 *  number string; everything else is passed through). Returns null when the
 *  value is empty or unparseable, so the caller can drop the row. */
export function normalizeTargetValue(key: string, raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  if (key === 'days')     { const d = parseAgeDays(v);  return d != null ? String(d) : null; }
  if (DURATION_TARGETS.has(key)) { const s = parseSeedTime(v); return s !== null ? String(s) : null; }
  return v;
}
