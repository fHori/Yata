// Run with `npm test` in web/.
// The tracker table: its columns in each layout, what a screen reader is told,
// and moving a column without dragging it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AppSettings, Tracker, TrackerStatsResponse } from '../src/types';
import { openPage } from './page.ts';

const doc = openPage().document;
const state = await import('../src/state.ts');
const { applyLayout } = await import('../src/utils/layout.ts');
const { renderTable } = await import('../src/views/table.ts');
const { openColCustomizer } = await import('../src/components/cols.ts');

const tr = (id: string, extra = {}) => ({ id, name: id, abbr: '', def_key: 'madeup', url: '', type: 'unit3d', enabled: true, targets: {}, ...extra }) as unknown as Tracker;
const trackers = [tr('Alpha', { targets: { uploaded: '2 TiB' }, target_group: 'Elite' }), tr('Beta')];
const stats = Object.fromEntries(trackers.map(t => [t.id, { ok: true, rates: {}, fields: { uploaded: { value: '1 TiB', source: 'api' }, group: { value: 'User', source: 'api' } } }])) as unknown as Record<string, TrackerStatsResponse>;
state.setTrackers(trackers);
const draw = (sort = '', dir: 'asc' | 'desc' = 'asc') =>
  renderTable(trackers, stats, state.appSettings as AppSettings, new Set(), sort, dir, state.loadColPrefs(), { onSort: () => {}, onToggleRow: () => {} }, {});
const heads = () => [...doc.querySelectorAll('#table-head th[data-col]')].map(e => (e as HTMLElement).dataset['col']);

test('each layout has its own columns, and keeps its own choice of them', () => {
  assert.ok(!state.getVisibleCols(state.loadColPrefs()).some(c => c.key === 'next_rank'));
  applyLayout('overview');
  const prefs = state.loadColPrefs();
  assert.ok(state.getVisibleCols(prefs).some(c => c.key === 'next_rank'));
  prefs.find(p => p.key === 'ratio')!.visible = false;
  state.saveColPrefs(prefs);
  applyLayout('');
  assert.ok(state.getVisibleCols(state.loadColPrefs()).some(c => c.key === 'ratio'));
  applyLayout('overview');
  draw();
  assert.ok(!heads().includes('ratio'));
});

test('the sorted column is the only one marked, and the table says so', () => {
  draw('uploaded', 'desc');
  const marked = [...doc.querySelectorAll('#table-head [aria-sort]')] as HTMLElement[];
  assert.deepEqual(marked.map(e => [e.dataset['col'], e.getAttribute('aria-sort')]), [['uploaded', 'descending']]);
  assert.equal(doc.getElementById('table-caption')!.textContent, 'Trackers, by Uploaded, descending');
  assert.equal(doc.querySelector('th[data-col="next_rank"] button'), null); // it doesn't sort
  assert.deepEqual([...doc.querySelectorAll('[role="rowheader"]')].map(e => (e as HTMLElement).dataset['col']), ['name', 'name']);
});

test('a target rank shows how far along it is', () => {
  draw();
  const cell = doc.querySelector('#trow-Alpha [data-col="next_rank"]')!;
  assert.match(cell.textContent!, /Elite\s*50%/);
  assert.match(doc.querySelector('#trow-Beta [data-col="next_rank"]')!.textContent!, /—/);
});

test('a column moves with its buttons, and focus stays with it', () => {
  const prefs = state.loadColPrefs();
  const second = prefs[1].key;
  openColCustomizer(prefs);
  const btn = (way: string, key: string) => doc.querySelector<HTMLButtonElement>(`[data-focus-key="col-${way}:${key}"]`)!;
  assert.ok(btn('up', prefs[0].key).disabled);
  btn('up', second).click();
  assert.equal(prefs[0].key, second);
  assert.equal(state.loadColPrefs()[0].key, second);
  assert.equal((doc.activeElement as HTMLElement).dataset['focusKey'], `col-down:${second}`); // up is off now
});
