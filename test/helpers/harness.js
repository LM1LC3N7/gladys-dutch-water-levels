// -----------------------------------------------------------------------------
// A WaterApp on the SDK's fake Gladys, wired as index.js wires it, with the
// fake service (test/helpers/rws.js), an in-memory /data (memfs) and a
// virtual clock (test/kit/clock.mjs).
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { WaterApp } from '../../src/app.js';
import { FileStore } from '../../src/store.js';
import { wire } from '../../src/wiring.js';
import { testClock } from '../kit/clock.mjs';
import { memFs } from './memfs.js';
import { installService } from './rws.js';

// 2026-12-20 12:00 UTC (13:00 in Amsterdam).
export const NOON = Date.UTC(2026, 11, 20, 12, 0);
export const STATE_PATH = '/data/dutch-water-levels-state.json';

export function memoryLogger() {
  const lines = [];
  const log =
    (level) =>
    (...args) =>
      lines.push(
        `${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}`,
      );
  return { lines, info: log('info'), warn: log('warn'), error: log('error'), debug: log('debug') };
}

/**
 * options: `config` (merged with one location), `fs` or `files` (/data),
 * `created` (the user creates every discovered device after the start),
 * `wall` (a shift of the container clock, ms), `configure(svc)` before the start.
 */
export async function setup({
  config = {},
  files = {},
  fs = memFs(files),
  created = true,
  wallShift = 0,
  start = NOON,
  configure = () => {},
} = {}) {
  const clock = testClock({ start });
  const wall = { shift: wallShift };
  const now = () => clock.now() + wall.shift;
  const logger = memoryLogger();
  const svc = installService(() => clock.now());
  configure(svc);
  const gladys = createFakeGladys({ config: { locations: 'hoekvanholland', ...config } });
  const store = new FileStore({
    fs,
    timers: clock.timers,
    monotonic: clock.monotonic,
    logger,
  });
  const app = new WaterApp({
    gladys,
    store,
    logger,
    now,
    monotonic: clock.monotonic,
    timers: clock.timers,
  });
  wire(gladys, app, logger);
  const h = { app, gladys, clock, svc, fs, logger, store, wall };
  // The start may sleep between calls on the virtual clock: moved on until done.
  let connected = false;
  const connecting = gladys.connect().then(() => (connected = true));
  for (let i = 0; i < 300 && !connected; i += 1) await clock.advance(1_000);
  await connecting;
  await settle(h);
  if (created) {
    for (const device of gladys.fake.discoveredDevices) {
      await gladys.fake.deviceCreated(device);
    }
    await settle(h);
  }
  return h;
}

/**
 * Let a running tick finish: its spacing sleeps and /data writes run on the
 * virtual clock, so the clock moves on by seconds until it is done (bounded).
 */
export async function settle(h) {
  await h.clock.advance(0);
  for (let i = 0; i < 200 && h.app.ticking; i += 1) await h.clock.advance(1_000);
  if (h.app.ticking) throw new Error('the tick did not finish');
}

/** Advance the clock and let the tick finish. */
export async function advance(h, ms) {
  await h.clock.advance(ms);
  await settle(h);
}

/** The last state published for a feature of a location. */
export const lastOf = (h, code, key) =>
  h.gladys.fake.lastState(h.gladys.externalIds('location', code.replaceAll('.', '-')).feature(key));

export async function teardown(h) {
  h.svc.restore();
  await h.app.stop();
  await h.gladys.fake.shutdown().catch(() => {});
}
