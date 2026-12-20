// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized so
// the rest of the code never deals with strings or `undefined`.
// -----------------------------------------------------------------------------

import { MAX_LOCATIONS, MAX_POLL_MINUTES, MIN_POLL_MINUTES } from './constants.js';

// Defaults: they MUST match the `default` values of the manifest
// (test/manifest.test.js checks it).
export const DEFAULT_CONFIG = {
  locations: '',
  poll_interval: 10,
  forecasts: true,
};

/** A location code of the WaterWebservices: lower case words joined by dots. */
const CODE = /^[a-z0-9]{1,40}(\.[a-z0-9]{1,40}){0,6}$/;

/**
 * "hoekvanholland", " Nijmegen.Waal " -> the code ("nijmegen.waal"), or null.
 * Codes are lower case (WaterWebservices 2.0); the user may type capitals.
 */
export function locationCode(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  return text.length <= 120 && CODE.test(text) ? text : null;
}

/** The platform id of a code in the external ids: no dot ("nijmegen.waal" -> "nijmegen-waal"). */
export const platformId = (code) => code.replaceAll('.', '-');

/** "Hoek van Holland" -> "hoek van holland": lower case, no accents, words only. */
export function searchable(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * "hoekvanholland, Nijmegen.Waal; Hoek van Holland" -> the codes, and the
 * names to look up in the catalogue. Separated by `,`, `;` or a line break.
 * An entry shaped like a code is a code; any other entry is a name.
 */
export function parseLocations(text) {
  const codes = [];
  const names = [];
  for (const entry of String(text ?? '').split(/[,;\n]+/)) {
    const value = entry.trim().slice(0, 120);
    if (!value) {
      continue;
    }
    const code = locationCode(value);
    if (code) {
      if (!codes.includes(code)) {
        codes.push(code);
      }
    } else if (searchable(value) && !names.includes(value)) {
      names.push(value);
    }
  }
  return { codes, names };
}

const number = (value, fallback, min, max) => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return value !== '' && Number.isFinite(n)
    ? Math.min(max, Math.max(min, Math.round(n)))
    : fallback;
};

const bool = (value, fallback) => {
  if (value === true || value === 'true' || value === 1 || value === '1') {
    return true;
  }
  if (value === false || value === 'false' || value === 0 || value === '0') {
    return false;
  }
  return fallback;
};

export function normalizeConfig(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const { codes, names } = parseLocations(source.locations ?? DEFAULT_CONFIG.locations);
  return {
    codes,
    names: names.slice(0, MAX_LOCATIONS),
    // 10 minutes at least: Rijkswaterstaat measures every 10 minutes.
    pollMinutes: number(
      source.poll_interval,
      DEFAULT_CONFIG.poll_interval,
      MIN_POLL_MINUTES,
      MAX_POLL_MINUTES,
    ),
    forecasts: bool(source.forecasts, DEFAULT_CONFIG.forecasts),
  };
}
