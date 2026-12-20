// -----------------------------------------------------------------------------
// The integration itself: the locations to read, when each read is due, the
// Gladys devices and states built from the readings, the connection status
// and the two buttons. index.js only wires the SDK handlers to it.
//
// Clocks: every wait, pause and pacing decision runs on the monotonic clock
// (`monotonic`); the wall clock (`now`) only dates what goes to /data and
// back, and the age of the data (corrected by the server's Date header, the
// container clock may be wrong).
//
// Pacing: one read of the measurements per interval (10 minutes at least,
// Rijkswaterstaat measures every 10 minutes), one read of the forecast of
// each location per 6 hours (the forecasts are computed every 6 hours),
// whatever happens: a failure, a 429, the test button, a restart of the
// container (the instants of the last attempts are written to /data BEFORE
// the call) or a reconnection to Gladys never makes it read sooner. Only a
// location added to the configuration is read sooner, a minute after the
// last read at the earliest. The catalogue (search by name) is read once a
// week, only when a name is configured or the search button is used.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { RwsClient, RwsError } from './client.js';
import { normalizeConfig, searchable } from './config.js';
import {
  ACTION_DEADLINE,
  CONFIG_RETRY_MAX,
  CONFIG_RETRY_MIN,
  FORECAST_CALL_GAP,
  FORECAST_HORIZON,
  FORECAST_INTERVAL,
  FORECAST_RETRY,
  HEARTBEAT,
  LIST_RETRY,
  LIST_TTL,
  MAX_LOCATIONS,
  MIN_READ_GAP,
  NO_FORECAST_RETRY,
  SLACK,
  TICK,
} from './constants.js';
import { SOURCE, T, reason } from './i18n.js';
import {
  deviceOf,
  dutchTime,
  forecastValues,
  idsOf,
  isFresh,
  parseCatalogue,
  parseForecast,
  parseLatest,
  searchLocations,
  statesOf,
  valuesOf,
} from './model.js';
import { emptyState, loadState, saveState } from './store.js';

const defaultTimers = { setInterval, clearInterval, setTimeout, clearTimeout };

/** At most this skew (server Date - container clock) is believed. */
const MAX_SKEW = 7 * 24 * 60 * 60_000;

/** Network failures in a row that stop a forecast round (the host is down). */
const MAX_NETWORK_FAILURES = 3;

export class WaterApp {
  constructor({
    gladys,
    store,
    logger = createLogger({ name: 'dutch-water-levels' }),
    now = Date.now,
    monotonic = () => performance.now(),
    timers = defaultTimers,
    sleep,
  }) {
    this.gladys = gladys;
    this.store = store;
    this.logger = logger;
    this.now = now;
    this.monotonic = monotonic;
    this.timers = timers;
    this.sleep = sleep ?? ((ms) => new Promise((resolve) => timers.setTimeout(resolve, ms)));
    this.state = emptyState();
    this.client = new RwsClient({ monotonic, wallNow: now, onChange: () => this.save() });
    /** Monotonic instants of the last attempts (null: never in this process nor in /data). */
    this.lastReadMono = null;
    this.forecastMono = new Map();
    this.noForecastMono = new Map();
    this.listMono = { fetched: null, failed: null };
    this.bootMono = monotonic();
    /** Server Date - container clock, from the last answer. */
    this.skew = 0;
    this.config = normalizeConfig();
    /** True once a configuration from Gladys was applied (before it, nothing is pruned). */
    this.configured = false;
    this.codes = [];
    this.unresolved = [];
    this.dropped = 0;
    /** Codes the service does not know (400), for this configuration. */
    this.unknown = new Set();
    /** Codes the last read answered nothing for. */
    this.missing = new Set();
    this.lastError = undefined;
    this.forecastFailures = new Set();
    /** The last count of values dropped for their quality code, logged on change. */
    this.droppedLogged = new Map();
    this.interval = undefined;
    this.ticking = undefined;
    this.tickGeneration = -1;
    this.lastDiscovered = undefined;
    this.lastStatus = undefined;
    this.generation = 0;
    this.retryTimer = undefined;
    this.retryDelay = 0;
    this.loading = undefined;
    this.stopped = false;
    if (store) {
      store.onLoaded = (data) => this.applyLoaded(data);
    }
  }

  /** The clock of the data: the container clock corrected by the server's Date. */
  sourceNow() {
    return this.now() + this.skew;
  }

  /** A monotonic instant -> the wall-clock instant (for /data and the texts). */
  wallOf(mono) {
    return this.now() - (this.monotonic() - mono);
  }

  /** A wall-clock instant read from /data (never in the future) -> monotonic. */
  monoOf(wall) {
    return this.monotonic() - Math.max(0, this.now() - wall);
  }

  noteServerDate(serverDate) {
    if (Number.isFinite(serverDate)) {
      const skew = serverDate - this.now();
      this.skew = Math.abs(skew) <= MAX_SKEW ? skew : 0;
    }
  }

  intervalMs() {
    return this.config.pollMinutes * 60_000;
  }

  // --- /data ---------------------------------------------------------------------

  /** Read /data once (2 s at most); an unreadable file is read again by the store. */
  ready() {
    this.loading ??= this.store ? this.store.load() : Promise.resolve('ok');
    return this.loading;
  }

  /**
   * The file was read (at start, or later after a failure): its instants
   * become monotonic ones, never shortening what this process already knows.
   */
  applyLoaded(data) {
    const loaded = loadState(data, this.now());
    const s = this.state;
    if (loaded.pause) {
      const left = loaded.pause.until - this.now();
      const current = this.client.pausedUntil();
      if (!current || this.monotonic() + left > current) {
        this.client.restorePause(left, loaded.pause.streak);
      }
    }
    if (loaded.lastReadAt) {
      const mono = this.monoOf(loaded.lastReadAt);
      if (this.lastReadMono === null || mono > this.lastReadMono) {
        this.lastReadMono = mono;
        s.lastFailed = loaded.lastFailed;
      }
    }
    for (const code of loaded.attempted) s.attempted.add(code);
    for (const [code, reading] of loaded.readings) {
      if (!s.readings.has(code)) s.readings.set(code, reading);
    }
    for (const [code, forecast] of loaded.forecasts) {
      if (!s.forecasts.has(code)) s.forecasts.set(code, forecast);
    }
    for (const [code, a] of loaded.forecastAt) {
      if (!this.forecastMono.has(code)) {
        this.forecastMono.set(code, { mono: this.monoOf(a.at), ok: a.ok });
      }
    }
    for (const [code, at] of loaded.noForecast) {
      // Persisted as the instant of the 204: asked again a day after it.
      if (!this.noForecastMono.has(code)) this.noForecastMono.set(code, this.monoOf(at));
    }
    if (loaded.list.entries.length > 0 && s.list.entries.length === 0) {
      s.list.entries = loaded.list.entries;
      this.listMono.fetched = loaded.list.fetchedAt ? this.monoOf(loaded.list.fetchedAt) : null;
    }
    if (loaded.list.failedAt && this.listMono.failed === null) {
      this.listMono.failed = this.monoOf(loaded.list.failedAt);
    }
    for (const [code, keys] of loaded.known) {
      const known = s.known.get(code) ?? new Set();
      for (const k of keys) known.add(k);
      s.known.set(code, known);
    }
  }

  /**
   * Forget what belongs to locations no longer configured, so /data stays
   * small and the 80 entries read back are the current ones. Only once the
   * configuration is known and every name is resolved (a name waiting for
   * the catalogue keeps its location).
   */
  prune() {
    if (!this.configured || this.unresolved.length > 0) return;
    const keep = new Set(this.codes);
    const s = this.state;
    for (const map of [s.readings, s.forecasts, s.known, this.forecastMono, this.noForecastMono]) {
      for (const code of [...map.keys()]) if (!keep.has(code)) map.delete(code);
    }
    for (const code of [...s.attempted]) if (!keep.has(code)) s.attempted.delete(code);
  }

  /** Write the state (bounded by the store); resolves whether it was written. */
  save() {
    if (!this.store) {
      return Promise.resolve(false);
    }
    const s = this.state;
    this.prune();
    const pausedUntil = this.client.pausedUntil();
    s.pause = pausedUntil
      ? { until: this.wallOf(pausedUntil), streak: this.client.pause.streak }
      : null;
    s.lastReadAt = this.lastReadMono === null ? 0 : this.wallOf(this.lastReadMono);
    s.forecastAt = new Map(
      [...this.forecastMono].map(([code, a]) => [code, { at: this.wallOf(a.mono), ok: a.ok }]),
    );
    s.noForecast = new Map([...this.noForecastMono].map(([code, m]) => [code, this.wallOf(m)]));
    s.list.fetchedAt = this.listMono.fetched === null ? 0 : this.wallOf(this.listMono.fetched);
    s.list.failedAt = this.listMono.failed === null ? 0 : this.wallOf(this.listMono.failed);
    return this.store.save(saveState(s)).catch(() => false);
  }

  // --- Lifecycle -------------------------------------------------------------

  /**
   * A (re)connection to Gladys: read the configuration, then start. When
   * Gladys does not give it, an error status, and a new try after 1 minute,
   * then 2, 4... up to 30 minutes (never a dead integration).
   */
  async connect(loadConfig) {
    this.cancelRetry();
    await this.ready();
    let config;
    try {
      config = await loadConfig();
    } catch (err) {
      this.logger.warn(`Configuration not read: ${String(err?.message).slice(0, 200)}`);
      this.retryDelay = this.retryDelay
        ? Math.min(this.retryDelay * 2, CONFIG_RETRY_MAX)
        : CONFIG_RETRY_MIN;
      this.lastStatus = undefined;
      await this.setStatus(false, T.configFailed(this.now() + this.retryDelay));
      if (this.stopped) {
        return;
      }
      this.retryTimer = this.timers.setTimeout(() => {
        this.retryTimer = undefined;
        return this.connect(loadConfig).catch((e) =>
          this.logger.warn(`Retry failed: ${String(e?.message).slice(0, 200)}`),
        );
      }, this.retryDelay);
      return;
    }
    this.retryDelay = 0;
    await this.start(config);
  }

  cancelRetry() {
    if (this.retryTimer !== undefined) {
      this.timers.clearTimeout(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  async start(raw = {}) {
    this.pause();
    this.stopped = false;
    const generation = ++this.generation;
    const previous = this.config;
    this.config = normalizeConfig(raw);
    this.configured = true;
    if (JSON.stringify(previous) !== JSON.stringify(this.config)) {
      this.unknown = new Set();
    }
    // Gladys keeps the status and the Discovery list in memory only, and the
    // SDK remembers the states it published: a (re)connection may follow a
    // restart of the core, so all three are sent again (fresh values only).
    this.lastStatus = undefined;
    this.lastDiscovered = undefined;
    this.gladys.forgetPublishedStates?.();
    this.resolveLocations();
    await this.tick();
    if (generation !== this.generation) {
      return;
    }
    this.interval = this.timers.setInterval(
      () => this.tick().catch((err) => this.logger.warn(`Refresh failed: ${err?.message}`)),
      TICK,
    );
    await this.publishDiscovered();
    await this.refreshStatus();
  }

  /** Stop the timers (a new start or a disconnection); the state is kept. */
  pause() {
    this.generation += 1;
    this.cancelRetry();
    if (this.interval !== undefined) {
      this.timers.clearInterval(this.interval);
      this.interval = undefined;
    }
  }

  /** The end of the process: no timer, no request, the state written (2 s at most). */
  async stop() {
    this.stopped = true;
    this.pause();
    if (this.store?.state === 'ok') {
      await this.save();
    }
    await this.store?.stop();
  }

  // --- The locations ------------------------------------------------------------------

  /** The codes of the configuration, the names found in the catalogue. */
  resolveLocations() {
    const codes = [...this.config.codes];
    const unresolved = [];
    const entries = this.state.list.entries;
    for (const name of this.config.names) {
      let matches = searchLocations(entries, name);
      if (matches.length > 1) {
        // "Nijmegen" matches several: an exact name wins.
        matches = matches.filter((e) => searchable(e.name) === searchable(name));
      }
      if (matches.length === 1) {
        if (!codes.includes(matches[0].code)) codes.push(matches[0].code);
      } else {
        unresolved.push(name);
      }
    }
    this.dropped = Math.max(0, codes.length - MAX_LOCATIONS);
    this.codes = codes.slice(0, MAX_LOCATIONS);
    this.unresolved = unresolved;
  }

  /** The codes to ask the service for: configured, not known to be unknown. */
  readable() {
    return this.codes.filter((code) => !this.unknown.has(code));
  }

  // --- Scheduling ------------------------------------------------------------------------

  /**
   * When the measurements are read next (monotonic). Never read: now. A /data
   * that could not be read: a full interval after the start of the process.
   * A code never tried: a minute after the last read, unless that read failed.
   */
  readDueAt() {
    const s = this.state;
    if (this.lastReadMono === null) {
      return this.store && this.store.state !== 'ok'
        ? this.bootMono + this.intervalMs()
        : -Infinity;
    }
    const unread = this.readable().some((code) => !s.attempted.has(code));
    const gap = unread && !s.lastFailed ? MIN_READ_GAP : this.intervalMs();
    return this.lastReadMono + gap;
  }

  /** The forecast of a code is due at this monotonic instant. */
  forecastDueAt(code) {
    const no = this.noForecastMono.get(code);
    if (no !== undefined) {
      return no + NO_FORECAST_RETRY;
    }
    const last = this.forecastMono.get(code);
    if (!last) {
      if (this.store && this.store.state !== 'ok') {
        return this.bootMono + FORECAST_RETRY;
      }
      return -Infinity;
    }
    return last.mono + (last.ok ? FORECAST_INTERVAL : FORECAST_RETRY);
  }

  listDue(mono, { asked = false } = {}) {
    if (!asked && this.config.names.length === 0) {
      return false;
    }
    const fresh = this.listMono.fetched !== null && mono - this.listMono.fetched < LIST_TTL;
    const retry =
      this.listMono.failed === null || mono + SLACK >= this.listMono.failed + LIST_RETRY;
    return !fresh && retry && !this.client.pausedUntil(mono);
  }

  // --- Reading -----------------------------------------------------------------------

  /** Run `work` after the running tick, never alongside it. */
  enqueue(work) {
    const generation = this.generation;
    const previous = this.ticking ?? Promise.resolve();
    const run = previous
      .catch(() => {})
      .then(() => work(generation))
      .finally(() => {
        if (this.ticking === run) {
          this.ticking = undefined;
        }
      });
    this.ticking = run;
    this.tickGeneration = generation;
    return run;
  }

  /** Read what is due (a tick never overlaps another). */
  tick() {
    if (this.ticking && this.tickGeneration === this.generation) {
      return this.ticking;
    }
    return this.enqueue((generation) => this.readDue(generation));
  }

  async readDue(generation) {
    if (generation !== this.generation || this.stopped) {
      return;
    }
    let changed = false;
    if (this.listDue(this.monotonic())) {
      await this.readList();
      if (generation !== this.generation) return;
      this.resolveLocations();
      changed = true;
    }
    const mono = this.monotonic();
    if (
      this.readable().length > 0 &&
      mono + SLACK >= this.readDueAt() &&
      !this.client.pausedUntil(mono)
    ) {
      await this.readLatest(generation);
      if (generation !== this.generation) return;
      changed = true;
    }
    if (this.config.forecasts && !this.client.pausedUntil()) {
      const due = this.readable().filter(
        (code) => !this.missing.has(code) && this.monotonic() + SLACK >= this.forecastDueAt(code),
      );
      if (due.length > 0) {
        await this.readForecasts(generation, due);
        if (generation !== this.generation) return;
        changed = true;
      }
    }
    // The values age even without a read: what became stale is no longer
    // published, the "in 1 hour" forecast moves on.
    await this.publish({ discovered: changed });
    if (generation === this.generation) {
      await this.refreshStatus();
    }
  }

  /** The catalogue (search by name); never throws. */
  async readList() {
    this.listMono.failed = this.monotonic();
    await this.save();
    try {
      const entries = parseCatalogue(await this.client.catalogue());
      if (entries.length === 0) {
        throw new RwsError('answer', 'empty catalogue');
      }
      this.state.list.entries = entries;
      this.listMono = { fetched: this.monotonic(), failed: null };
    } catch (err) {
      this.logger.warn(`Catalogue not read: ${err?.message}`);
    }
    await this.save();
  }

  /**
   * The latest measurements of every location, in one call. The attempt is
   * written to /data first. Codes the service does not know (400) are noted
   * and the call is made once more without them.
   */
  async readLatest(generation) {
    const s = this.state;
    const mono = this.monotonic();
    this.lastReadMono = mono;
    let codes = this.readable();
    for (const code of codes) s.attempted.add(code);
    s.lastFailed = true;
    await this.save();
    if (generation !== this.generation) return;
    let answer;
    let error;
    // A 400 names the unknown codes (the real service names all of them at
    // once); should it name one at a time, the call is made again until none
    // is left: each try removes at least one code, so at most one per code.
    const tries = codes.length + 1;
    for (let attempt = 0; attempt < tries && codes.length > 0; attempt += 1) {
      try {
        answer = await this.client.latest(codes);
        error = undefined;
        break;
      } catch (err) {
        error = err instanceof RwsError ? err : new RwsError('answer', 'unexpected answer');
        if (error.kind !== 'unknown') break;
        for (const code of error.codes) this.unknown.add(code);
        codes = codes.filter((code) => !this.unknown.has(code));
      }
    }
    if (generation !== this.generation) return;
    if (error?.kind === 'unknown') {
      // Every code was unknown: nothing left to read, not a failure of the service.
      error = undefined;
    }
    this.lastError = error;
    s.lastFailed = Boolean(error);
    if (error) {
      this.logger.warn(`Read failed: ${error.message}`);
    } else if (answer) {
      this.noteServerDate(answer.serverDate);
      const tally = { quality: 0 };
      const readings = answer.body
        ? parseLatest(answer.body, codes, this.sourceNow(), tally)
        : new Map();
      this.noteDropped('levels', tally.quality);
      this.missing = new Set();
      for (const code of codes) {
        const reading = readings.get(code);
        if (reading && reading.levels.length > 0) {
          this.accept(reading);
        } else {
          this.missing.add(code);
        }
      }
    }
    await this.save();
  }

  /** Log the values dropped for their quality code, when their number changes. */
  noteDropped(what, count) {
    if (count === (this.droppedLogged.get(what) ?? 0)) return;
    this.droppedLogged.set(what, count);
    if (count > 0) {
      this.logger.info(`${count} value(s) of the ${what} left out for their quality code`);
    }
  }

  /** A new reading: per plane, a measurement older than the one kept is ignored. */
  accept(reading) {
    const kept = this.state.readings.get(reading.code);
    const levels = [...reading.levels];
    for (const old of kept?.levels ?? []) {
      const index = levels.findIndex((l) => l.key === old.key);
      if (index < 0) {
        levels.push(old);
      } else if (old.time > levels[index].time) {
        levels[index] = old;
      }
    }
    this.state.readings.set(reading.code, {
      code: reading.code,
      name: reading.name || kept?.name || '',
      levels,
    });
  }

  /**
   * The forecasts due, one call per location, a second apart. A location
   * that fails (a 5xx included: it waits the hour of a failure alone) is
   * noted and the round goes on; a 429 (the pause of the host), or three
   * network or 5xx failures in a row (the host is down), stop it. Each
   * attempt is written to /data before its call.
   */
  async readForecasts(generation, codes) {
    let networkFailures = 0;
    for (const [i, code] of codes.entries()) {
      if (generation !== this.generation || this.client.pausedUntil()) break;
      if (i > 0) {
        await this.sleep(FORECAST_CALL_GAP);
        if (generation !== this.generation) break;
      }
      this.forecastMono.set(code, { mono: this.monotonic(), ok: false });
      this.noForecastMono.delete(code);
      await this.save();
      if (generation !== this.generation) break;
      const from = this.sourceNow() - 10 * 60_000;
      try {
        const answer = await this.client.forecast(
          code,
          from,
          from + FORECAST_HORIZON + 10 * 60_000,
        );
        if (generation !== this.generation) break;
        this.noteServerDate(answer.serverDate);
        const tally = { quality: 0 };
        const points = answer.body ? parseForecast(answer.body, tally) : [];
        this.noteDropped(`forecast of ${code}`, tally.quality);
        this.forecastMono.set(code, { mono: this.monotonic(), ok: true });
        this.forecastFailures.delete(code);
        networkFailures = 0;
        if (points.length === 0) {
          // No forecast for this location (204, or nothing usable): asked again in a day.
          this.state.forecasts.delete(code);
          this.noForecastMono.set(code, this.monotonic());
        } else {
          this.state.forecasts.set(code, { fetchedAt: this.sourceNow(), points });
        }
      } catch (err) {
        const failure = err instanceof RwsError ? err : new RwsError('answer', 'unexpected answer');
        this.forecastFailures.add(code);
        this.logger.warn(`Forecast of ${code} not read: ${failure.message}`);
        if (failure.kind === 'limited' || (failure.kind === 'server' && !failure.local)) break;
        networkFailures =
          failure.kind === 'network' || failure.kind === 'server' ? networkFailures + 1 : 0;
        if (networkFailures >= MAX_NETWORK_FAILURES) {
          // The host looks down: the locations left wait the hour of a
          // failure too, rather than a call each at the next ticks.
          for (const rest of codes.slice(i + 1)) {
            this.forecastMono.set(rest, { mono: this.monotonic(), ok: false });
            this.forecastFailures.add(rest);
          }
          break;
        }
      }
    }
    await this.save();
  }

  // --- Gladys devices and states --------------------------------------------------

  /** The feature keys of the device the user created for a location. */
  createdKeys(code) {
    const ids = idsOf(this.gladys, code);
    const prefix = `${ids.device}:`;
    const keys = new Set();
    for (const device of this.gladys.devices ?? []) {
      if (device.external_id !== ids.device) continue;
      for (const feature of device.features ?? []) {
        const externalId = String(feature.external_id ?? '');
        if (externalId.startsWith(prefix)) keys.add(externalId.slice(prefix.length));
      }
    }
    return keys;
  }

  /** The values of a location now: fresh only, unknown otherwise. */
  valuesOf(code) {
    return valuesOf(
      this.state.readings.get(code),
      this.config.forecasts ? this.state.forecasts.get(code) : undefined,
      this.sourceNow(),
    );
  }

  /** The devices of the configured locations already read. */
  devices() {
    const devices = [];
    for (const code of this.codes) {
      const reading = this.state.readings.get(code);
      if (!reading) continue;
      const known = this.state.known.get(code) ?? new Set();
      for (const key of this.valuesOf(code).keys()) known.add(key);
      this.state.known.set(code, known);
      const keys = new Set([...known, ...this.createdKeys(code)]);
      const device = deviceOf(this.gladys, code, reading.name, keys);
      if (device.features.length > 0) devices.push(device);
    }
    return devices;
  }

  async publish({ discovered = true } = {}) {
    if (discovered) await this.publishDiscovered();
    await this.publishStates();
  }

  /** The Discovery tab, published again only when it changed (or on demand). */
  async publishDiscovered({ force = false } = {}) {
    const devices = this.devices();
    const key = JSON.stringify(devices);
    if (!force && key === this.lastDiscovered) return;
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.lastDiscovered = key;
    } catch (err) {
      this.logger.warn(`publishDiscoveredDevices failed: ${err?.message}`);
    }
  }

  /** The current values of the created features, only what changed (plus a heartbeat). */
  async publishStates() {
    const created = new Set();
    for (const device of this.gladys.devices ?? []) {
      for (const feature of device.features ?? []) created.add(feature.external_id);
    }
    if (created.size === 0) return;
    const states = this.codes
      .flatMap((code) => statesOf(this.gladys, code, this.valuesOf(code)))
      .filter((state) => created.has(state.device_feature_external_id));
    if (states.length === 0) return;
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: HEARTBEAT });
    } catch (err) {
      this.logger.warn(`Publishing the states failed: ${err?.message}`);
    }
  }

  // --- Status ------------------------------------------------------------------------

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) => this.logger.warn(`setConnectionStatus failed: ${err?.message}`));
  }

  freshCount() {
    const now = this.sourceNow();
    return this.codes.filter((code) =>
      (this.state.readings.get(code)?.levels ?? []).some((l) => isFresh(l, now)),
    ).length;
  }

  notes() {
    const notes = [];
    if (this.store && this.store.state === 'failed') {
      notes.push(T.dataUnreadable(this.store.problem));
    }
    if (this.unresolved.length > 0) {
      notes.push(
        this.state.list.entries.length > 0 ? T.unresolved(this.unresolved) : T.listUnavailable,
      );
    }
    if (this.dropped > 0) notes.push(T.tooMany(MAX_LOCATIONS));
    const unknown = this.codes.filter((code) => this.unknown.has(code));
    if (unknown.length > 0) notes.push(T.unknown(unknown));
    const missing = this.codes.filter((code) => this.missing.has(code)).length;
    if (missing > 0) notes.push(T.missing(missing));
    const failed = this.codes.filter((code) => this.forecastFailures.has(code)).length;
    if (this.config.forecasts && failed > 0) notes.push(T.forecastsFailed(failed));
    return notes;
  }

  /**
   * No location has a current level: why. The most recent measurement kept
   * (its location and date), else that the service returned none, else that
   * nothing was read yet.
   */
  whyNoneCurrent() {
    let latest = null;
    for (const code of this.codes) {
      const reading = this.state.readings.get(code);
      for (const l of reading?.levels ?? []) {
        if (latest === null || l.time > latest.time) {
          latest = { name: reading.name || code, time: l.time };
        }
      }
    }
    if (latest) return T.latestOnly(latest.name, latest.time);
    return this.lastReadMono === null || this.lastError ? T.notReadYet : T.noneReturned;
  }

  join(texts) {
    return {
      en: texts.map((t) => t.en).join(' '),
      fr: texts.map((t) => t.fr).join(' '),
    };
  }

  async refreshStatus() {
    if (this.codes.length === 0) {
      return this.setStatus(
        false,
        this.join([...(this.unresolved.length ? this.notes() : [T.noLocation])]),
      );
    }
    const fresh = this.freshCount();
    const texts = [];
    const pausedUntil = this.client.pausedUntil();
    if (pausedUntil) {
      texts.push(T.paused(this.wallOf(pausedUntil)));
    } else if (this.lastError) {
      texts.push(T.failed(reason(this.lastError.kind)));
    }
    texts.push(
      T.ok({ locations: this.codes.length, interval: this.config.pollMinutes, fresh }),
      ...this.notes(),
      SOURCE,
    );
    if (fresh === 0) texts.splice(texts.length - 1, 0, this.whyNoneCurrent());
    // Connected only while at least one location has a current level: a
    // frozen feed, a 204 or empty values for hours are never "connected".
    return this.setStatus(fresh > 0, this.join(texts));
  }

  // --- The configuration screen buttons -------------------------------------------------

  line(code, lang) {
    const colon = lang === 'fr' ? ' :' : ':';
    if (this.unknown.has(code)) return `- ${code}${colon} ${reason('unknown')[lang]}`;
    const reading = this.state.readings.get(code);
    const now = this.sourceNow();
    const parts = [];
    for (const l of reading?.levels ?? []) {
      const plane = {
        level: 'NAP',
        'level-msl': 'MSL',
        'level-local': 'local',
        'level-taw': 'TAW',
      }[l.key];
      const value = String(l.value).replace('.', lang === 'fr' ? ',' : '.');
      const when =
        lang === 'fr' ? `mesure du ${dutchTime(l.time)}` : `measured ${dutchTime(l.time)}`;
      const stale = isFresh(l, now)
        ? ''
        : lang === 'fr'
          ? ', trop ancienne, non publiée'
          : ', too old, not published';
      parts.push(`${value} cm ${plane} (${when}${stale})`);
    }
    if (parts.length === 0) {
      parts.push(
        this.missing.has(code)
          ? reason('missing')[lang]
          : lang === 'fr'
            ? 'pas encore lu'
            : 'not read yet',
      );
    }
    if (this.config.forecasts) {
      const f = forecastValues(this.state.forecasts.get(code), now);
      if (f.max !== null) {
        parts.push(
          lang === 'fr'
            ? `prévision la plus haute ${f.max} cm NAP le ${dutchTime(f.maxAt)}`
            : `highest forecast ${f.max} cm NAP at ${dutchTime(f.maxAt)}`,
        );
      } else if (this.noForecastMono.has(code)) {
        parts.push(lang === 'fr' ? 'pas de prévision ici' : 'no forecast here');
      }
    }
    const name = reading?.name ? ` ${reading.name}` : '';
    return `- ${code}${name}${colon} ${parts.join('; ')}`;
  }

  /** Run `work`, but stop waiting at `deadline` (monotonic). */
  async before(deadline, work) {
    const left = deadline - this.monotonic();
    if (left <= 0) return;
    let timer;
    const timeout = new Promise((resolve) => {
      timer = this.timers.setTimeout(resolve, left);
    });
    try {
      await Promise.race([work(), timeout]);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /** "Test": reads what is due (never sooner than the interval), shows every location. */
  async testConnection() {
    await this.before(this.monotonic() + ACTION_DEADLINE, () => this.tick());
    if (this.codes.length === 0) {
      return this.join(this.unresolved.length > 0 ? this.notes() : [T.noLocation]);
    }
    const out = { en: [], fr: [] };
    const pausedUntil = this.client.pausedUntil();
    const head = pausedUntil
      ? T.paused(this.wallOf(pausedUntil))
      : this.lastError
        ? T.failed(reason(this.lastError.kind))
        : null;
    const next = this.wallOf(Math.max(this.monotonic(), this.readDueAt(), pausedUntil));
    for (const lang of ['en', 'fr']) {
      if (head) out[lang].push(head[lang]);
      out[lang].push(
        lang === 'fr'
          ? `Lieux (lus toutes les ${this.config.pollMinutes} min, prochaine lecture vers ${dutchTime(next)}) :`
          : `Locations (read every ${this.config.pollMinutes} min, next read about ${dutchTime(next)}):`,
      );
      for (const code of this.codes) out[lang].push(this.line(code, lang));
      for (const note of this.notes()) out[lang].push(note[lang]);
      out[lang].push(SOURCE[lang]);
    }
    return { en: out.en.join('\n'), fr: out.fr.join('\n') };
  }

  /** "Search locations": the catalogue entries whose code or name match. */
  async search(fields = {}) {
    const query = String(fields?.query ?? '')
      .trim()
      .slice(0, 80);
    if (!searchable(query)) {
      return {
        en: 'Type a few letters of a place, a river or a code.',
        fr: "Tapez quelques lettres d'un lieu, d'une rivière ou d'un code.",
      };
    }
    // A click may read the catalogue when it is missing or a week old, never
    // sooner than the usual retry after a failure, and never alongside a tick.
    if (this.listDue(this.monotonic(), { asked: true })) {
      await this.before(this.monotonic() + ACTION_DEADLINE, () =>
        this.enqueue(async (generation) => {
          if (!this.listDue(this.monotonic(), { asked: true })) return;
          await this.readList();
          if (generation === this.generation) this.resolveLocations();
        }),
      );
    }
    const entries = this.state.list.entries;
    if (entries.length === 0) {
      const pausedUntil = this.client.pausedUntil();
      return pausedUntil
        ? T.paused(this.wallOf(pausedUntil))
        : {
            en: 'The list of locations could not be read: try again later.',
            fr: "La liste des lieux n'a pas pu être lue : réessayez plus tard.",
          };
    }
    const matches = searchLocations(entries, query);
    if (matches.length === 0) {
      return {
        en: `No location matches "${query}".`,
        fr: `Aucun lieu ne correspond à « ${query} ».`,
      };
    }
    const shown = matches.slice(0, 15);
    const more = matches.length - shown.length;
    const lines = (lang) => [
      ...shown.map(
        (e) =>
          `- ${e.code}: ${e.name}${e.forecast ? (lang === 'fr' ? ' (avec prévision)' : ' (with forecast)') : ''}`,
      ),
      ...(more > 0 ? [lang === 'fr' ? `… et ${more} de plus.` : `… and ${more} more.`] : []),
    ];
    return {
      en: ['Copy the code into "Locations":', ...lines('en')].join('\n'),
      fr: ['Copiez le code dans « Lieux » :', ...lines('fr')].join('\n'),
    };
  }
}
