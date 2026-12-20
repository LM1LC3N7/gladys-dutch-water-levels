// -----------------------------------------------------------------------------
// Real clock (sped up 600 times): the measurements are read once per
// interval, never faster, never a tick late, whatever the ticks; measured on
// the real monotonic clock with wide margins. The app is stopped in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WaterApp } from '../src/app.js';
import { FileStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { memFs } from './helpers/memfs.js';
import { memoryLogger } from './helpers/harness.js';
import { installService } from './helpers/rws.js';

test('an interval of 10 minutes: reads 10 minutes apart (0.9 to 1.15 of it)', async (t) => {
  const clock = realClock({ speed: 600 });
  const svc = installService(clock.now);
  const gladys = createFakeGladys({ config: {} });
  const logger = memoryLogger();
  const store = new FileStore({
    fs: memFs(),
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger,
  });
  const app = new WaterApp({
    gladys,
    store,
    logger,
    now: clock.now,
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  t.after(async () => {
    await app.stop();
    clock.close();
    svc.restore();
  });
  const spy = spyOn(app, 'readLatest', clock);
  await app.ready();
  await app.start({ locations: 'hoekvanholland', forecasts: false });
  const gaps = await measurePeriod(spy, { count: 4, period: 600_000, max: 690_000 });
  assert.equal(gaps.length, 3);
});
