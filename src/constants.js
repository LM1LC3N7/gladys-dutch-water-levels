// -----------------------------------------------------------------------------
// Endpoints, pacing, bounds and the keys users store (manifest keys, device
// type, feature keys): the keys are forever, never rename them.
// -----------------------------------------------------------------------------

import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * The WaterWebservices 2.0 of Rijkswaterstaat (open, no key, POST JSON). The
 * location codes are lower case ("hoekvanholland", "nijmegen.waal").
 */
export const API_ORIGIN = 'https://ddapi20-waterwebservices.rijkswaterstaat.nl';
export const API_HOST = 'ddapi20-waterwebservices.rijkswaterstaat.nl';
export const CATALOGUE_PATH = '/METADATASERVICES/OphalenCatalogus';
export const LATEST_PATH = '/ONLINEWAARNEMINGENSERVICES/OphalenLaatsteWaarnemingen';
export const SERIES_PATH = '/ONLINEWAARNEMINGENSERVICES/OphalenWaarnemingen';

/** Names the integration and its version (read from package.json, never written here). */
export const USER_AGENT = `${pkg.name}/${pkg.version} (+https://github.com/LM1LC3N7/${pkg.name})`;

/** One HTTP call. */
export const HTTP_TIMEOUT = 30_000;

/** The most an answer may weigh. The catalogue: about 1.6 MB (December 2026). */
export const MAX_CATALOGUE_BODY = 6 * 1024 * 1024;
/** The latest observations of 20 locations: about 350 KB (every historic series comes too). */
export const MAX_LATEST_BODY = 3 * 1024 * 1024;
/** Two days of forecast of one location (10-minute steps): about 85 KB. */
export const MAX_SERIES_BODY = 1024 * 1024;
/** An error answer (400) is read up to this. */
export const MAX_ERROR_BODY = 64 * 1024;

/** At most this many locations. */
export const MAX_LOCATIONS = 20;
/** The catalogue entries kept (about 700 locations measure the water level). */
export const MAX_LIST_ENTRIES = 3000;
/** The forecast points kept per location (2 days of 10-minute steps: 288). */
export const MAX_FORECAST_POINTS = 400;

/** How often the integration checks what is due. */
export const TICK = 60_000;
/**
 * A wait due within this is over: the ticks fire a few µs before the instant
 * a read was made at, a strict check would add a whole tick to every period.
 */
export const SLACK = 5_000;

/** Rijkswaterstaat measures every 10 minutes: never read faster. */
export const MIN_POLL_MINUTES = 10;
export const MAX_POLL_MINUTES = 60;

/** A location added to the configuration is read soon, never closer than this to the last read. */
export const MIN_READ_GAP = 60_000;

/**
 * The water level forecasts are computed every 6 hours: read once per 6
 * hours, never more often. A failed read is tried again after an hour.
 */
export const FORECAST_INTERVAL = 6 * 60 * 60_000;
export const FORECAST_RETRY = 60 * 60_000;
/** A location without any forecast (204) is asked again after this. */
export const NO_FORECAST_RETRY = 24 * 60 * 60_000;
/** Between two forecast calls (one call per location). */
export const FORECAST_CALL_GAP = 1_000;
/** A forecast series older than this (failures) is not published any more. */
export const FORECAST_STALE = 12 * 60 * 60_000;
/** "Forecast in 1 hour": the forecast point at most this far from now + 1 h. */
export const FORECAST_SNAP = 10 * 60_000;
/** The forecast horizon of the "highest forecast" value. */
export const FORECAST_HORIZON = 48 * 60 * 60_000;

/** The catalogue (search, names): read again after this. */
export const LIST_TTL = 7 * 24 * 60 * 60_000;
/** The catalogue failed: tried again after this. */
export const LIST_RETRY = 60 * 60_000;

/** A 429 or a 5xx: never shorter than a minute, never longer than 6 hours. */
export const PAUSE_MIN = 60_000;
export const PAUSE_MAX = 6 * 60 * 60_000;
/** Without Retry-After: 10 minutes, doubling, up to 6 hours. */
export const PAUSE_BASE = 10 * 60_000;

/**
 * A measurement older than this is not published as current (fiche: 2 hours).
 * The real measurements arrive 20 to 70 minutes after their instant.
 */
export const STALE_AFTER = 2 * 60 * 60_000;
/**
 * The quality codes (Kwaliteitswaardecode) of a value that is published: the
 * list Waterinfo shows, per the WaterWebservices page of Rijkswaterstaat
 * ("00" normal, "10"/"20"/"25" interpolated in space, time or both, "30",
 * "40"). "99" is a gap value; "50" (not plausible), "90" (deviating value)
 * or any other code, or none, are left out.
 */
export const PUBLISHED_QUALITY = new Set(['00', '10', '20', '25', '30', '40']);
/** A measurement this far ahead of the source clock is aberrant. */
export const ABERRANT_FUTURE = 15 * 60_000;
/** No measurement before this date is believed (the historic series of the answer). */
export const OLDEST_BELIEVED = Date.parse('2000-01-01T00:00:00Z');

/**
 * Water level in cm against its reference plane: the Meuse in Limburg flows
 * about 45 m above NAP, the deepest polders lie about 7 m below it.
 * Rijkswaterstaat writes 999999999 for a missing value.
 */
export const LEVEL_MIN = -1_000;
export const LEVEL_MAX = 10_000;

/** An unchanged value is re-sent this often, so Gladys keeps it recent. */
export const HEARTBEAT = 30 * 60_000;

/** The buttons answer within this, with the last values if needed. */
export const ACTION_DEADLINE = 50_000;

/** The configuration could not be read from Gladys: tried again after 1 minute, doubling up to 30. */
export const CONFIG_RETRY_MIN = 60_000;
export const CONFIG_RETRY_MAX = 30 * 60_000;

/** /data: one JSON file, 1 MB at most, read again every 10 s while unreadable, 2 s per I/O. */
export const STATE_FILE = 'dutch-water-levels-state.json';
export const STATE_MAX_BYTES = 1024 * 1024;
export const STATE_RETRY_MS = 10_000;
export const STATE_IO_TIMEOUT_MS = 2_000;
/** A corrupt file is moved aside after this long (never deleted). */
export const STATE_CORRUPT_RESET = 24 * 60 * 60_000;

/** The time zone the measurement dates are shown in. */
export const TIME_ZONE = 'Europe/Amsterdam';

/** The device type of the external ids (`ext:<selector>:location:<code, dots as dashes>`). */
export const DEVICE_TYPE = 'location';

/**
 * The reference planes of the measured level (Rijkswaterstaat `Hoedanigheid`).
 * Each has its own feature: values of two planes are never mixed.
 */
export const PLANES = {
  NAP: 'level',
  MSL: 'level-msl',
  PLAATSLR: 'level-local',
  TAW: 'level-taw',
};

/** Feature keys (part of the external ids: forever). */
export const FEATURES = {
  LEVEL: 'level',
  LEVEL_MSL: 'level-msl',
  LEVEL_LOCAL: 'level-local',
  LEVEL_TAW: 'level-taw',
  MEASURED_AT: 'measured-at',
  FORECAST_1H: 'forecast-1h',
  FORECAST_MAX: 'forecast-max',
  FORECAST_MAX_AT: 'forecast-max-at',
};

/** Manifest `actions` keys. */
export const ACTIONS = {
  TEST: 'test_connection',
  SEARCH: 'search_locations',
};
