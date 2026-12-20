// -----------------------------------------------------------------------------
// The three calls to the WaterWebservices 2.0, and their pause.
//
//   OphalenCatalogus            the locations and what they measure (search, names)
//   OphalenLaatsteWaarnemingen  the latest measurement of every location asked for
//   OphalenWaarnemingen         the forecast series of one location
//
// A 429 or a 5xx pauses every call (one host), for the Retry-After asked
// (read against the server's Date) or 10 minutes doubling, 1 minute to 6
// hours. A 5xx on the forecast of one location pauses only that location
// (the app retries it after an hour): the others and the levels go on. The
// pause runs on the monotonic clock; the app persists it in /data as a
// wall-clock instant so a restart never shortens it.
// -----------------------------------------------------------------------------

import {
  CATALOGUE_PATH,
  LATEST_PATH,
  MAX_CATALOGUE_BODY,
  MAX_LATEST_BODY,
  MAX_SERIES_BODY,
  PAUSE_BASE,
  PAUSE_MAX,
  PAUSE_MIN,
  SERIES_PATH,
  SLACK,
} from './constants.js';
import { NetworkError, postJson } from './http.js';

/**
 * A failed call. `kind`:
 *   limited   429, or a pause still running (no call made)
 *   server    5xx
 *   unknown   400 naming location codes the service does not know (`codes`)
 *   http      another status
 *   answer    a 2xx that is not the expected JSON
 *   network   DNS, timeout, a body too large...
 */
export class RwsError extends Error {
  constructor(kind, detail = kind, extra = {}) {
    super(`Rijkswaterstaat: ${detail}`);
    this.name = 'RwsError';
    this.kind = kind;
    Object.assign(this, extra);
  }
}

/** A JSON period bound: "2026-12-20T00:30:00.000+00:00" (the service wants an offset). */
export const periodBound = (ms) => new Date(ms).toISOString().replace('Z', '+00:00');

const WATER_LEVEL = { Compartiment: { Code: 'OW' }, Grootheid: { Code: 'WATHTE' } };

/** The body of OphalenLaatsteWaarnemingen: the measured water level of these codes. */
export const latestRequest = (codes) => ({
  LocatieLijst: codes.map((Code) => ({ Code })),
  AquoPlusWaarnemingMetadataLijst: [{ AquoMetadata: { ...WATER_LEVEL, ProcesType: 'meting' } }],
});

/** The body of OphalenWaarnemingen: the forecast water level of a code over a period. */
export const forecastRequest = (code, from, to) => ({
  Locatie: { Code: code },
  AquoPlusWaarnemingMetadata: { AquoMetadata: { ...WATER_LEVEL, ProcesType: 'verwachting' } },
  Periode: { Begindatumtijd: periodBound(from), Einddatumtijd: periodBound(to) },
});

/** The catalogue, reduced to what the search needs. */
export const CATALOGUE_REQUEST = {
  CatalogusFilter: { Compartimenten: true, Grootheden: true, ProcesTypes: true },
};

/**
 * A 400 that names the unknown codes (`{"locations[1]": "Locatie 'x' niet
 * gevonden..."}`, checked on 2026-12-20): their indexes, or null when the
 * answer says something else.
 */
export function unknownIndexes(body, count) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return null;
  }
  const indexes = [];
  for (const key of Object.keys(body).slice(0, 100)) {
    const match = /^locations\[([0-9]{1,3})\]$/.exec(key);
    if (!match || Number(match[1]) >= count) {
      return null;
    }
    indexes.push(Number(match[1]));
  }
  return indexes.length > 0 ? indexes : null;
}

export class RwsClient {
  /**
   * monotonic: the clock of the pause. wallNow: only to read a Retry-After
   * date when the answer has no Date. onChange: called after the pause
   * changed (the app saves it).
   */
  constructor({ monotonic, wallNow = Date.now, onChange = () => {} }) {
    this.monotonic = monotonic;
    this.wallNow = wallNow;
    this.onChange = onChange;
    /** { until (monotonic), streak } or null. */
    this.pause = null;
  }

  /** The end of the pause (monotonic), 0 when none runs (or ends within SLACK). */
  pausedUntil(mono = this.monotonic()) {
    return this.pause && this.pause.until - SLACK > mono ? this.pause.until : 0;
  }

  /** Restore a pause read from /data: `left` ms from now, bounded. */
  restorePause(left, streak) {
    if (Number.isFinite(left) && left > 0) {
      this.pause = {
        until: this.monotonic() + Math.min(left, PAUSE_MAX),
        streak: Math.min(10, Math.max(1, Math.round(streak) || 1)),
      };
    }
  }

  /**
   * One call: refused while paused; a 429, or a 5xx when `hostPauseOn5xx`,
   * starts (or lengthens) the pause. A 5xx without it is a failure of this
   * call only: the pause is neither started nor lifted.
   */
  async call(path, payload, maxBytes, { hostPauseOn5xx = true } = {}) {
    if (this.pausedUntil()) {
      throw new RwsError('limited', 'paused');
    }
    let answer;
    try {
      answer = await postJson(path, payload, { maxBytes, wallNow: this.wallNow });
    } catch (err) {
      throw err instanceof NetworkError ? new RwsError('network', err.message) : err;
    }
    const { status, retryAfterMs } = answer;
    if (status >= 500 && !hostPauseOn5xx) {
      throw new RwsError('server', `http ${status}`, { local: true });
    }
    if (status === 429 || status >= 500) {
      const streak = Math.min(10, (this.pause?.streak ?? 0) + 1);
      const growing = PAUSE_BASE * 2 ** (streak - 1);
      const wait = Math.min(PAUSE_MAX, Math.max(PAUSE_MIN, retryAfterMs ?? growing));
      this.pause = { until: this.monotonic() + wait, streak };
      this.onChange();
      throw new RwsError(status === 429 ? 'limited' : 'server', `http ${status}`);
    }
    if (this.pause) {
      // An answer that is not a 429/5xx: the service is back.
      this.pause = null;
      this.onChange();
    }
    return answer;
  }

  /** The latest measured water level of the codes: `{ body, serverDate }` (body null on 204). */
  async latest(codes) {
    const answer = await this.call(LATEST_PATH, latestRequest(codes), MAX_LATEST_BODY);
    if (answer.status === 204) {
      return { body: null, serverDate: answer.serverDate };
    }
    if (answer.status === 400) {
      const indexes = unknownIndexes(answer.body, codes.length);
      if (indexes) {
        throw new RwsError('unknown', 'unknown location codes', {
          codes: indexes.map((i) => codes[i]),
        });
      }
    }
    return {
      serverDate: answer.serverDate,
      body: this.expect(answer, (b) => Array.isArray(b?.WaarnemingenLijst)),
    };
  }

  /**
   * The forecast series of a code: `{ body, serverDate }` (body null on 204:
   * no forecast). A 5xx here pauses this location only, never the host.
   */
  async forecast(code, from, to) {
    const answer = await this.call(SERIES_PATH, forecastRequest(code, from, to), MAX_SERIES_BODY, {
      hostPauseOn5xx: false,
    });
    if (answer.status === 204) {
      return { body: null, serverDate: answer.serverDate };
    }
    return {
      serverDate: answer.serverDate,
      body: this.expect(answer, (b) => Array.isArray(b?.WaarnemingenLijst)),
    };
  }

  /** The catalogue (locations, metadata and the links between them). */
  async catalogue() {
    const answer = await this.call(CATALOGUE_PATH, CATALOGUE_REQUEST, MAX_CATALOGUE_BODY);
    return this.expect(
      answer,
      (b) =>
        Array.isArray(b?.LocatieLijst) &&
        Array.isArray(b?.AquoMetadataLijst) &&
        Array.isArray(b?.AquoMetadataLocatieLijst),
    );
  }

  expect({ status, body }, accept) {
    if (status < 200 || status >= 300) {
      throw new RwsError('http', `http ${status}`);
    }
    if (!body || body.Succesvol !== true || !accept(body)) {
      throw new RwsError('answer', 'unexpected answer');
    }
    return body;
  }
}
