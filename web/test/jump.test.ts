// Run with `npm test` in web/.
// Jump to… (components/jump.ts): what is found, and the keys that drive it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Tracker } from '../src/types';
import { openPage } from './page.ts';

const doc = openPage().document;
const state = await import('../src/state.ts');
const { initJump, jumpItems, matchRank } = await import('../src/components/jump.ts');

const tr = (id: string, name: string, extra = {}) => ({ id, name, abbr: '', def_key: '', url: `https://${id}.example`, type: 'unit3d', enabled: true, targets: {}, ...extra }) as unknown as Tracker;
state.setTrackers([tr('blue', 'Blue Orchard'), tr('orchard', 'Orchard'), tr('kestrel', 'Kestrel', { abbr: 'KST' }), tr('off', 'Quarry', { enabled: false })]);
const refreshed: string[] = [];
initJump({ refresh: id => refreshed.push(id), opened: () => {} });

const labels = (q: string, group = 'Trackers') => jumpItems(q).filter(i => i.group === group).map(i => i.label);
const key = (k: string, on: Element = doc.body) => on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
const input = doc.getElementById('jump-input') as HTMLInputElement;
const isOpen = () => doc.getElementById('jump-modal')!.classList.contains('open');
const type = (v: string) => { input.value = v; input.dispatchEvent(new Event('input')); };
const active = () => doc.querySelector('#jump-list [aria-selected="true"] .jump-name')?.textContent;

test('a name that starts with the text comes before one that holds it', () => {
  assert.deepEqual(['Orchard', 'Blue Orchard', 'Blackorchard', 'Kestrel'].map(n => matchRank(n, 'orc')), [0, 1, 2, -1]);
  assert.deepEqual(labels('orc'), ['Orchard', 'Blue Orchard']);
  assert.deepEqual(labels('kst'), ['Kestrel']);
  assert.deepEqual(labels('', 'Trackers').length, 4);
});

test('a tracker can be acted on once it is the only one left', () => {
  assert.deepEqual(labels('orc', 'Orchard'), []);
  assert.deepEqual(labels('kes', 'Kestrel'), ['Refresh', 'Show in History', 'Open its site', 'Edit']);
  assert.ok(!labels('quarry', 'Quarry').includes('Refresh')); // it is disabled
});

test('/ opens it, but not while typing', () => {
  key('/', doc.getElementById('login-username')!);
  assert.equal(isOpen(), false);
  key('/');
  assert.equal(isOpen(), true);
  key('Escape', input);
  assert.equal(isOpen(), false);
});

test('the arrows move, wrap around and Enter runs', () => {
  key('/');
  type('kes');
  assert.equal(active(), 'Kestrel');
  key('ArrowDown', input);
  assert.equal(active(), 'Refresh');
  assert.equal(input.getAttribute('aria-activedescendant'), doc.querySelector('#jump-list [aria-selected="true"]')!.id);
  key('ArrowUp', input); key('ArrowUp', input);
  assert.equal(active(), 'Edit');
  key('ArrowDown', input); key('ArrowDown', input); key('Enter', input);
  assert.deepEqual(refreshed, ['kestrel']);
  assert.equal(isOpen(), false);
});

test('nothing found says so', () => {
  key('/');
  type('zzz');
  assert.equal(doc.getElementById('jump-status')!.textContent, 'Nothing found');
  key('Enter', input);
  assert.equal(isOpen(), true);
  key('Escape', input);
});
