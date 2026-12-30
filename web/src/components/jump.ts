// components/jump.ts — press / (or the magnifier in the header) and type to go
// to a tracker or a page, or to act on a tracker.
import { appSettings, numOf, statsCache, strOf, trackers } from '../state';
import type { Tracker, ViewMode } from '../types';
import { esc, fmtRatio, fmtTrackerName, parseRatio, safeUrl } from '../utils/format';
import { modalFocusFor } from '../utils/dialog';
import { isOff } from '../utils/filters';
import { go } from '../utils/nav';
import { displaySize } from '../utils/units';
import { presetHistory } from '../views/history';

export interface JumpItem { group: string; label: string; note?: string; run: () => void }

interface Deps {
  refresh: (id: string) => void;
  /** The tracker's own site was opened from here. */
  opened: (id: string) => void;
}
let deps: Deps;
let items: JumpItem[] = [];
let at = 0;

const root = () => document.getElementById('jump-modal')!;
const input = () => document.getElementById('jump-input') as HTMLInputElement;

/** How well a name answers what was typed: 0 is its start, 1 the start of a
 *  word in it, 2 anywhere in it, -1 not at all. */
export function matchRank(name: string, typed: string): number {
  const n = name.toLowerCase(), q = typed.trim().toLowerCase();
  if (n.startsWith(q)) return 0;
  const i = n.indexOf(q);
  if (i < 0) return -1;
  return n.split(/[^\p{L}\p{N}]+/u).some(w => w.startsWith(q)) ? 1 : 2;
}

function find<T>(list: T[], typed: string, names: (x: T) => string[]): T[] {
  return list.map(x => ({ x, r: Math.min(...names(x).map(n => matchRank(n, typed)).map(r => r < 0 ? 9 : r)) }))
    .filter(f => f.r < 9).sort((a, b) => a.r - b.r).map(f => f.x);
}

const nameOf = (t: Tracker) => fmtTrackerName(t.name, t.abbr ?? '', appSettings.tracker_name_mode);

function noteOf(t: Tracker): string {
  if (isOff(t)) return t.retired ? 'Retired' : 'Disabled';
  const s = statsCache[t.id];
  const ratio = parseRatio(strOf(s, 'ratio')), seeding = numOf(s, 'seeding');
  return [displaySize(strOf(s, 'uploaded')), isNaN(ratio) ? '' : `ratio ${fmtRatio(ratio)}`, seeding === null ? '' : `${seeding.toLocaleString()} seeding`]
    .filter(Boolean).join(' · ');
}

function actionsFor(t: Tracker): JumpItem[] {
  const group = nameOf(t);
  return [
    ...(isOff(t) ? [] : [{ group, label: 'Refresh', run: () => deps.refresh(t.id) }]),
    { group, label: 'Show in History', run: () => { presetHistory('uploaded', [t.id]); go({ page: 'view', view: 'history' }); } },
    ...(t.url ? [{ group, label: 'Open its site', note: '↗', run: () => { window.open(safeUrl(t.url), '_blank', 'noopener'); deps.opened(t.id); } }] : []),
    { group, label: 'Edit', run: () => go({ page: 'settings', tab: 'trackers', form: t.id }) },
  ];
}

/** The pages, named as their own buttons are; one whose button is hidden is off. */
function pages(): JumpItem[] {
  const shown = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)].filter(b => b.style.display !== 'none' && !b.hidden);
  return [
    ...shown('.view-toggle [data-click="setView"]').map(b => ({
      group: 'Pages', label: b.querySelector('.view-btn-label')?.textContent?.trim() ?? '',
      run: () => go({ page: 'view', view: b.dataset['id'] as ViewMode }),
    })),
    ...shown('#settings-tabs [data-tab]').map(b => ({
      group: 'Pages', label: `Settings: ${b.textContent!.trim()}`,
      run: () => go({ page: 'settings', tab: b.dataset['tab']!, form: '' }),
    })),
  ];
}

export function jumpItems(typed: string): JumpItem[] {
  const q = typed.trim();
  const found = q ? find(trackers, q, t => [t.name, t.abbr ?? ''].filter(Boolean)) : trackers;
  const list = found.map(t => ({ group: 'Trackers', label: nameOf(t), note: noteOf(t), run: () => go({ page: 'tracker', id: t.id }) }));
  if (!q) return [...list, ...pages()];
  // What can be done with a tracker shows once the text says which one.
  return [...list, ...(found.length === 1 ? actionsFor(found[0]) : []), ...find(pages(), q, p => [p.label])];
}

function mark(): void {
  root().querySelectorAll<HTMLElement>('[role="option"]').forEach((el, i) => {
    el.setAttribute('aria-selected', String(i === at));
    if (i === at) el.scrollIntoView?.({ block: 'nearest' });
  });
  if (items.length) input().setAttribute('aria-activedescendant', `jump-${at}`);
  else input().removeAttribute('aria-activedescendant');
}

function draw(): void {
  items = jumpItems(input().value);
  at = 0;
  const groups = [...new Set(items.map(i => i.group))];
  document.getElementById('jump-list')!.innerHTML = groups.map((g, n) => `<div role="group" aria-labelledby="jump-g${n}">
    <div class="jump-group" id="jump-g${n}">${esc(g)}</div>
    ${items.map((it, i) => it.group !== g ? '' : `<div class="jump-item" role="option" id="jump-${i}" data-i="${i}" aria-selected="false">
      <span class="jump-name">${esc(it.label)}</span><span class="jump-note">${esc(it.note ?? '')}</span></div>`).join('')}
  </div>`).join('');
  document.getElementById('jump-status')!.textContent = items.length ? '' : 'Nothing found';
  mark();
}

export function openJump(): void {
  if (root().classList.contains('open')) return;
  root().classList.add('open');
  input().value = '';
  draw();
  modalFocusFor(root())?.open(input());
}

export function closeJump(): void {
  root().classList.remove('open');
  modalFocusFor(root())?.close();
}

function run(i: number): void {
  const it = items[i];
  if (!it) return;
  closeJump();
  it.run();
}

function onKey(e: KeyboardEvent): void {
  if (e.isComposing) return; // Enter there picks a character
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (step && items.length) at = (at + step + items.length) % items.length;
  else if (e.key === 'Enter') run(at);
  else if (e.key === 'Escape') closeJump();
  else if (!step) return;
  e.preventDefault();
  e.stopPropagation(); // Escape closes this, not what is behind it
  if (step) mark();
}

const TYPING = 'input, textarea, select, [contenteditable]';

export function initJump(d: Deps): void {
  deps = d;
  document.getElementById('jump-btn')?.addEventListener('click', openJump);
  root().addEventListener('keydown', onKey);
  root().addEventListener('mousedown', e => { if (e.target === root()) closeJump(); });
  input().addEventListener('input', draw);
  const list = document.getElementById('jump-list')!;
  const over = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
  list.addEventListener('mousemove', e => {
    const i = Number(over(e)?.dataset['i'] ?? at);
    if (i !== at) { at = i; mark(); }
  });
  list.addEventListener('click', e => { const el = over(e); if (el) run(Number(el.dataset['i'])); });
  document.addEventListener('keydown', e => {
    if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if ((e.target as Element | null)?.closest?.(TYPING)) return;
    if (document.querySelector('.modal-backdrop.open') || document.getElementById('login-overlay')?.style.display === 'flex') return;
    e.preventDefault(); // Firefox searches the page
    openJump();
  });
}
