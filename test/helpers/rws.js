// -----------------------------------------------------------------------------
// A fake WaterWebservices 2.0, behind the fetch of src/http.js: synthetic
// answers shaped like the real ones (checked on 2026-12-20), never a copy of
// a real answer. Every call is recorded; an unexpected one fails loudly.
// -----------------------------------------------------------------------------

import { setFetch } from '../../src/http.js';
import { CATALOGUE_PATH, LATEST_PATH, SERIES_PATH } from '../../src/constants.js';

setFetch(async (url) => {
  throw new Error(`Network call without a fake service in a test: ${url}`);
});

/** An instant as the service writes it: Dutch winter time, "+01:00". */
export const iso = (ms) => new Date(ms + 3_600_000).toISOString().replace('Z', '+01:00');

/** A Response with a JSON body (or an empty 204). */
export const json = (body, status = 200, headers = {}) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

/**
 * One series (WaarnemingenLijst entry). points: [[time, value, quality?]].
 * plane: NAP, MSL, PLAATSLR, TAW. process: meting, verwachting.
 */
export function series({
  code,
  name = code,
  plane = 'NAP',
  process = 'meting',
  unit = 'cm',
  quantity = 'WATHTE',
  points,
}) {
  return {
    AquoMetadata: {
      Compartiment: { Code: 'OW', Omschrijving: 'Oppervlaktewater' },
      Eenheid: { Code: unit, Omschrijving: unit },
      Grootheid: { Code: quantity, Omschrijving: 'Waterhoogte' },
      Hoedanigheid: { Code: plane, Omschrijving: plane },
      ProcesType: process,
    },
    Locatie: { Code: code, Naam: name, Coordinatenstelsel: 'ETRS89', Lat: 52, Lon: 4 },
    MetingenLijst: points.map(([time, value, quality = '00']) => ({
      Meetwaarde: { Waarde_Numeriek: value, Waarde_Alfanumeriek: String(value) },
      Tijdstip: typeof time === 'string' ? time : iso(time),
      WaarnemingMetadata: { Kwaliteitswaardecode: quality, Statuswaarde: 'Ongecontroleerd' },
    })),
  };
}

export const answer = (list) => ({ Succesvol: true, WaarnemingenLijst: list });

/** The latest answer for codes: one fresh NAP point each (value from `levels`, default 100). */
export function latestFor(codes, at, levels = {}) {
  return answer(
    codes.flatMap((code) => [
      series({ code, name: `Place ${code}`, points: [[at - 20 * 60_000, levels[code] ?? 100]] }),
      // A historic series of the same location, as the real service sends.
      series({ code, name: `Place ${code}`, points: [[Date.UTC(1993, 8, 6), -70]] }),
    ]),
  );
}

/** A forecast series every 10 minutes from `from` for `hours` hours: value(t) for each. */
export function forecastFor(code, from, hours, value = (i) => 100 + i) {
  const points = Array.from({ length: hours * 6 }, (_, i) => [from + i * 600_000, value(i)]);
  return answer([series({ code, process: 'verwachting', points })]);
}

/** A small catalogue: [code, name, { level = true, forecast = false }]. */
export function catalogueOf(entries) {
  const locations = entries.map(([code, name], i) => ({
    Locatie_MessageID: 1000 + i,
    Code: code,
    Naam: name,
    Coordinatenstelsel: 'ETRS89',
  }));
  const meta = [
    {
      AquoMetadata_MessageID: 1,
      Compartiment: { Code: 'OW' },
      Grootheid: { Code: 'WATHTE' },
      ProcesType: 'meting',
    },
    {
      AquoMetadata_MessageID: 2,
      Compartiment: { Code: 'OW' },
      Grootheid: { Code: 'WATHTE' },
      ProcesType: 'verwachting',
    },
    {
      AquoMetadata_MessageID: 3,
      Compartiment: { Code: 'OW' },
      Grootheid: { Code: 'T' },
      ProcesType: 'meting',
    },
  ];
  const links = entries.flatMap(([, , opts = {}], i) => [
    ...(opts.level === false ? [] : [{ AquoMetaData_MessageID: 1, Locatie_MessageID: 1000 + i }]),
    ...(opts.forecast ? [{ AquoMetaData_MessageID: 2, Locatie_MessageID: 1000 + i }] : []),
    { AquoMetaData_MessageID: 3, Locatie_MessageID: 1000 + i },
  ]);
  return {
    Succesvol: true,
    AquoMetadataLijst: meta,
    AquoMetadataLocatieLijst: links,
    LocatieLijst: locations,
  };
}

/**
 * Install the fake service. `svc.latest(codes, call)`, `svc.forecast(code,
 * call)`, `svc.catalogue(call)` return a Response (defaults: fresh values,
 * a 24-hour forecast, a two-entry catalogue); `svc.calls` records
 * { path, body, headers }. `now()` dates the default answers.
 */
export function installService(now) {
  const svc = {
    calls: [],
    latest: (codes) => json(latestFor(codes, now()), 200, { date: new Date(now()).toUTCString() }),
    forecast: (code) => json(forecastFor(code, now() - 600_000, 24)),
    catalogue: () =>
      json(
        catalogueOf([
          ['hoekvanholland', 'Hoek van Holland', { forecast: true }],
          ['nijmegen.waal', 'Nijmegen, Waal', { forecast: true }],
        ]),
      ),
    count: (path) => svc.calls.filter((c) => c.path === path).length,
    restore: undefined,
  };
  const previous = setFetch(async (url, init = {}) => {
    const path = new URL(url).pathname;
    const body = JSON.parse(init.body);
    const call = { path, body, headers: init.headers, at: now() };
    svc.calls.push(call);
    if (path === LATEST_PATH)
      return svc.latest(
        body.LocatieLijst.map((l) => l.Code),
        call,
      );
    if (path === SERIES_PATH) return svc.forecast(body.Locatie.Code, call);
    if (path === CATALOGUE_PATH) return svc.catalogue(call);
    throw new Error(`Unexpected path in a test: ${path}`);
  });
  svc.restore = () => setFetch(previous);
  return svc;
}

export { CATALOGUE_PATH, LATEST_PATH, SERIES_PATH };
