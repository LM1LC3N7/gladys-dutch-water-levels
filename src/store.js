// -----------------------------------------------------------------------------
// /data/dutch-water-levels-state.json: what must survive a restart.
//
//   pause      the pause after a 429/5xx (wall-clock end, streak)
//   lastReadAt the last attempt to read the measurements (a restart loop never
//              reads faster than the interval)
//   forecastAt the last forecast attempt of each location, and whether it worked
//   readings   the last measurements, forecasts the last forecast series
//   list       the catalogue (search by name)
//   known      the features each device ever declared
//
// The rules of an unreliable /data (FileStore):
// - unreadable (EACCES, EIO, EISDIR, a read that hangs) is NOT empty: the
//   file is never written over, and it is read again every 10 s, one read at
//   a time; meanwhile the first read waits a full interval;
// - corrupt (bad JSON, past 1 MB): same, and after 24 h it is moved aside
//   (never deleted) and a fresh state starts;
// - missing (ENOENT): a first start, a fresh state;
// - a read or a save is bounded in time: a caller never waits more than 2 s.
//
// The file is data from a previous run, not trusted (loadState): every code
// is checked, every number bounded, nothing of it is ever used as an object
// key (Maps only), an instant in the future is brought back to now.
// -----------------------------------------------------------------------------

import * as fsPromises from 'node:fs/promises';
import { join } from 'node:path';
import { locationCode } from './config.js';
import {
  MAX_FORECAST_POINTS,
  MAX_LIST_ENTRIES,
  MAX_LOCATIONS,
  PAUSE_MAX,
  STATE_CORRUPT_RESET,
  STATE_FILE,
  STATE_IO_TIMEOUT_MS,
  STATE_MAX_BYTES,
  STATE_RETRY_MS,
} from './constants.js';
import { FEATURE_DEFS, cleanText, levelValue } from './model.js';

class CorruptError extends Error {
  constructor(message) {
    super(message);
    this.code = 'ECORRUPT';
  }
}

/** Resolve within `ms` or reject with ETIMEDOUT (the operation runs on). */
function bounded(promise, ms, timers) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = timers.setTimeout(
        () => reject(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })),
        ms,
      );
    }),
  ]).finally(() => timers.clearTimeout(timer));
}

export class FileStore {
  constructor({
    dir = '/data',
    fs = fsPromises,
    timers = globalThis,
    logger = console,
    monotonic = () => performance.now(),
  } = {}) {
    this.path = join(dir, STATE_FILE);
    this.fs = fs;
    this.timers = timers;
    this.logger = logger;
    this.monotonic = monotonic;
    /** Called with the parsed file once it is read (set by the app). */
    this.onLoaded = () => {};
    /** 'pending' | 'ok' | 'failed' */
    this.state = 'pending';
    this.problem = null;
    this.reading = null;
    this.retryTimer = null;
    this.corruptSince = null;
    this.queue = Promise.resolve();
    this.stopped = false;
  }

  async readFile() {
    const handle = await this.fs.open(this.path, 'r');
    try {
      const buffer = Buffer.alloc(STATE_MAX_BYTES + 1);
      let size = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
        if (bytesRead === 0) break;
        size += bytesRead;
        if (size > STATE_MAX_BYTES) throw new CorruptError('larger than 1 MB');
      }
      try {
        const data = JSON.parse(buffer.subarray(0, size).toString('utf8'));
        if (data === null || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('not an object');
        }
        return data;
      } catch (err) {
        throw new CorruptError(`not JSON (${err.message})`);
      }
    } finally {
      await handle.close().catch(() => {});
    }
  }

  /** Read the file (in the background; a read in flight is never doubled). */
  load() {
    if (this.stopped || this.state === 'ok') return Promise.resolve(this.state);
    if (!this.reading) {
      this.reading = this.readFile()
        .then(
          (data) => this.loaded(data),
          (err) => {
            if (err?.code === 'ENOENT') return this.loaded({});
            return this.failed(err);
          },
        )
        .finally(() => {
          this.reading = null;
        });
    }
    // The caller waits 2 s at most; the read itself may go on.
    return bounded(this.reading, STATE_IO_TIMEOUT_MS, this.timers).then(
      () => this.state,
      (err) => {
        if (this.state === 'pending') this.failed(err);
        return this.state;
      },
    );
  }

  loaded(data) {
    if (this.stopped) return;
    this.state = 'ok';
    this.problem = null;
    this.corruptSince = null;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.onLoaded(data);
  }

  failed(err) {
    if (this.stopped || this.state === 'ok') return;
    const code = err?.code ?? 'EUNKNOWN';
    this.state = 'failed';
    this.problem = String(code).slice(0, 20);
    if (code === 'ECORRUPT') {
      this.corruptSince ??= this.monotonic();
      if (this.monotonic() - this.corruptSince >= STATE_CORRUPT_RESET) {
        this.logger.warn(`State file corrupt for 24 h (${err.message}): starting a fresh one`);
        this.fs
          .rename(this.path, `${this.path}.corrupt`)
          .catch(() => {})
          .then(() => this.loaded({}));
        return;
      }
    }
    const why = code === 'ECORRUPT' ? `, ${String(err.message).slice(0, 60)}` : '';
    this.logger.warn(`State file not read (${this.problem}${why}): next try in 10 s`);
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = this.timers.setTimeout(() => {
      this.retryTimer = null;
      this.load();
    }, STATE_RETRY_MS);
    this.retryTimer?.unref?.();
  }

  /**
   * Write the state (one write at a time, in order). Never before the file
   * was read: an unreadable file is never overwritten.
   * @returns {Promise<boolean>} written within 2 s
   */
  save(data) {
    if (this.state !== 'ok' || this.stopped) return Promise.resolve(false);
    const text = `${JSON.stringify(data)}\n`;
    const write = this.queue.then(async () => {
      await this.fs.writeFile(`${this.path}.tmp`, text);
      await this.fs.rename(`${this.path}.tmp`, this.path);
    });
    this.queue = write.catch(() => {});
    return bounded(write, STATE_IO_TIMEOUT_MS, this.timers).then(
      () => true,
      (err) => {
        this.logger.warn(`State not saved to /data: ${err?.code ?? 'error'}`);
        return false;
      },
    );
  }

  /** No more reads nor writes; the last write gets 2 s at most. */
  async stop() {
    this.stopped = true;
    this.timers.clearTimeout(this.retryTimer);
    this.retryTimer = null;
    await bounded(this.queue, STATE_IO_TIMEOUT_MS, this.timers).catch(() => {});
  }
}

// --- The persisted state ----------------------------------------------------------------

const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const instant = (v, now) => {
  const t = finite(v);
  // Never in the future: a clock that went back must not shorten a wait.
  return t !== null && t > 0 ? Math.min(t, now) : 0;
};
const list = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
const LEVEL_KEYS = new Set([...FEATURE_DEFS.keys()].filter((k) => k.startsWith('level')));

const reading = (r) => {
  const code = locationCode(r?.code);
  if (!code || r.code !== code) {
    return null;
  }
  const levels = [];
  for (const l of list(r.levels, 4)) {
    const value = levelValue(l?.value);
    const time = finite(l?.time);
    if (
      LEVEL_KEYS.has(l?.key) &&
      value !== null &&
      time !== null &&
      !levels.some((x) => x.key === l.key)
    ) {
      levels.push({ key: l.key, value, time });
    }
  }
  return { code, name: cleanText(r.name), levels };
};

const forecast = (f, now) => {
  const fetchedAt = instant(f?.fetchedAt, now);
  if (!fetchedAt) {
    return null;
  }
  const points = [];
  for (const p of list(f.points, MAX_FORECAST_POINTS)) {
    const time = Array.isArray(p) ? finite(p[0]) : null;
    const value = Array.isArray(p) ? levelValue(p[1]) : null;
    if (time !== null && value !== null && (points.length === 0 || time > points.at(-1)[0])) {
      points.push([time, value]);
    }
  }
  return { fetchedAt, points };
};

/** The pairs [code, value] of a persisted list, with a valid code. */
function* entries(value, max) {
  for (const pair of list(value, max)) {
    const code = Array.isArray(pair) ? locationCode(pair[0]) : null;
    if (code && pair[0] === code) {
      yield [code, pair[1]];
    }
  }
}

/** An empty state (wall-clock instants, as in the file). */
export function emptyState() {
  return {
    pause: null,
    lastReadAt: 0,
    lastFailed: false,
    attempted: new Set(),
    readings: new Map(),
    forecasts: new Map(),
    forecastAt: new Map(),
    noForecast: new Map(),
    list: { fetchedAt: 0, failedAt: 0, entries: [] },
    known: new Map(),
  };
}

const MAX_KEPT = 4 * MAX_LOCATIONS;

/** A persisted state -> the state, every untrusted part checked. */
export function loadState(raw, now) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object' || raw.v !== 1) {
    return state;
  }
  const until = finite(raw.pause?.until);
  if (until !== null && until > now) {
    state.pause = {
      until: Math.min(until, now + PAUSE_MAX),
      streak: Math.min(10, Math.max(1, Math.round(finite(raw.pause.streak) ?? 1))),
    };
  }
  state.lastReadAt = instant(raw.lastReadAt, now);
  state.lastFailed = raw.lastFailed === true;
  for (const code of list(raw.attempted, MAX_KEPT)) {
    if (locationCode(code) === code) state.attempted.add(code);
  }
  for (const r of list(raw.readings, MAX_KEPT)) {
    const value = reading(r);
    if (value) state.readings.set(value.code, value);
  }
  for (const [code, f] of entries(raw.forecasts, MAX_KEPT)) {
    const value = forecast(f, now);
    if (value) state.forecasts.set(code, value);
  }
  for (const [code, a] of entries(raw.forecastAt, MAX_KEPT)) {
    const at = instant(a?.at, now);
    if (at) state.forecastAt.set(code, { at, ok: a.ok === true });
  }
  for (const [code, until2] of entries(raw.noForecast, MAX_KEPT)) {
    const at = instant(until2, now);
    if (at) state.noForecast.set(code, at);
  }
  state.list.fetchedAt = instant(raw.list?.fetchedAt, now);
  state.list.failedAt = instant(raw.list?.failedAt, now);
  for (const e of list(raw.list?.entries, MAX_LIST_ENTRIES)) {
    const code = locationCode(e?.code);
    if (code && e.code === code) {
      state.list.entries.push({
        code,
        name: cleanText(e.name) || code,
        forecast: e.forecast === true,
      });
    }
  }
  for (const [code, keys] of entries(raw.known, MAX_KEPT)) {
    state.known.set(code, new Set(list(keys, 20).filter((k) => FEATURE_DEFS.has(k))));
  }
  return state;
}

/** The state -> plain JSON. */
export function saveState(state) {
  return {
    v: 1,
    pause: state.pause,
    lastReadAt: state.lastReadAt,
    lastFailed: state.lastFailed,
    attempted: [...state.attempted],
    readings: [...state.readings.values()],
    forecasts: [...state.forecasts.entries()],
    forecastAt: [...state.forecastAt.entries()],
    noForecast: [...state.noForecast.entries()],
    list: state.list,
    known: [...state.known.entries()].map(([code, keys]) => [code, [...keys]]),
  };
}
