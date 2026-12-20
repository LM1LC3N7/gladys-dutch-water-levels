// -----------------------------------------------------------------------------
// HTTP and the client, against a real local server (test/kit/http.mjs): the
// bounded body, the error body, Retry-After, no redirection, the pause.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { httpServer, reply } from './kit/http.mjs';
import { testClock } from './kit/clock.mjs';
import { setFetch, setOrigin, postJson, retryAfterMs } from '../src/http.js';
import { RwsClient, RwsError, unknownIndexes } from '../src/client.js';
import {
  LATEST_PATH,
  MAX_LATEST_BODY,
  PAUSE_MAX,
  PAUSE_MIN,
  SERIES_PATH,
  USER_AGENT,
} from '../src/constants.js';

/** A real fetch to a local server for the duration of a test. */
async function serve(t, options) {
  const srv = await httpServer(options);
  const previousFetch = setFetch((...args) => globalThis.fetch(...args));
  const previousOrigin = setOrigin(srv.url);
  t.after(async () => {
    setFetch(previousFetch);
    setOrigin(previousOrigin);
    await srv.close();
  });
  return srv;
}

const ok = { Succesvol: true, WaarnemingenLijst: [] };

test('a POST with JSON, the User-Agent of the module, no redirection followed', async (t) => {
  const srv = await serve(t, {
    routes: {
      [`POST ${LATEST_PATH}`]: ok,
      // A redirection to a route of the same server that answers: followed, the
      // call would succeed.
      [`POST ${SERIES_PATH}`]: reply(307, '', { location: LATEST_PATH }),
    },
  });
  const answer = await postJson(LATEST_PATH, { a: 1 }, { maxBytes: 1000 });
  assert.equal(answer.status, 200);
  assert.deepEqual(srv.requests[0].json, { a: 1 });
  assert.equal(srv.requests[0].headers['user-agent'], USER_AGENT);
  assert.equal(srv.requests[0].headers['content-type'], 'application/json');
  await assert.rejects(postJson(SERIES_PATH, {}, { maxBytes: 1000 }), { name: 'NetworkError' });
  assert.deepEqual(
    srv.requests.map((r) => r.path),
    [LATEST_PATH, SERIES_PATH],
    'the redirection is not followed',
  );
});

test('a body past its bound is cut: announced, or streamed without a length', async (t) => {
  const big = { Succesvol: true, WaarnemingenLijst: [], pad: 'x'.repeat(5000) };
  await serve(t, {
    routes: {
      [`POST ${LATEST_PATH}`]: big,
      [`POST ${SERIES_PATH}`]: (r, s) => {
        s.bigBody = 0;
        return reply(200, JSON.stringify(big), { 'transfer-encoding': 'chunked' });
      },
    },
  });
  await assert.rejects(postJson(LATEST_PATH, {}, { maxBytes: 1000 }), /answer too large/);
  await assert.rejects(postJson(SERIES_PATH, {}, { maxBytes: 1000 }), /answer too large/);
  assert.ok(MAX_LATEST_BODY >= 1024 * 1024);
});

test('a body announced past its bound is refused before it is read', async (t) => {
  await serve(t, {
    routes: {
      [`POST ${LATEST_PATH}`]: reply(200, '{"Succesvol":true}', { 'content-length': '5000' }),
    },
  });
  await assert.rejects(postJson(LATEST_PATH, {}, { maxBytes: 1000 }), /answer too large/);
});

test('the body of an error is read whatever its Content-Type, and bounded', async (t) => {
  await serve(t, {
    routes: {
      [`POST ${LATEST_PATH}`]: reply(400, JSON.stringify({ 'locations[0]': 'niet gevonden' }), {
        'content-type': 'text/html',
      }),
      [`POST ${SERIES_PATH}`]: reply(500, 'x'.repeat(200 * 1024)),
    },
  });
  const answer = await postJson(LATEST_PATH, {}, { maxBytes: 10 });
  assert.equal(answer.status, 400);
  assert.deepEqual(answer.body, { 'locations[0]': 'niet gevonden' });
  await assert.rejects(postJson(SERIES_PATH, {}, { maxBytes: 10 }), /answer too large/);
});

test('Retry-After: seconds, or a date read against the server Date', () => {
  const server = Date.UTC(2026, 11, 20, 12, 0);
  assert.equal(retryAfterMs('120', server, 0), 120_000);
  assert.equal(retryAfterMs('Sun, 20 Dec 2026 12:05:00 GMT', server, server - 3_600_000), 300_000);
  assert.equal(retryAfterMs('Sun, 20 Dec 2026 12:05:00 GMT', NaN, server), 300_000);
  assert.equal(retryAfterMs('soon', server, server), undefined);
  assert.equal(retryAfterMs('-5', server, server), undefined);
  assert.equal(retryAfterMs('', server, server), undefined);
});

test('the 400 of unknown codes is read; anything else is not', () => {
  assert.deepEqual(unknownIndexes({ 'locations[2]': 'x', 'locations[0]': 'y' }, 3), [2, 0]);
  assert.equal(unknownIndexes({ 'locations[3]': 'x' }, 3), null);
  assert.equal(unknownIndexes({ Begindatumtijd: 'x' }, 3), null);
  assert.equal(unknownIndexes([], 3), null);
  assert.equal(unknownIndexes(undefined, 3), null);
});

test('the pause: 429 and 5xx, Retry-After within 1 min..6 h, doubling without it, lifted by an answer', async (t) => {
  const srv = await serve(t, { routes: {} });
  const clock = testClock();
  let changes = 0;
  const client = new RwsClient({
    monotonic: clock.monotonic,
    wallNow: clock.now,
    onChange: () => changes++,
  });
  const route = (status, headers = {}) =>
    (srv.routes[`POST ${LATEST_PATH}`] = reply(status, '{}', headers));
  route(429, { 'retry-after': '1' });
  await assert.rejects(client.latest(['a']), (e) => e instanceof RwsError && e.kind === 'limited');
  assert.ok(Math.abs(client.pause.until - clock.monotonic() - PAUSE_MIN) < 10, 'at least a minute');
  await assert.rejects(client.latest(['a']), /paused/);
  assert.equal(srv.requests.length, 1, 'no call during the pause');
  await clock.advance(PAUSE_MIN);
  route(503);
  await assert.rejects(client.latest(['a']), (e) => e.kind === 'server');
  assert.equal(client.pause.streak, 2);
  assert.ok(Math.abs(client.pause.until - clock.monotonic() - 20 * 60_000) < 10, 'doubles');
  await clock.advance(20 * 60_000);
  route(429, { 'retry-after': String(48 * 3600) });
  await assert.rejects(client.latest(['a']));
  assert.ok(client.pause.until - clock.monotonic() <= PAUSE_MAX, 'never past 6 h');
  await clock.advance(PAUSE_MAX);
  srv.routes[`POST ${LATEST_PATH}`] = ok;
  await client.latest(['a']);
  assert.equal(client.pause, null);
  assert.equal(changes, 4);
});

test('an answer that is not the expected JSON, or not successful, is an unexpected answer', async (t) => {
  const srv = await serve(t, { routes: {} });
  const client = new RwsClient({ monotonic: () => performance.now() });
  for (const body of [
    '<html>',
    '{"Succesvol":false,"WaarnemingenLijst":[]}',
    '{"Succesvol":true}',
    '',
  ]) {
    srv.routes[`POST ${LATEST_PATH}`] = reply(200, body, { 'content-type': 'application/json' });
    await assert.rejects(client.latest(['a']), (e) => e.kind === 'answer', body);
  }
  srv.routes[`POST ${LATEST_PATH}`] = reply(204, '');
  assert.equal((await client.latest(['a'])).body, null);
  srv.routes[`POST ${LATEST_PATH}`] = reply(403, 'no');
  await assert.rejects(client.latest(['a']), (e) => e.kind === 'http');
});
