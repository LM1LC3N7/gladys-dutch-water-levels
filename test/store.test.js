// -----------------------------------------------------------------------------
// /data: an unreadable file is not an empty one (never written over, read
// again every 10 s), a read or a write never holds a caller more than 2 s,
// and the content of the file is never trusted.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATE_CORRUPT_RESET, STATE_MAX_BYTES, STATE_RETRY_MS } from '../src/constants.js';
import { FileStore, loadState, saveState } from '../src/store.js';
import { testClock } from './kit/clock.mjs';
import { gate, memFs } from './helpers/memfs.js';
import { STATE_PATH, advance, memoryLogger, setup, teardown } from './helpers/harness.js';
import { LATEST_PATH } from './helpers/rws.js';

const NOW = Date.UTC(2026, 11, 20, 12, 0);

function makeStore(fs, clock = testClock()) {
  const loaded = [];
  const logger = memoryLogger();
  const store = new FileStore({
    fs,
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger,
  });
  store.onLoaded = (data) => loaded.push(data);
  return { store, loaded, clock, logger };
}

test('a missing file is a first start; a valid one is read', async () => {
  const fresh = makeStore(memFs());
  assert.equal(await fresh.store.load(), 'ok');
  assert.deepEqual(fresh.loaded, [{}]);
  const read = makeStore(memFs({ [STATE_PATH]: '{"v":1}' }));
  await read.store.load();
  assert.deepEqual(read.loaded, [{ v: 1 }]);
});

for (const [name, setupFs] of [
  ['EACCES', (fs) => (fs.fail.open = 'EACCES')],
  ['EIO', (fs) => (fs.fail.read = 'EIO')],
  ['EISDIR', (fs) => (fs.fail.read = 'EISDIR')],
  ['truncated JSON', (fs) => fs.files.set(STATE_PATH, '{"v":1,"readings":[')],
  ['larger than 1 MB', (fs) => fs.files.set(STATE_PATH, `{"x":"${'a'.repeat(STATE_MAX_BYTES)}"}`)],
]) {
  test(`unreadable /data (${name}) is not empty: never written over, read again in 10 s`, async () => {
    const fs = memFs({ [STATE_PATH]: '{"v":1}' });
    setupFs(fs);
    const before = fs.files.get(STATE_PATH);
    const { store, loaded, clock } = makeStore(fs);
    assert.equal(await store.load(), 'failed');
    assert.deepEqual(loaded, []);
    assert.equal(await store.save({ v: 1 }), false);
    assert.equal(fs.files.get(STATE_PATH), before);
    assert.equal(fs.calls.writeFile, 0);
    const opens = fs.calls.open;
    await clock.advance(STATE_RETRY_MS - 1);
    assert.equal(fs.calls.open, opens);
    fs.fail = {};
    fs.files.set(STATE_PATH, '{"v":1}');
    await clock.advance(1);
    assert.equal(store.state, 'ok');
    assert.equal(loaded.length, 1);
  });
}

test('a file past 1 MB is refused as such, before it is parsed', async () => {
  const fs = memFs({ [STATE_PATH]: `{"x":"${'a'.repeat(STATE_MAX_BYTES)}"}` });
  const { store, logger } = makeStore(fs);
  assert.equal(await store.load(), 'failed');
  assert.ok(
    logger.lines.some((l) => l.includes('larger than 1 MB')),
    logger.lines.join('\n'),
  );
});

test('a read that hangs: failed after 2 s, and never a second read in flight', async () => {
  const fs = memFs();
  fs.hang.open = true;
  const { store, clock } = makeStore(fs);
  const state = store.load();
  await clock.advance(2_000);
  assert.equal(await state, 'failed');
  await clock.advance(5 * STATE_RETRY_MS);
  assert.equal(fs.calls.open, 1);
});

test('a corrupt file for 24 h is moved aside, never deleted, and a fresh state starts', async () => {
  const fs = memFs({ [STATE_PATH]: 'not json' });
  const { store, loaded, clock } = makeStore(fs);
  await store.load();
  await clock.advance(STATE_CORRUPT_RESET - STATE_RETRY_MS);
  assert.equal(store.state, 'failed');
  await clock.advance(2 * STATE_RETRY_MS);
  assert.equal(store.state, 'ok');
  assert.deepEqual(loaded, [{}]);
  assert.equal(fs.files.get(`${STATE_PATH}.corrupt`), 'not json');
});

test('a save that fails or hangs answers false within 2 s; stop() does not wait for it', async () => {
  const fs = memFs();
  const { store, clock } = makeStore(fs);
  await store.load();
  assert.equal(await store.save({ a: 1 }), true);
  assert.deepEqual(fs.state(STATE_PATH), { a: 1 });
  fs.fail.rename = 'ENOSPC';
  assert.equal(await store.save({ a: 2 }), false);
  fs.fail = {};
  fs.hang.writeFile = true;
  const pending = store.save({ a: 3 });
  await clock.advance(2_000);
  assert.equal(await pending, false);
  const stopping = store.stop();
  await clock.advance(2_000);
  await stopping;
  assert.equal(await store.save({ a: 4 }), false, 'nothing written after stop');
});

test('a real file without read permission (skipped as root)', async (t) => {
  if (process.getuid?.() === 0) {
    t.skip('root reads everything');
    return;
  }
  const dir = await mkdtemp(join(tmpdir(), 'dutch-water-levels-store-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'data'));
  const file = join(dir, 'data', 'dutch-water-levels-state.json');
  await writeFile(file, '{}');
  await chmod(file, 0o000);
  const store = new FileStore({ dir: join(dir, 'data'), logger: memoryLogger() });
  t.after(() => store.stop());
  assert.equal(await store.load(), 'failed');
  assert.equal(store.problem, 'EACCES');
});

test('the content of the file is checked: codes, numbers, instants in the future', () => {
  const raw = {
    v: 1,
    pause: { until: NOW + 30 * 3_600_000, streak: 99 },
    lastReadAt: NOW + 3_600_000,
    attempted: ['a', '__proto__', 'B', 7],
    readings: [
      {
        code: 'a',
        name: 'A\u0007',
        levels: [
          { key: 'level', value: 12, time: NOW },
          { key: 'evil', value: 1, time: NOW },
          { key: 'level-msl', value: 999999999, time: NOW },
        ],
      },
      { code: '../x', levels: [] },
    ],
    forecasts: [
      [
        'a',
        {
          fetchedAt: NOW,
          points: [
            [NOW, 1],
            [NOW - 1, 2],
            [NOW + 1, 'x'],
            [NOW + 2, 3],
          ],
        },
      ],
    ],
    forecastAt: [
      ['a', { at: NOW + 99, ok: true }],
      ['__proto__', { at: NOW }],
    ],
    noForecast: [['b', NOW - 10]],
    list: { fetchedAt: NOW, failedAt: 0, entries: [{ code: 'a', name: 'A' }, { code: 'A.B' }] },
    known: [['a', ['level', 'nope']]],
  };
  const state = loadState(raw, NOW);
  assert.ok(state.pause.until <= NOW + 6 * 3_600_000, 'a pause read back is never longer than 6 h');
  assert.equal(state.pause.streak, 10);
  assert.equal(state.lastReadAt, NOW, 'an instant in the future is brought back to now');
  assert.deepEqual([...state.attempted], ['a']);
  assert.deepEqual([...state.readings.keys()], ['a']);
  assert.deepEqual(state.readings.get('a'), {
    code: 'a',
    name: 'A',
    levels: [{ key: 'level', value: 12, time: NOW }],
  });
  assert.deepEqual(state.forecasts.get('a').points, [
    [NOW, 1],
    [NOW + 2, 3],
  ]);
  assert.deepEqual([...state.forecastAt], [['a', { at: NOW, ok: true }]]);
  assert.deepEqual(state.list.entries, [{ code: 'a', name: 'A', forecast: false }]);
  assert.deepEqual([...state.known.get('a')], ['level']);
  assert.equal(Object.getPrototypeOf({}).polluted, undefined);
  // Round trip.
  assert.deepEqual(loadState(JSON.parse(JSON.stringify(saveState(state))), NOW), state);
  for (const bad of [null, 'x', [], { v: 2 }]) {
    assert.equal(loadState(bad, NOW).readings.size, 0);
  }
});

test('the app on an unreadable /data: no overwrite, the first read waits a full interval, the status says so', async (t) => {
  const fs = memFs({ [STATE_PATH]: '{"v":1}' });
  fs.fail.open = 'EIO';
  const h = await setup({ fs, created: false });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(LATEST_PATH), 0);
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /state file in \/data cannot be read \(EIO\)/,
  );
  for (let i = 0; i < 9; i += 1) await advance(h, 60_000);
  assert.equal(h.svc.count(LATEST_PATH), 0);
  await advance(h, 60_000);
  assert.equal(h.svc.count(LATEST_PATH), 1);
  assert.equal(fs.files.get(STATE_PATH), '{"v":1}', 'never written over');
  assert.equal(fs.calls.writeFile, 0);
});

test('the app: /data readable again later brings back the instants it holds', async (t) => {
  const lastReadAt = NOW + 60_000;
  const fs = memFs({
    [STATE_PATH]: JSON.stringify({ v: 1, lastReadAt, attempted: ['hoekvanholland'] }),
  });
  const g = gate();
  fs.gate.open = g.promise;
  const h = await setup({ fs, created: false, start: NOW + 2 * 60_000 });
  t.after(() => teardown(h));
  assert.equal(h.store.state, 'failed');
  g.open();
  await advance(h, 10_000);
  assert.equal(h.store.state, 'ok');
  // Read 1 min before the start: the next read 10 min after it, not a full interval after the start.
  for (let i = 0; i < 8; i += 1) await advance(h, 60_000);
  assert.equal(h.svc.count(LATEST_PATH), 0);
  await advance(h, 60_000);
  assert.equal(h.svc.count(LATEST_PATH), 1);
});
