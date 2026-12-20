// -----------------------------------------------------------------------------
// The answers of the WaterWebservices -> plain readings, forecasts and
// catalogue entries, and the Gladys devices and states built from them.
// Pure: every instant is a parameter.
//
// Everything read from the network is data, never a key: the location codes
// are checked (lower case words joined by dots) and every lookup goes through
// a Map, so a hostile "__proto__" can never reach an object prototype.
//
// A reading (one location):
//   { code, name, levels: [{ key, value, time }] }
//   key the feature of the reference plane (NAP, MSL, local, TAW), value in
//   cm against that plane, time in ms. Values of two planes are never mixed.
// A forecast (one location, NAP only):
//   { fetchedAt, points: [[time, value]] } sorted by time.
// -----------------------------------------------------------------------------

import {
  DEVICE_FEATURE_CATEGORIES as CAT,
  DEVICE_FEATURE_TYPES as TYPES,
  DEVICE_FEATURE_UNITS as UNITS,
} from '@gladysassistant/integration-sdk';
import { locationCode, platformId, searchable } from './config.js';
import {
  ABERRANT_FUTURE,
  DEVICE_TYPE,
  FEATURES,
  FORECAST_HORIZON,
  FORECAST_SNAP,
  FORECAST_STALE,
  LEVEL_MAX,
  LEVEL_MIN,
  MAX_FORECAST_POINTS,
  MAX_LIST_ENTRIES,
  OLDEST_BELIEVED,
  PLANES,
  PUBLISHED_QUALITY,
  STALE_AFTER,
  TIME_ZONE,
} from './constants.js';

// --- Plain values ------------------------------------------------------------------

/** A printable string: control characters removed, trimmed, bounded. */
export function cleanText(value, max = 80) {
  if (typeof value !== 'string') {
    return '';
  }
  return [...value]
    .filter((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f)
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const own = (object, key) =>
  object && typeof object === 'object' && Object.hasOwn(object, key) ? object[key] : undefined;

const codeOf = (object) => {
  const value = own(object, 'Code');
  return typeof value === 'string' ? value : '';
};

/**
 * A level in cm: a finite number within the plausible range. The service
 * writes 999999999 for a missing value; text, null or '' are never 0.
 */
export function levelValue(value) {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= LEVEL_MIN &&
    value <= LEVEL_MAX
    ? Math.round(value * 10) / 10
    : null;
}

// --- Dates -------------------------------------------------------------------------

/**
 * An ISO date with an offset ("2026-12-20T01:20:00.000+01:00", the service
 * writes Dutch winter time all year) -> ms. A date without an offset is
 * refused: it would be read in the time zone of the container.
 */
export function parseTime(text) {
  if (
    typeof text !== 'string' ||
    text.length > 40 ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]+(Z|[+-][0-9]{2}:?[0-9]{2})$/.test(text.trim())
  ) {
    return NaN;
  }
  const t = Date.parse(text.trim());
  return Number.isFinite(t) ? t : NaN;
}

/** A measurement date to believe: not ahead of the source clock, not from another era. */
export const believable = (time, now) =>
  Number.isFinite(time) && time >= OLDEST_BELIEVED && time <= now + ABERRANT_FUTURE;

/** A level recent enough to be published as current (`now` on the clock of the source). */
export const isFresh = (level, now) =>
  Boolean(level) && believable(level.time, now) && now - level.time <= STALE_AFTER;

const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZoneName: 'short',
});

/**
 * An instant as the Dutch clocks show it, whatever the time zone of the
 * container: "2026-12-20 01:20 CET" (CEST in summer), so the hour is never
 * ambiguous on the night summer time ends.
 */
export function dutchTime(ms) {
  if (!Number.isFinite(ms)) {
    return '?';
  }
  const parts = Object.fromEntries(clock.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  const zone =
    parts.timeZoneName === 'CET' || parts.timeZoneName === 'CEST' ? ` ${parts.timeZoneName}` : '';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}${zone}`;
}

// --- Latest observations ---------------------------------------------------------------

const PLANE_OF = new Map(Object.entries(PLANES));

/** The series of an answer, bounded. */
const seriesOf = (body, max = 2000) => {
  const list = own(body, 'WaarnemingenLijst');
  return Array.isArray(list) ? list.slice(0, max) : [];
};

/**
 * The measurements of a series: `[time, value]`. A value whose quality code is
 * not one Waterinfo shows (PUBLISHED_QUALITY: "99" gap, "50" not plausible...)
 * is dropped and counted in `tally.quality`; aberrant values are dropped too.
 */
function pointsOf(series, max, tally) {
  const list = own(series, 'MetingenLijst');
  const points = [];
  for (const m of Array.isArray(list) ? list.slice(0, max) : []) {
    const quality = own(own(m, 'WaarnemingMetadata'), 'Kwaliteitswaardecode');
    if (!PUBLISHED_QUALITY.has(quality)) {
      if (tally) tally.quality = (tally.quality ?? 0) + 1;
      continue;
    }
    const value = levelValue(own(own(m, 'Meetwaarde'), 'Waarde_Numeriek'));
    const time = parseTime(own(m, 'Tijdstip'));
    if (value !== null && Number.isFinite(time)) {
      points.push([time, value]);
    }
  }
  return points;
}

/** A water level series in cm of this process type ("meting", "verwachting"), its plane, or null. */
function waterLevelPlane(series, processType) {
  const meta = own(series, 'AquoMetadata');
  if (
    codeOf(own(meta, 'Grootheid')) !== 'WATHTE' ||
    codeOf(own(meta, 'Compartiment')) !== 'OW' ||
    codeOf(own(meta, 'Eenheid')) !== 'cm' ||
    own(meta, 'ProcesType') !== processType
  ) {
    return null;
  }
  return PLANE_OF.get(codeOf(own(meta, 'Hoedanigheid'))) ?? null;
}

/**
 * OphalenLaatsteWaarnemingen -> Map(code -> reading), for the codes asked
 * only. The answer carries every series of the location, historic ones
 * included (a gauge replaced in 1993...): per plane, the most recent
 * measurement wins; `now` (source clock) drops a date ahead of it. `tally`
 * counts the values dropped for their quality code.
 */
export function parseLatest(body, codes, now, tally = {}) {
  const wanted = new Set(codes);
  const readings = new Map();
  for (const series of seriesOf(body)) {
    const location = own(series, 'Locatie');
    const code = locationCode(codeOf(location));
    const key = waterLevelPlane(series, 'meting');
    if (!code || !wanted.has(code) || !key) {
      continue;
    }
    const reading = readings.get(code) ?? {
      code,
      name: cleanText(own(location, 'Naam')),
      levels: [],
    };
    readings.set(code, reading);
    for (const [time, value] of pointsOf(series, 50, tally)) {
      if (!believable(time, now)) {
        continue;
      }
      const index = reading.levels.findIndex((l) => l.key === key);
      if (index < 0) {
        reading.levels.push({ key, value, time });
      } else if (time > reading.levels[index].time) {
        reading.levels[index] = { key, value, time };
      }
    }
  }
  for (const reading of readings.values()) {
    reading.levels.sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
  }
  return readings;
}

// --- Forecasts ----------------------------------------------------------------------------------

/**
 * OphalenWaarnemingen (forecast) -> the NAP points, sorted, one per instant
 * (the first series wins when two give the same instant), bounded. `tally`
 * counts the values dropped for their quality code.
 */
export function parseForecast(body, tally = {}) {
  const byTime = new Map();
  for (const series of seriesOf(body, 20)) {
    if (waterLevelPlane(series, 'verwachting') !== FEATURES.LEVEL) {
      continue;
    }
    for (const [time, value] of pointsOf(series, 1000, tally)) {
      if (!byTime.has(time)) {
        byTime.set(time, value);
      }
    }
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).slice(0, MAX_FORECAST_POINTS);
}

/**
 * What a forecast says at `now` (source clock): the level in 1 hour (the
 * point nearest to now + 1 h, 10 minutes away at most) and the highest level
 * of the next 48 hours with its instant (as far as the forecast reaches: read
 * every 6 hours, it covers about 42 hours just before the next read). Unknown (null) when the forecast is
 * stale (`fetchedAt`, wall clock) or does not reach that far.
 */
export function forecastValues(forecast, now) {
  const empty = { in1h: null, max: null, maxAt: null };
  if (
    !forecast ||
    !Array.isArray(forecast.points) ||
    !(now - forecast.fetchedAt <= FORECAST_STALE) ||
    forecast.fetchedAt > now + ABERRANT_FUTURE
  ) {
    return empty;
  }
  const target = now + 60 * 60_000;
  let in1h = null;
  let distance = Infinity;
  let max = null;
  let maxAt = null;
  for (const [time, value] of forecast.points) {
    const d = Math.abs(time - target);
    if (d <= FORECAST_SNAP && d < distance) {
      distance = d;
      in1h = value;
    }
    if (time >= now && time <= now + FORECAST_HORIZON && (max === null || value > max)) {
      max = value;
      maxAt = time;
    }
  }
  return { in1h, max, maxAt };
}

// --- Catalogue --------------------------------------------------------------------------------

/**
 * OphalenCatalogus -> the locations that measure the water level:
 * `[{ code, name, forecast }]` sorted by name, `forecast` true when the
 * catalogue lists a forecast of the water level there.
 */
export function parseCatalogue(body) {
  const measured = new Set();
  const forecasted = new Set();
  for (const meta of (own(body, 'AquoMetadataLijst') ?? []).slice(0, 20_000)) {
    if (codeOf(own(meta, 'Grootheid')) !== 'WATHTE' || codeOf(own(meta, 'Compartiment')) !== 'OW') {
      continue;
    }
    const id = own(meta, 'AquoMetadata_MessageID');
    if (own(meta, 'ProcesType') === 'meting') {
      measured.add(id);
    } else if (own(meta, 'ProcesType') === 'verwachting') {
      forecasted.add(id);
    }
  }
  const withLevel = new Set();
  const withForecast = new Set();
  for (const link of (own(body, 'AquoMetadataLocatieLijst') ?? []).slice(0, 500_000)) {
    const meta = own(link, 'AquoMetaData_MessageID') ?? own(link, 'AquoMetadata_MessageID');
    const location = own(link, 'Locatie_MessageID');
    if (measured.has(meta)) {
      withLevel.add(location);
    }
    if (forecasted.has(meta)) {
      withForecast.add(location);
    }
  }
  const entries = new Map();
  for (const location of (own(body, 'LocatieLijst') ?? []).slice(0, 50_000)) {
    const id = own(location, 'Locatie_MessageID');
    const raw = codeOf(location);
    const code = locationCode(raw);
    if (!withLevel.has(id) || !code || code !== raw || entries.has(code)) {
      continue;
    }
    entries.set(code, {
      code,
      name: cleanText(own(location, 'Naam')) || code,
      forecast: withForecast.has(id),
    });
    if (entries.size >= MAX_LIST_ENTRIES) {
      break;
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name, 'nl'));
}

/** The catalogue entries whose code or name hold every word of the query. */
export function searchLocations(list, query) {
  const words = searchable(query).split(' ').filter(Boolean);
  if (words.length === 0) {
    return [];
  }
  return list.filter((entry) => {
    const haystack = ` ${searchable(`${entry.code} ${entry.name}`)} `;
    return words.every((w) => haystack.includes(w));
  });
}

// --- Gladys devices and states ------------------------------------------------------------------

const level = (name) => ({
  name,
  category: CAT.LEVEL_SENSOR,
  type: TYPES.LEVEL_SENSOR.LIQUID_DEPTH,
  unit: UNITS.CM,
  min: LEVEL_MIN,
  max: LEVEL_MAX,
  keep_history: true,
});

const text = (name) => ({
  name,
  category: CAT.TEXT,
  type: TYPES.TEXT.TEXT,
  min: 0,
  max: 0,
  keep_history: false,
});

/**
 * Every feature this integration can publish, by key, in this order. Only
 * the units the core lists for the category (DEVICE_FEATURE_UNITS_BY_CATEGORY
 * of server/utils/constants.js: `cm` for a level sensor).
 */
export const FEATURE_DEFS = new Map([
  [FEATURES.LEVEL, level('Water level (cm NAP)')],
  [FEATURES.LEVEL_MSL, level('Water level (cm MSL)')],
  [FEATURES.LEVEL_LOCAL, level('Water level (cm, local reference)')],
  [FEATURES.LEVEL_TAW, level('Water level (cm TAW)')],
  [FEATURES.MEASURED_AT, text('Measured at (Dutch time)')],
  [FEATURES.FORECAST_1H, level('Forecast in 1 hour (cm NAP)')],
  [FEATURES.FORECAST_MAX, level('Highest forecast, 48 h (cm NAP)')],
  [FEATURES.FORECAST_MAX_AT, text('Highest forecast at (Dutch time)')],
]);

const ORDER = [...FEATURE_DEFS.keys()];

/** The device name: a neutral prefix, the location name (never a brand). */
export const deviceName = (name, code) => `Water level – ${name || code}`.slice(0, 100);

/**
 * The values of a location at `now` (source clock): the fresh levels, the
 * date of the most recent one, and the forecast values when known. A stale
 * or missing value is absent (unknown), never 0.
 */
export function valuesOf(reading, forecast, now) {
  const values = new Map();
  let latest = null;
  for (const l of reading?.levels ?? []) {
    if (isFresh(l, now)) {
      values.set(l.key, { state: l.value });
      latest = latest === null ? l.time : Math.max(latest, l.time);
    }
  }
  if (latest !== null) {
    values.set(FEATURES.MEASURED_AT, { text: dutchTime(latest) });
  }
  const f = forecastValues(forecast, now);
  if (f.in1h !== null) {
    values.set(FEATURES.FORECAST_1H, { state: f.in1h });
  }
  if (f.max !== null) {
    values.set(FEATURES.FORECAST_MAX, { state: f.max });
    values.set(FEATURES.FORECAST_MAX_AT, { text: dutchTime(f.maxAt) });
  }
  return values;
}

export const idsOf = (gladys, code) => gladys.externalIds(DEVICE_TYPE, platformId(code));

/**
 * The Gladys device of a location. `keys` are the feature keys to declare:
 * the ones with a value now plus every one declared before (a feature that
 * disappears from a device makes the core mark it changed, and "Update"
 * would delete its history), in the fixed order of FEATURE_DEFS.
 */
export function deviceOf(gladys, code, name, keys) {
  const ids = idsOf(gladys, code);
  return {
    name: deviceName(name, code),
    external_id: ids.device,
    // The integration reads the service at its own pace: Gladys has nothing to poll.
    should_poll: false,
    features: [...FEATURE_DEFS.entries()]
      .filter(([key]) => keys.has(key))
      .map(([key, def]) => ({
        name: def.name,
        external_id: ids.feature(key),
        category: def.category,
        type: def.type,
        ...(def.unit ? { unit: def.unit } : {}),
        min: def.min,
        max: def.max,
        read_only: true,
        has_feedback: false,
        keep_history: def.keep_history,
      })),
  };
}

/** The states of a location for publishChangedStates. */
export function statesOf(gladys, code, values) {
  const ids = idsOf(gladys, code);
  return [...values.entries()].map(([key, value]) => ({
    device_feature_external_id: ids.feature(key),
    ...value,
  }));
}
