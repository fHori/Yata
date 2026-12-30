// The overview layout's chart and ranked list (utils/overview.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { rankTrackers, shareOf, totalSeries } from '../src/utils/overview';

const s = (tracker_id: string, field: string, points: [number, number][]) => ({ tracker_id, field, points });

test('a tracker added inside the range is not counted as a gain', () => {
  const got = totalSeries('uploaded', [
    s('a', 'uploaded', [[0, 100], [10, 110], [20, 120]]),
    s('b', 'uploaded', [[10, 500], [20, 505]]),
  ], {});
  assert.deepEqual(got, [[0, 600], [10, 610], [20, 625]]);
});

test('buffer and ratio come from the pooled upload and download', () => {
  const series = [
    s('a', 'uploaded', [[0, 100], [10, 200]]), s('a', 'downloaded', [[0, 0], [10, 50]]),
    s('b', 'uploaded', [[0, 100], [10, 100]]), s('b', 'downloaded', [[0, 0], [10, 50]]),
  ];
  assert.deepEqual(totalSeries('buffer', series, {}), [[0, 200], [10, 200]]);
  assert.deepEqual(totalSeries('ratio', series, {}), [[10, 3]]); // nothing downloaded at 0
});

test('seed time is weighted by what each tracker seeds', () => {
  const series = [s('a', 'avg_seed_time', [[0, 10]]), s('b', 'avg_seed_time', [[0, 50]]), s('c', 'avg_seed_time', [[0, 9999]])];
  assert.deepEqual(totalSeries('avg_seed_time', series, { a: 3, b: 1 }), [[0, 20]]);
});

test('no history gives no line', () => {
  for (const m of ['uploaded', 'buffer', 'ratio', 'avg_seed_time', 'uptime']) assert.deepEqual(totalSeries(m, [], {}), []);
});

test('changes rank by size, whichever way they went, and skip what did not move', () => {
  const got = rankTrackers('buffer', [
    s('a', 'buffer', [[0, 5], [1, 7]]), s('b', 'buffer', [[0, 5], [1, 1]]),
    s('c', 'buffer', [[0, 5], [1, 5]]), s('d', 'buffer', [[0, 5]]),
  ], 6);
  assert.deepEqual(got.map(r => [r.id, r.value, r.share]), [['b', -4, 1], ['a', 2, .5]]);
});

test('ratio lists the lowest first', () => {
  const got = rankTrackers('ratio', [s('a', 'ratio', [[0, 1], [1, 4]]), s('b', 'ratio', [[1, 2]])], 1);
  assert.deepEqual(got.map(r => [r.id, r.value]), [['b', 2]]);
});

test('a share is the total less what that tracker added', () => {
  const series = [
    s('a', 'uploaded', [[0, 100], [10, 130]]), s('b', 'uploaded', [[0, 50], [10, 60]]),
    s('c', 'uploaded', [[0, 9]]),
  ];
  const line = totalSeries('uploaded', series, {});
  assert.deepEqual(shareOf('uploaded', series, 'a', line), { points: [[0, 159], [10, 169]], gain: 30, part: .75 });
  assert.equal(shareOf('uploaded', series, 'c', line), null); // added nothing
  assert.equal(shareOf('ratio', series, 'a', line), null);    // ratios don't add up
});

test('a share says no percentage when others went the other way', () => {
  const series = [s('a', 'uploaded', [[0, 0], [10, 30]]), s('b', 'uploaded', [[0, 50], [10, 30]])];
  assert.equal(shareOf('uploaded', series, 'a', totalSeries('uploaded', series, {}))!.part, null);
});
