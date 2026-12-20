// -----------------------------------------------------------------------------
// The parsers (synthetic answers shaped like the real ones), the values and
// the devices, and the configuration.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { locationCode, normalizeConfig, parseLocations, platformId } from '../src/config.js';
import { FEATURES } from '../src/constants.js';
import {
  FEATURE_DEFS,
  deviceOf,
  dutchTime,
  forecastValues,
  isFresh,
  levelValue,
  parseCatalogue,
  parseForecast,
  parseLatest,
  parseTime,
  searchLocations,
  valuesOf,
} from '../src/model.js';
import { answer, catalogueOf, series } from './helpers/rws.js';
import { assertCoreDevice } from './helpers/coreFeature.js';

const NOW = Date.UTC(2026, 11, 20, 12, 0);
const MIN = 60_000;
const HOUR = 60 * MIN;

test('location codes: lower case words joined by dots; anything else is a name', () => {
  assert.equal(locationCode(' Nijmegen.Waal '), 'nijmegen.waal');
  assert.equal(locationCode('hoekvanholland'), 'hoekvanholland');
  for (const bad of [
    '',
    'a..b',
    '.a',
    'a.',
    'a:b',
    'a/b',
    '../x',
    'a b',
    '__proto__',
    'x'.repeat(41),
  ]) {
    assert.equal(locationCode(bad), null, bad);
  }
  assert.equal(platformId('nijmegen.waal'), 'nijmegen-waal');
  assert.deepEqual(
    parseLocations('hoekvanholland; Hoek van Holland\nHOEKVANHOLLAND, ,lobith.ponton'),
    {
      codes: ['hoekvanholland', 'lobith.ponton'],
      names: ['Hoek van Holland'],
    },
  );
});

test('configuration: bounds and defaults, never a NaN', () => {
  assert.deepEqual(normalizeConfig({}), { codes: [], names: [], pollMinutes: 10, forecasts: true });
  assert.equal(normalizeConfig({ poll_interval: 3 }).pollMinutes, 10);
  assert.equal(normalizeConfig({ poll_interval: '90' }).pollMinutes, 60);
  assert.equal(normalizeConfig({ poll_interval: '' }).pollMinutes, 10);
  assert.equal(normalizeConfig({ poll_interval: null }).pollMinutes, 10);
  assert.equal(normalizeConfig({ poll_interval: 'x' }).pollMinutes, 10);
  assert.equal(normalizeConfig({ forecasts: false }).forecasts, false);
  assert.equal(normalizeConfig({ forecasts: 'false' }).forecasts, false);
  assert.equal(normalizeConfig({ forecasts: 'maybe' }).forecasts, true);
  assert.equal(normalizeConfig(null).pollMinutes, 10);
});

test('levels: a number in the plausible range only; text, null, 999999999 are unknown, never 0', () => {
  assert.equal(levelValue(65), 65);
  assert.equal(levelValue(-188), -188);
  assert.equal(levelValue(0), 0);
  for (const bad of [999999999, '65', '', null, undefined, NaN, Infinity, -1001, 10001, true]) {
    assert.equal(levelValue(bad), null, String(bad));
  }
});

test('dates: an offset is required; the Dutch clock is shown with its zone', () => {
  assert.equal(parseTime('2026-12-20T01:20:00.000+01:00'), Date.UTC(2026, 11, 20, 0, 20));
  assert.ok(Number.isNaN(parseTime('2026-12-20T01:20:00')));
  assert.ok(Number.isNaN(parseTime('yesterday+01:00')));
  assert.ok(Number.isNaN(parseTime(12)));
  assert.equal(dutchTime(Date.UTC(2026, 11, 20, 0, 20)), '2026-12-20 01:20 CET');
  assert.equal(dutchTime(Date.UTC(2026, 6, 1, 10, 0)), '2026-07-01 12:00 CEST');
  // The night summer time ends: two 02:30, told apart by their zone.
  assert.equal(dutchTime(Date.UTC(2026, 9, 25, 0, 30)), '2026-10-25 02:30 CEST');
  assert.equal(dutchTime(Date.UTC(2026, 9, 25, 1, 30)), '2026-10-25 02:30 CET');
});

test('latest: per plane the most recent measurement; other codes, units, processes ignored', () => {
  const body = answer([
    series({
      code: 'a',
      name: 'Place A',
      points: [
        [NOW - 30 * MIN, 10],
        [NOW - 20 * MIN, 12],
      ],
    }),
    series({ code: 'a', points: [[Date.UTC(1953, 1, 1), -130]] }),
    series({ code: 'a', plane: 'PLAATSLR', points: [[NOW - 20 * MIN, 400]] }),
    series({ code: 'a', unit: 'm', points: [[NOW, 1]] }),
    series({ code: 'a', quantity: 'T', points: [[NOW, 8]] }),
    series({ code: 'a', process: 'verwachting', points: [[NOW, 50]] }),
    series({ code: 'a', points: [[NOW + HOUR, 70]] }),
    series({ code: 'other', points: [[NOW, 5]] }),
    series({ code: '__proto__', points: [[NOW, 5]] }),
  ]);
  const readings = parseLatest(body, ['a', '__proto__'], NOW);
  assert.deepEqual([...readings.keys()], ['a']);
  assert.deepEqual(readings.get('a'), {
    code: 'a',
    name: 'Place A',
    levels: [
      { key: 'level', value: 12, time: NOW - 20 * MIN },
      { key: 'level-local', value: 400, time: NOW - 20 * MIN },
    ],
  });
  assert.equal(parseLatest(null, ['a'], NOW).size, 0);
  assert.equal(parseLatest({ WaarnemingenLijst: 'x' }, ['a'], NOW).size, 0);
});

test('forecast: NAP points sorted, one per instant; the value in 1 h and the 48 h high', () => {
  const points = [
    [NOW + 70 * MIN, 30],
    [NOW + 50 * MIN, 20],
    [NOW + 60 * MIN, 25],
    [NOW + 60 * MIN, 99],
    [NOW + 40 * HOUR, 80],
    [NOW + 50 * HOUR, 300],
  ];
  const body = answer([
    series({ code: 'a', process: 'verwachting', points }),
    series({ code: 'a', process: 'verwachting', plane: 'MSL', points: [[NOW, 999]] }),
  ]);
  const parsed = parseForecast(body);
  assert.deepEqual(
    parsed.map((p) => p[1]),
    [20, 25, 30, 80, 300],
  );
  const values = forecastValues({ fetchedAt: NOW, points: parsed }, NOW);
  assert.deepEqual(values, { in1h: 25, max: 80, maxAt: NOW + 40 * HOUR });
  // The point nearest to now + 1 h must be within 10 minutes.
  assert.equal(forecastValues({ fetchedAt: NOW, points: [[NOW + 80 * MIN, 1]] }, NOW).in1h, null);
  // Stale (13 h old), or fetched "in the future": unknown.
  assert.equal(forecastValues({ fetchedAt: NOW - 13 * HOUR, points: parsed }, NOW).max, null);
  assert.equal(forecastValues({ fetchedAt: NOW + HOUR, points: parsed }, NOW).max, null);
  // Past its end: unknown.
  assert.equal(forecastValues({ fetchedAt: NOW, points: [[NOW - MIN, 5]] }, NOW).max, null);
});

test('catalogue: the locations measuring the water level, with their forecast flag', () => {
  const body = catalogueOf([
    ['hoekvanholland', 'Hoek van Holland', { forecast: true }],
    ['lobith.ponton', 'Lobith, ponton', { level: false }],
    ['Upper.Case', 'Bad code'],
    ['ameland.nes', 'Ameland, Nes'],
  ]);
  const entries = parseCatalogue(body);
  assert.deepEqual(entries, [
    { code: 'ameland.nes', name: 'Ameland, Nes', forecast: false },
    { code: 'hoekvanholland', name: 'Hoek van Holland', forecast: true },
  ]);
  assert.deepEqual(
    searchLocations(entries, 'holland').map((e) => e.code),
    ['hoekvanholland'],
  );
  assert.deepEqual(
    searchLocations(entries, 'NES ameland').map((e) => e.code),
    ['ameland.nes'],
  );
  assert.deepEqual(searchLocations(entries, '  '), []);
  assert.deepEqual(parseCatalogue({}), []);
});

test('values: fresh only; the measured date of the latest plane', () => {
  const reading = {
    code: 'a',
    name: 'A',
    levels: [
      { key: 'level', value: 12, time: NOW - 20 * MIN },
      { key: 'level-msl', value: 3, time: NOW - 4 * HOUR },
    ],
  };
  const values = valuesOf(reading, undefined, NOW);
  assert.deepEqual([...values.keys()], ['level', 'measured-at']);
  assert.equal(values.get('measured-at').text, '2026-12-20 12:40 CET');
  assert.equal(valuesOf(reading, undefined, NOW + 4 * HOUR).size, 0);
  assert.equal(valuesOf(undefined, undefined, NOW).size, 0);
});

test('devices: every feature the core accepts, a neutral name, ids without dots', () => {
  const gladys = createFakeGladys();
  const device = deviceOf(gladys, 'nijmegen.waal', 'Nijmegen, Waal', new Set(FEATURE_DEFS.keys()));
  assert.equal(device.name, 'Water level – Nijmegen, Waal');
  assert.equal(assertCoreDevice(device, 'device'), FEATURE_DEFS.size);
  for (const f of device.features) {
    assert.match(f.external_id, /^ext:[^:]+:location:nijmegen-waal:[a-z0-9-]+$/);
    assert.equal(f.read_only, true);
  }
  assert.equal(
    device.features.find((f) => f.external_id.endsWith(`:${FEATURES.LEVEL}`)).unit,
    'cm',
  );
});

test('fresh: 2 hours at most, never ahead of the source clock by more than 15 minutes', () => {
  assert.equal(isFresh({ time: NOW - 119 * MIN }, NOW), true);
  assert.equal(isFresh({ time: NOW - 121 * MIN }, NOW), false);
  // A date ahead of the source clock (a /data from a container whose clock ran ahead).
  assert.equal(isFresh({ time: NOW + 14 * MIN }, NOW), true);
  assert.equal(isFresh({ time: NOW + 16 * MIN }, NOW), false);
  assert.equal(isFresh({ time: NOW + 3 * HOUR }, NOW), false);
  assert.equal(isFresh(undefined, NOW), false);
});

test('quality codes: only those Waterinfo shows are kept, the others counted', () => {
  const codes = ['00', '10', '20', '25', '30', '40', '99', '50', '90', '03', undefined];
  const body = answer([
    series({
      code: 'a',
      process: 'verwachting',
      points: codes.map((q, i) => [NOW + i * 10 * MIN, 100 + i, q]),
    }),
  ]);
  // The helper writes "00" for an undefined quality: remove it for the last point.
  delete body.WaarnemingenLijst[0].MetingenLijst.at(-1).WaarnemingMetadata.Kwaliteitswaardecode;
  const tally = {};
  assert.deepEqual(
    parseForecast(body, tally).map(([, v]) => v),
    [100, 101, 102, 103, 104, 105],
  );
  assert.equal(tally.quality, 5);
  const latest = answer([series({ code: 'a', points: [[NOW - 10 * MIN, 7, '50']] })]);
  const t2 = {};
  assert.equal(parseLatest(latest, ['a'], NOW, t2).get('a').levels.length, 0);
  assert.equal(t2.quality, 1);
});
