// -----------------------------------------------------------------------------
// The only place that talks HTTP: `fetch` with a timeout, a User-Agent that
// names the integration, no redirection followed and a bounded body (the
// announced length first, then the bytes read, whatever the Content-Type).
// The tests replace it with `setFetch()` or point it at a local fake server
// with `setOrigin()`. No error message built here carries more than the host.
// -----------------------------------------------------------------------------

import { API_ORIGIN, HTTP_TIMEOUT, MAX_ERROR_BODY, USER_AGENT } from './constants.js';

let fetchImpl = (...args) => globalThis.fetch(...args);
let origin = API_ORIGIN;

/** Replace the fetch implementation (tests only). Returns the previous one. */
export function setFetch(impl) {
  const previous = fetchImpl;
  fetchImpl = impl;
  return previous;
}

/** Replace the origin of the service (tests only: a fake server). Returns the previous one. */
export function setOrigin(value) {
  const previous = origin;
  origin = value;
  return previous;
}

/**
 * Retry-After: seconds, or an HTTP date read against the server's own `Date`
 * header (the container clock may be wrong); undefined when unreadable.
 */
export function retryAfterMs(header, serverDate, localNow) {
  if (header === null || header === undefined || String(header).trim() === '') {
    return undefined;
  }
  const text = String(header).trim();
  if (/^[0-9]{1,9}$/.test(text)) {
    return Number(text) * 1000;
  }
  // An HTTP date ("Sun, 20 Dec 2026 12:05:00 GMT"), nothing looser.
  const date = /^[A-Za-z]{3}, [0-9]{2} [A-Za-z]{3} [0-9]{4} [0-9:]{8} GMT$/.test(text)
    ? Date.parse(text)
    : NaN;
  if (!Number.isFinite(date)) {
    return undefined;
  }
  const reference = Number.isFinite(serverDate) ? serverDate : localNow;
  return Math.max(0, date - reference);
}

/** The network failed (DNS, timeout, a body too large...): the host only. */
export class NetworkError extends Error {
  constructor(reason) {
    super(`network ${reason}`);
    this.name = 'NetworkError';
    this.reason = reason;
  }
}

const reasonOf = (err) =>
  err?.name === 'TimeoutError' || err?.name === 'AbortError'
    ? 'timeout'
    : String(err?.cause?.code ?? 'failed')
        .replace(/[^A-Za-z0-9_ -]/g, '')
        .slice(0, 40);

/** Read at most `maxBytes` of the body; past it, the read stops and fails. */
async function readBounded(response, maxBytes) {
  const announced = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(announced) && announced > maxBytes) {
    await response.body?.cancel?.().catch(() => {});
    throw new NetworkError('answer too large');
  }
  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text) > maxBytes) {
      throw new NetworkError('answer too large');
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new NetworkError('answer too large');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
}

/**
 * POST a JSON body to a path of the service and read the answer. Never
 * throws on an HTTP status: resolves `{ status, body, retryAfterMs,
 * serverDate }`, `body` the parsed JSON (undefined when empty or not JSON).
 * The body of an error answer is read too (64 KB at most), whatever its
 * Content-Type. Throws a NetworkError when the request or the read fails.
 */
export async function postJson(path, payload, { maxBytes, wallNow = Date.now } = {}) {
  let response;
  let text;
  try {
    response = await fetchImpl(`${origin}${path}`, {
      method: 'POST',
      headers: {
        'User-Agent': USER_AGENT,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
    });
    const ok = response.status >= 200 && response.status < 300;
    text = await readBounded(response, ok ? maxBytes : MAX_ERROR_BODY);
  } catch (err) {
    throw err instanceof NetworkError ? err : new NetworkError(reasonOf(err));
  }
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  const dateHeader = response.headers?.get?.('date');
  const serverDate = dateHeader ? Date.parse(dateHeader) : NaN;
  return {
    status: response.status,
    body: parsed,
    serverDate: Number.isFinite(serverDate) ? serverDate : NaN,
    retryAfterMs: retryAfterMs(response.headers?.get?.('retry-after'), serverDate, wallNow()),
  };
}
