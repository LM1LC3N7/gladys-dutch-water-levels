// -----------------------------------------------------------------------------
// The integration on the SDK's fake Gladys, a fake service and a virtual
// clock: what is read when, what is published, and the status.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATE_PATH, advance, lastOf, settle, setup, teardown } from './helpers/harness.js';
import {
  CATALOGUE_PATH,
  LATEST_PATH,
  SERIES_PATH,
  answer,
  catalogueOf,
  forecastFor,
  json,
  latestFor,
  series,
} from './helpers/rws.js';
import { memFs } from './helpers/memfs.js';
import { FORECAST_INTERVAL, NO_FORECAST_RETRY } from '../src/constants.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const HVH = 'hoekvanholland';

test('first start: one read of the levels and of the forecast, a device, its values, the source', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  assert.equal(h.svc.count(LATEST_PATH), 1);
  assert.equal(h.svc.count(SERIES_PATH), 1);
  const [device] = h.gladys.fake.discoveredDevices;
  assert.equal(device.name, 'Water level – Place hoekvanholland');
  assert.deepEqual(
    device.features.map((f) => f.external_id.split(':').at(-1)),
    ['level', 'measured-at', 'forecast-1h', 'forecast-max', 'forecast-max-at'],
  );
  assert.equal(lastOf(h, HVH, 'level'), 100);
  assert.equal(lastOf(h, HVH, 'measured-at'), '2026-12-20 12:40 CET');
  // The forecast starts 10 minutes ago, one point per 10 minutes (100 + i).
  assert.equal(lastOf(h, HVH, 'forecast-1h'), 107);
  assert.equal(lastOf(h, HVH, 'forecast-max'), 243);
  const status = h.gladys.fake.connectionStatus;
  assert.equal(status.connected, true);
  assert.match(status.message.en, /1 with a current water level, read every 10 min/);
  assert.match(status.message.en, /Source: Rijkswaterstaat, WaterWebservices \(CC0\)/);
  assert.match(status.message.fr, /Source : Rijkswaterstaat/);
  // The request asks the measured water level of the code, in the format of the 2.0 API.
  const latest = h.svc.calls.find((c) => c.path === LATEST_PATH);
  assert.deepEqual(latest.body.LocatieLijst, [{ Code: HVH }]);
  assert.equal(latest.body.AquoPlusWaarnemingMetadataLijst[0].AquoMetadata.ProcesType, 'meting');
  assert.match(
    latest.headers['User-Agent'],
    /^gladys-dutch-water-levels\/\d+\.\d+\.\d+ \(\+https:/,
  );
  const forecast = h.svc.calls.find((c) => c.path === SERIES_PATH);
  assert.equal(forecast.body.AquoPlusWaarnemingMetadata.AquoMetadata.ProcesType, 'verwachting');
  assert.match(forecast.body.Periode.Begindatumtijd, /^2026-12-20T11:50:0\d\.\d{3}\+00:00$/);
});

test('pacing: the levels once per interval, the forecast once per 6 hours, whatever the ticks', async (t) => {
  const h = await setup({ config: { poll_interval: 15 } });
  t.after(() => teardown(h));
  const reads = [];
  h.svc.latest = (codes) => {
    reads.push(h.clock.now());
    return json(latestFor(codes, h.clock.now()));
  };
  for (let i = 0; i < 7 * 60; i += 1) {
    await advance(h, MIN);
  }
  const gaps = reads.slice(1).map((at, i) => at - reads[i]);
  assert.ok(reads.length >= 28 && reads.length <= 29, `${reads.length} reads`);
  for (const gap of gaps) assert.ok(gap >= 15 * MIN && gap < 16 * MIN, `gap ${gap}`);
  // 7 hours: the first forecast, and one 6 hours later.
  assert.equal(h.svc.count(SERIES_PATH), 2);
});

test('the test button never reads sooner than the interval, and shows the values', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  await advance(h, 2 * MIN);
  const ack = await h.gladys.fake.action('test_connection');
  assert.equal(ack.success, true);
  assert.equal(h.svc.count(LATEST_PATH), 1);
  assert.match(
    ack.data.message.en,
    /- hoekvanholland Place hoekvanholland: 100 cm NAP \(measured 2026-12-20 12:40 CET\)/,
  );
  assert.match(ack.data.message.en, /next read about 2026-12-20 13:10 CET/);
  assert.match(ack.data.message.fr, /100 cm NAP \(mesure du 2026-12-20 12:40 CET\)/);
  await advance(h, 8 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2);
});

test('a restart never reads sooner: the attempt is in /data before the call', async (t) => {
  const fs = memFs();
  const first = await setup({ fs });
  const atCall = [];
  first.svc.latest = (codes) => {
    atCall.push(fs.state(STATE_PATH)?.lastReadAt);
    return json(latestFor(codes, first.clock.now()));
  };
  await advance(first, 10 * MIN);
  assert.equal(atCall.length, 1);
  assert.ok(Math.abs(atCall[0] - first.clock.now()) < 1_000, 'attempt written before the call');
  await teardown(first);
  // A new process 3 minutes later (the container restarted).
  const second = await setup({ fs, start: first.clock.now() + 3 * MIN, created: false });
  t.after(() => teardown(second));
  assert.equal(second.svc.count(LATEST_PATH), 0);
  assert.equal(second.svc.count(SERIES_PATH), 0, 'the forecast read 10 min ago is not read again');
  // The last values are published again (still fresh), without a call.
  assert.equal(second.gladys.fake.discoveredDevices.length, 1);
  await advance(second, 6 * MIN);
  assert.equal(second.svc.count(LATEST_PATH), 0);
  await advance(second, MIN);
  assert.equal(second.svc.count(LATEST_PATH), 1);
});

test('a 429 pauses every call for its Retry-After, kept across a restart', async (t) => {
  const fs = memFs();
  const h = await setup({ fs });
  h.svc.latest = () => json({}, 429, { 'retry-after': '3600' });
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2);
  assert.match(h.gladys.fake.connectionStatus.message.en, /paused until 2026-12-20 14:10 CET/);
  for (let i = 0; i < 50; i += 1) await advance(h, MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2, 'nothing during the pause');
  await h.gladys.fake.action('search_locations', { query: 'nijmegen' });
  assert.equal(h.svc.count(CATALOGUE_PATH), 0, 'the search waits too');
  await teardown(h);
  const again = await setup({ fs, start: h.clock.now() + MIN, created: false });
  t.after(() => teardown(again));
  assert.equal(again.svc.count(LATEST_PATH), 0, 'the pause survives the restart');
  for (let i = 0; i < 7; i += 1) await advance(again, MIN);
  assert.equal(again.svc.count(LATEST_PATH), 0, 'still paused');
  for (let i = 0; i < 3; i += 1) await advance(again, MIN);
  assert.equal(again.svc.count(LATEST_PATH), 1, 'read once the hour is over');
});

test('a 5xx without Retry-After pauses 10 minutes, then 20, then 40: never a storm', async (t) => {
  const h = await setup({ config: { forecasts: false } });
  t.after(() => teardown(h));
  const at = [];
  h.svc.latest = () => {
    at.push(h.clock.now());
    return json({ error: 'down' }, 503);
  };
  for (let i = 0; i < 120; i += 1) await advance(h, MIN);
  const gaps = at.slice(1).map((v, i) => Math.round((v - at[i]) / MIN));
  assert.deepEqual(gaps, [10, 20, 40]);
  assert.match(h.gladys.fake.connectionStatus.message.en, /paused until/);
});

test('a 400 naming an unknown code: the others read in the same round, the code noted', async (t) => {
  const h = await setup({
    config: { locations: 'hoekvanholland, nope, nijmegen.waal' },
    configure: (svc) => {
      svc.latest = (codes) =>
        codes.includes('nope')
          ? json({ 'locations[1]': "Locatie 'nope' niet gevonden." }, 400)
          : json(latestFor(codes, Date.UTC(2026, 11, 20, 12, 0)));
    },
  });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(LATEST_PATH), 2);
  assert.equal(h.gladys.fake.discoveredDevices.length, 2);
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /Unknown location code\(s\), not read: nope/,
  );
  assert.equal(h.gladys.fake.connectionStatus.connected, true);
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 3, 'one call: the unknown code is not sent again');
  assert.deepEqual(
    h.svc.calls.filter((c) => c.path === LATEST_PATH).at(-1).body.LocatieLijst,
    [{ Code: 'hoekvanholland' }, { Code: 'nijmegen.waal' }],
    'never asked again',
  );
});

test('older than 2 hours, a gap value, 999999999, a text or an unpublished quality code: never published', async (t) => {
  const h = await setup({
    config: { locations: 'old, recent, gap, missing, text, flagged, interp', forecasts: false },
    configure: (svc) => {
      const at = Date.UTC(2026, 11, 20, 11, 50);
      svc.latest = () =>
        json(
          answer([
            // The fiche cuts at 2 hours: 121 minutes is stale, 119 is current.
            series({ code: 'old', points: [[Date.UTC(2026, 11, 20, 12, 0) - 121 * MIN, 300]] }),
            series({ code: 'recent', points: [[Date.UTC(2026, 11, 20, 12, 0) - 119 * MIN, 301]] }),
            series({ code: 'gap', points: [[at, 0, '99']] }),
            series({ code: 'missing', points: [[at, 999999999]] }),
            series({ code: 'text', points: [[at, '12']] }),
            // "50" not plausible, "90" deviating: Waterinfo does not show them.
            series({
              code: 'flagged',
              points: [
                [at - 10 * MIN, 41, '50'],
                [at, 42, '90'],
              ],
            }),
            // "25" interpolated in space and time: shown by Waterinfo, published.
            series({ code: 'interp', points: [[at, 43, '25']] }),
          ]),
        );
    },
  });
  t.after(() => teardown(h));
  for (const code of ['old', 'gap', 'missing', 'text', 'flagged']) {
    assert.equal(lastOf(h, code, 'level'), undefined, code);
  }
  assert.equal(lastOf(h, 'recent', 'level'), 301);
  assert.equal(lastOf(h, 'interp', 'level'), 43);
  const status = h.gladys.fake.connectionStatus;
  assert.equal(status.connected, true);
  assert.match(status.message.en, /2 with a current water level/);
  assert.match(status.message.en, /4 location\(s\) without a measured water level/);
  assert.ok(
    h.logger.lines.some((l) =>
      /3 value\(s\) of the levels left out for their quality code/.test(l),
    ),
    h.logger.lines.join('\n'),
  );
  const ack = await h.gladys.fake.action('test_connection');
  assert.match(
    ack.data.message.en,
    /- old old: 300 cm NAP \(measured .*, too old, not published\)/,
  );
});

test('a value that became stale is never sent again, not even by a reconnection', async (t) => {
  const h = await setup({ config: { forecasts: false } });
  t.after(() => teardown(h));
  h.svc.latest = () => json({}, 503);
  const count = () =>
    h.gladys.fake.states.filter((s) => s.device_feature_external_id.endsWith(':level')).length;
  // Measured 20 minutes before the start: 119 minutes old here, still fresh.
  await advance(h, 99 * MIN);
  const before = count();
  await h.app.connect(() => h.gladys.getConfig());
  await settle(h);
  assert.equal(count(), before + 1);
  await advance(h, 2 * MIN);
  await h.app.connect(() => h.gladys.getConfig());
  await settle(h);
  assert.equal(count(), before + 1, 'nothing once older than 2 h');
  assert.equal(h.gladys.fake.connectionStatus.connected, false);
  assert.match(h.gladys.fake.connectionStatus.message.en, /0 with a current water level/);
});

test('no current level is never "connected": 204, only 999999999, a frozen feed; then back', async (t) => {
  const h = await setup({
    config: { forecasts: false },
    configure: (svc) => (svc.latest = () => json(null, 204)),
  });
  t.after(() => teardown(h));
  const status = () => h.gladys.fake.connectionStatus;
  assert.equal(h.svc.count(LATEST_PATH), 1);
  assert.equal(status().connected, false);
  assert.match(status().message.en, /the service returned no measurement for these locations/);
  assert.match(status().message.fr, /le service n'a renvoyé aucune mesure/);
  h.svc.latest = (codes) =>
    json(answer([series({ code: codes[0], points: [[h.clock.now() - 20 * MIN, 999999999]] })]));
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2);
  assert.equal(status().connected, false);
  assert.match(status().message.en, /returned no measurement/);
  // The feed is frozen: every read works and brings the same 5-hour-old value, for hours.
  const frozen = h.clock.now() - 5 * HOUR;
  h.svc.latest = (codes) =>
    json(answer([series({ code: codes[0], name: 'Hoek', points: [[frozen, 120]] })]));
  for (let i = 0; i < 40; i += 1) await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 42);
  assert.equal(status().connected, false);
  assert.match(
    status().message.en,
    /the latest measurement, of Hoek, dates from 2026-12-20 08:10 CET/,
  );
  assert.equal(lastOf(h, HVH, 'level'), undefined);
  h.svc.latest = (codes) => json(latestFor(codes, h.clock.now()));
  await advance(h, 10 * MIN);
  assert.equal(status().connected, true);
  assert.doesNotMatch(status().message.en, /No current water level/);
});

test('a 400 naming one unknown code at a time: tried again until the known ones are read', async (t) => {
  const unknown = ['nope', 'nada', 'niks'];
  const h = await setup({
    config: { locations: 'nope, nada, niks, hoekvanholland', forecasts: false },
    configure: (svc) => {
      svc.latest = (codes) => {
        const i = codes.findIndex((c) => unknown.includes(c));
        return i >= 0
          ? json({ [`locations[${i}]`]: `Locatie '${codes[i]}' niet gevonden.` }, 400)
          : json(latestFor(codes, Date.UTC(2026, 11, 20, 12, 0)));
      };
    },
  });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(LATEST_PATH), 4, 'three refusals, then the read, in the same round');
  assert.equal(lastOf(h, HVH, 'level'), 100);
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /Unknown location code\(s\), not read: nope, nada, niks/,
  );
});

test('a 5xx on the forecast of one location pauses only it: the others go on at once', async (t) => {
  const h = await setup({
    config: { locations: 'a, b, c' },
    configure: (svc) => {
      svc.forecast = (code) =>
        code === 'b'
          ? json({ error: 'down' }, 500)
          : json(forecastFor(code, Date.UTC(2026, 11, 20, 11, 50), 24));
    },
  });
  t.after(() => teardown(h));
  const calls = () => h.svc.calls.filter((c) => c.path === SERIES_PATH);
  assert.deepEqual(
    calls().map((c) => c.body.Locatie.Code),
    ['a', 'b', 'c'],
  );
  assert.ok(calls()[2].at - calls()[0].at <= 5_000, 'c read seconds after a, not 10 min');
  assert.equal(lastOf(h, 'c', 'forecast-1h'), 107);
  assert.equal(h.app.client.pausedUntil(), 0, 'the host is not paused');
  assert.doesNotMatch(h.gladys.fake.connectionStatus.message.en, /paused/);
  assert.match(h.gladys.fake.connectionStatus.message.en, /1 forecast\(s\) not read this time/);
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2, 'the levels go on');
  await advance(h, 48 * MIN);
  assert.equal(calls().length, 3);
  await advance(h, 3 * MIN);
  assert.deepEqual(
    calls().map((c) => c.body.Locatie.Code),
    ['a', 'b', 'c', 'b'],
    'b alone, after the hour of a failure',
  );
});

test('/data keeps only the configured locations', async (t) => {
  const fs = memFs();
  const h = await setup({ fs, config: { locations: 'hoekvanholland, nijmegen.waal' } });
  t.after(() => teardown(h));
  assert.equal(fs.state(STATE_PATH).readings.length, 2);
  await h.gladys.fake.configUpdated({ locations: 'hoekvanholland' });
  await settle(h);
  await advance(h, 10 * MIN);
  const saved = fs.state(STATE_PATH);
  assert.deepEqual(
    saved.readings.map((r) => r.code),
    [HVH],
  );
  assert.deepEqual(
    saved.forecasts.map(([code]) => code),
    [HVH],
  );
  assert.deepEqual(
    saved.forecastAt.map(([code]) => code),
    [HVH],
  );
  assert.deepEqual(saved.attempted, [HVH]);
  assert.deepEqual(
    saved.known.map(([code]) => code),
    [HVH],
  );
});

test('an older measurement than the one kept never replaces it', async (t) => {
  const h = await setup({ config: { forecasts: false } });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, HVH, 'level'), 100);
  // A later answer brings an older point (a lagging replica): ignored.
  const older = h.clock.now() - 30 * MIN;
  h.svc.latest = (codes) =>
    json(answer([series({ code: codes[0], name: 'Place hoekvanholland', points: [[older, 90]] })]));
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2);
  assert.equal(lastOf(h, HVH, 'level'), 100);
  assert.equal(lastOf(h, HVH, 'measured-at'), '2026-12-20 12:40 CET');
});

test('a location added after a failed read waits the full interval, not a minute', async (t) => {
  const h = await setup({ config: { forecasts: false } });
  t.after(() => teardown(h));
  // A refusal (400 without location names): no pause, but the read failed.
  h.svc.latest = () => json({ error: 'bad request' }, 400);
  await advance(h, 10 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2);
  await h.gladys.fake.configUpdated({
    locations: 'hoekvanholland, nijmegen.waal',
    forecasts: false,
  });
  await settle(h);
  await advance(h, 2 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2, 'not a minute after a failed read');
  await advance(h, 8 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 3);
});

test('several planes are separate features; the most recent series wins', async (t) => {
  const at = Date.UTC(2026, 11, 20, 11, 40);
  const h = await setup({
    config: { forecasts: false },
    configure: (svc) => {
      svc.latest = () =>
        json(
          answer([
            series({ code: HVH, points: [[at - 10 * MIN, 50]] }),
            series({ code: HVH, points: [[at, 55]] }),
            series({ code: HVH, plane: 'MSL', points: [[at, 40]] }),
            series({ code: HVH, plane: 'TAW', points: [[at, 30]] }),
            series({ code: HVH, plane: 'NAP', unit: 'm', points: [[at, 1]] }),
            series({ code: HVH, process: 'astronomisch', points: [[at, 999]] }),
          ]),
        );
    },
  });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, HVH, 'level'), 55);
  assert.equal(lastOf(h, HVH, 'level-msl'), 40);
  assert.equal(lastOf(h, HVH, 'level-taw'), 30, 'TAW on its own feature, never on NAP');
});

test('a location without forecast (204) is asked again only a day later', async (t) => {
  const h = await setup({ configure: (svc) => (svc.forecast = () => json(null, 204)) });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(SERIES_PATH), 1);
  assert.equal(lastOf(h, HVH, 'forecast-1h'), undefined);
  for (let i = 0; i < 12; i += 1) await advance(h, HOUR);
  assert.equal(h.svc.count(SERIES_PATH), 1);
  await advance(h, NO_FORECAST_RETRY - 12 * HOUR + MIN);
  assert.equal(h.svc.count(SERIES_PATH), 2);
  const ack = await h.gladys.fake.action('test_connection');
  assert.match(ack.data.message.en, /no forecast here/);
});

test('forecasts: one location failing does not stop the others; three network failures stop the round', async (t) => {
  const h = await setup({
    config: { locations: 'a, b, c, d, e' },
    configure: (svc) => {
      svc.forecast = (code) => {
        if (code === 'a') return json({ error: 'bad' }, 400);
        if (code === 'b') return json(forecastFor(code, Date.UTC(2026, 11, 20, 11, 50), 24));
        throw new TypeError('fetch failed');
      };
    },
  });
  t.after(() => teardown(h));
  const asked = h.svc.calls.filter((c) => c.path === SERIES_PATH).map((c) => c.body.Locatie.Code);
  assert.deepEqual(asked, ['a', 'b', 'c', 'd', 'e']);
  assert.equal(lastOf(h, 'b', 'forecast-1h'), 107);
  assert.match(h.gladys.fake.connectionStatus.message.en, /4 forecast\(s\) not read this time/);
  // Retried after an hour (not 6), never sooner.
  await advance(h, 59 * MIN);
  assert.equal(h.svc.count(SERIES_PATH), 5);
  h.svc.forecast = () => {
    throw new TypeError('fetch failed');
  };
  await advance(h, 2 * MIN);
  const again = h.svc.calls.filter((c) => c.path === SERIES_PATH).map((c) => c.body.Locatie.Code);
  assert.deepEqual(again.slice(5), ['a', 'c', 'd'], 'three failures in a row stop it');
  await advance(h, 30 * MIN);
  assert.equal(h.svc.count(SERIES_PATH), 8, 'e waits the hour too');
});

test('a forecast older than 12 hours is no longer published', async (t) => {
  const h = await setup({
    configure: (svc) =>
      (svc.forecast = (code) => json(forecastFor(code, Date.UTC(2026, 11, 20, 11, 50), 48))),
  });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, HVH, 'forecast-1h'), 107);
  h.svc.forecast = () => json({}, 500);
  const forecasts = () =>
    h.gladys.fake.states.filter((s) => s.device_feature_external_id.endsWith(':forecast-1h'))
      .length;
  for (let i = 0; i < 12 * 60; i += 1) await advance(h, MIN);
  const at12h = forecasts();
  await h.app.connect(() => h.gladys.getConfig());
  for (let i = 0; i < 60; i += 1) await advance(h, MIN);
  assert.equal(forecasts(), at12h, 'not even sent again by a reconnection');
  assert.equal(lastOf(h, HVH, 'level'), 100, 'the measured level goes on');
  // Retried once per hour at most (6 hours, then hourly after the failures).
  assert.ok(h.svc.count(SERIES_PATH) <= 9, `${h.svc.count(SERIES_PATH)} forecast calls in 13 h`);
});

test('a wrong container clock: the age of the data follows the server Date', async (t) => {
  const h = await setup({ wallShift: -5 * HOUR, config: { forecasts: false } });
  t.after(() => teardown(h));
  assert.equal(lastOf(h, HVH, 'level'), 100);
  assert.equal(h.gladys.fake.connectionStatus.connected, true);
});

test('names are resolved through the catalogue (read once a week), and the search lists codes', async (t) => {
  const h = await setup({ config: { locations: 'Hoek van Holland', forecasts: false } });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(CATALOGUE_PATH), 1);
  assert.deepEqual(h.svc.calls.find((c) => c.path === LATEST_PATH).body.LocatieLijst, [
    { Code: HVH },
  ]);
  const ack = await h.gladys.fake.action('search_locations', { query: 'waal' });
  assert.match(ack.data.message.en, /- nijmegen\.waal: Nijmegen, Waal \(with forecast\)/);
  assert.equal(h.svc.count(CATALOGUE_PATH), 1);
  const none = await h.gladys.fake.action('search_locations', { query: 'zzz' });
  assert.match(none.data.message.fr, /Aucun lieu ne correspond à « zzz »/);
});

test('an ambiguous or unknown name is shown, never guessed', async (t) => {
  const h = await setup({
    config: { locations: 'Lobith Bovenrijn, Atlantis Bay', forecasts: false },
    configure: (svc) =>
      (svc.catalogue = () =>
        json(
          catalogueOf([
            ['lobith.bovenrijn.haven', 'Lobith, Bovenrijn haven'],
            ['lobith.bovenrijn.tolkamer', 'Lobith, Bovenrijn tolkamer'],
          ]),
        )),
  });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(LATEST_PATH), 0);
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /Not found or ambiguous, use the location code: Lobith Bovenrijn, Atlantis Bay/,
  );
  assert.equal(h.gladys.fake.connectionStatus.connected, false);
});

test('the catalogue failing: retried after an hour, the codes read meanwhile', async (t) => {
  const h = await setup({
    config: { locations: 'hoekvanholland, Nijmegen Waal', forecasts: false },
    configure: (svc) => (svc.catalogue = () => json({}, 404)),
  });
  t.after(() => teardown(h));
  assert.equal(h.svc.count(LATEST_PATH), 1);
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /list of locations could not be read yet/,
  );
  await advance(h, 30 * MIN);
  assert.equal(h.svc.count(CATALOGUE_PATH), 1);
  await advance(h, 31 * MIN);
  assert.equal(h.svc.count(CATALOGUE_PATH), 2);
});

test('getConfig failing in connected: an error status, a spaced retry, then the start', async (t) => {
  const h = await setup({ created: false });
  t.after(() => teardown(h));
  const calls = h.svc.calls.length;
  const original = h.gladys.getConfig.bind(h.gladys);
  let fail = 1;
  h.gladys.getConfig = async () => {
    if (fail > 0) {
      fail -= 1;
      throw new Error('gladys down');
    }
    return original();
  };
  h.app.pause();
  await h.app.connect(() => h.gladys.getConfig());
  assert.equal(h.gladys.fake.connectionStatus.connected, false);
  assert.match(
    h.gladys.fake.connectionStatus.message.en,
    /configuration could not be read from Gladys/,
  );
  await advance(h, 59_000);
  assert.equal(h.app.interval, undefined);
  await advance(h, 2_000);
  assert.ok(h.app.interval !== undefined, 'started after the retry');
  assert.equal(h.gladys.fake.connectionStatus.connected, true);
  assert.equal(h.svc.calls.length, calls, 'the reconnection read nothing sooner');
});

test('a reconnection republishes status, Discovery and fresh values, without reading', async (t) => {
  const h = await setup();
  t.after(() => teardown(h));
  const calls = h.svc.calls.length;
  const states = h.gladys.fake.states.length;
  const statuses = h.gladys.fake.connectionStatuses.length;
  await advance(h, 3 * MIN);
  await h.app.connect(() => h.gladys.getConfig());
  await settle(h);
  assert.equal(h.svc.calls.length, calls);
  assert.ok(h.gladys.fake.states.length > states, 'values sent again');
  assert.ok(h.gladys.fake.connectionStatuses.length > statuses, 'status sent again');
});

test('a configuration change: a new location read a minute after the last read, not sooner', async (t) => {
  const h = await setup({ config: { forecasts: false } });
  t.after(() => teardown(h));
  await advance(h, 20_000);
  await h.gladys.fake.configUpdated({
    locations: 'hoekvanholland, nijmegen.waal',
    forecasts: false,
  });
  await settle(h);
  assert.equal(h.svc.count(LATEST_PATH), 1);
  await advance(h, 60_000);
  assert.equal(h.svc.count(LATEST_PATH), 2);
  await advance(h, 5 * MIN);
  assert.equal(h.svc.count(LATEST_PATH), 2);
});

test('no location: a clear status, no call', async (t) => {
  const h = await setup({ config: { locations: '' } });
  t.after(() => teardown(h));
  assert.equal(h.svc.calls.length, 0);
  assert.match(h.gladys.fake.connectionStatus.message.en, /No location chosen/);
});

test('after stop: no timer fires a request', async (t) => {
  const h = await setup();
  t.after(() => h.svc.restore());
  await h.app.stop();
  const calls = h.svc.calls.length;
  await h.clock.advance(FORECAST_INTERVAL * 2);
  assert.equal(h.svc.calls.length, calls);
  assert.equal(h.clock.pending, 0, 'no timer left');
});
