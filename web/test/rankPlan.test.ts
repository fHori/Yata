// Run with `npm test` in web/.
// The overview's Next ranks: what is left for a target rank, in words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Tracker, TrackerStatsResponse } from '../src/types';
import { openPage } from './page.ts';

openPage();
const { nextRank } = await import('../src/views/grid.ts');
const { planHtml } = await import('../src/views/overview.ts');

const DAY = 86400_000;
const plan = (targets: Record<string, string>, stats: Record<string, string>, anyOf: object[] = []) => {
  const t = { id: 'a', name: 'A', def_key: 'madeup', targets, target_group: 'Elite' } as unknown as Tracker;
  const s = { ok: true, rates: {}, fields: Object.fromEntries(Object.entries(stats).map(([k, value]) => [k, { value, source: 'api' }])) } as unknown as TrackerStatsResponse;
  const n = nextRank(t, s, { madeup: [{ name: 'Elite', requirements: { any_of: anyOf } }] } as never)!;
  return [...planHtml(n.left, n.either).matchAll(/<span class="ov-do">(.*?)<\/span>/g)].map(m => m[1].replace(/<\/?b>/g, ''));
};

test('each requirement says what is left, and met ones say nothing', () => {
  assert.deepEqual(plan({ uploaded: '2 TiB', seed_size: '1 TiB', total_uploads: '5' },
    { uploaded: '3 TiB', seed_size: '870 GiB', uploads_approved: '4' }),
  ['Seed 154.00 GiB more', 'Upload 1 more torrent']);
});

test('work comes before waiting', () => {
  const join_date = new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10);
  assert.deepEqual(plan({ days: '30', bonus_points: '12000' }, { join_date, bonus_points: '2,000.5' }).map(x => x.replace(/\d+D/, 'xD')),
    ['Earn 10,000 more bonus points', 'Wait xD']);
});

test('a ratio is what to upload for it', () => {
  assert.deepEqual(plan({ ratio: '2' }, { ratio: '1.5', uploaded: '150 GiB', downloaded: '100 GiB' }), ['Upload 50.00 GiB more for the ratio']);
});

test('alternatives read as a choice, and go once one is met', () => {
  const anyOf = [{ min_uploads: 5 }, { min_adoptions: 10 }];
  const got = plan({ uploaded: '2 TiB' }, { uploaded: '1 TiB', uploads_approved: '2', adoptions: '4' }, anyOf);
  assert.deepEqual(got, ['Upload 1.00 TiB more', 'Upload 3 more torrents, or adopt 6 more torrents']);
  assert.deepEqual(plan({ uploaded: '2 TiB' }, { uploaded: '1 TiB', uploads_approved: '9', adoptions: '4' }, anyOf), ['Upload 1.00 TiB more']);
});

test('a stat the tracker does not report is said so', () => {
  assert.deepEqual(plan({ snatched: '50' }, { uploaded: '1 TiB' }), ['Snatched 50, not reported here']);
});
