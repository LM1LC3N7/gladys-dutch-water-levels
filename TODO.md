# TODO

## Before announcing

- [ ] Run it in a real Gladys 5.3+: the devices of the Discovery tab, their
      values, the status, both buttons. Never done yet.
- [ ] Check the CI (Docker build, Node 22 and 24), then run the store
      validator once the image is published (at milestone 1 its only error is
      `docker_image` not yet pullable from GHCR).
- [ ] Turn on "Private vulnerability reporting" (SECURITY.md points there).
- [ ] Add the `gladys-assistant-integration` topic to publish in the store.

## To confirm

- [ ] The forecasts are said to be computed "every 6 hours" (Rijkswaterstaat
      page, 2026-12-20), without the hours of the runs: a forecast read just
      before a run is up to 6 hours late. If the runs are found to be at fixed
      hours, align the reads on them.
- [ ] No rate limit is published ("fair use"); 429 and Retry-After are
      handled anyway, 5xx pause too.
- [ ] Some river locations have a shorter forecast (nijmegen.waal: about
      29 hours on 2026-12-20): "Highest forecast, 48 h" is then the highest
      until the end of the forecast (said in the docs).
- [ ] A location with two forecast series for the same instant: the first
      series wins (never seen on 2026-12-20).

## Ideas

- Scene triggers ("level above a value") as gladys-swiss-hydro has; the device
  trigger of Gladys on the level feature covers it today.
- The astronomical tide (`ProcesType: astronomisch`) and the high/low water
  times (`Groepering GETETBRKD2`).

## Decisions

- **Version 0.1.0 set by hand** in `package.json`, `package-lock.json`, the
  manifest and the `docker_image` tag
  (`ghcr.io/lm1lc3n7/gladys-dutch-water-levels:0.1.0`). The User-Agent reads
  the version from `package.json`; no test writes a version.
- **API: WaterWebservices 2.0** (`ddapi20-waterwebservices.rijkswaterstaat.nl`,
  POST JSON, lower-case location codes), checked live on 2026-12-20: the
  catalogue (200, 1.6 MB), the latest measurements (200), a forecast (200, 288
  points), no data (204), an unknown code (400 naming `locations[i]`). Built
  from the 2.0 documentation page, not from the examples of the old API.
- **Terms**: no key, no registration, public access stated by Rijkswaterstaat
  (optional `X-API-KEY` header to identify an application: not sent, nothing
  to identify beyond the User-Agent); dataset "Waterinfo Rijkswateren" under
  the Public Domain Mark 1.0 (data.overheid.nl, modified 2026-08-05). The
  source is still credited (status, test button, docs, README, notices).
- **No logo**: the only logo is the one of the Dutch State (Rijkshuisstijl),
  for which no licence grants any right. The cover is a generic drawing (a
  tide gauge and waves); the store name ("Dutch Water Levels"), the device
  names (`Water level – <location>`) and the feature names carry no brand of
  the State (a test checks it); the mark notice is in README, docs/en.md,
  docs/fr.md and THIRD_PARTY_NOTICES.md. Repository name kept.
- **Categories**: `environment` only; `countries: ["NL"]` with
  `gladys_version: ">=5.3.0"`. No `keywords`.
- **One feature per reference plane** (`level` NAP, `level-msl`,
  `level-local`, `level-taw`): a level against MSL is never published on the
  NAP feature. Unit `cm` (the unit of the service, listed by the core for
  `level-sensor`), type `liquid-depth` like gladys-swiss-hydro.
- **External ids**: `location:<code with dots as dashes>` (the fiche forbids
  dots in ids; codes never hold a dash, so the mapping is one to one).
- **Pacing on the monotonic clock**, with a slack of 5 s (a tick fires a few
  µs before the instant a read was made at; without it every period was one
  tick late). Measurements once per interval (10-60 min, default 10, the
  measurement step); forecasts once per 6 hours per location (the forecast
  step), an hour after a failure, a day after a 204; catalogue once a week, an
  hour after a failure, only with a name configured or the search button. The
  test button reads only what is due.
- **Attempt written before the call**: the instant of each attempt (and
  `lastFailed: true` until it succeeds) is saved to /data before the call. A
  failed save does not block the read (a read of open data harms nothing); an
  unreadable /data makes the first read wait a full interval.
- **One pause for the host** after 429 or 5xx: Retry-After (seconds, or an
  HTTP date read against the server's `Date`) bounded to 1 min..6 h, else
  10 min doubling to 6 h; any other answer lifts it. A forecast round stops on
  it; three network failures in a row stop the round and the locations left
  wait the hour of a failure (no call each at the next ticks).
- **Unknown code**: the service refuses the whole batch (400) naming the bad
  indexes; they are kept aside for this configuration and the call is made
  once more without them, in the same round. A 400 that names nothing else is
  a refusal (`http`), not "unknown".
- **Freshness**: a measurement older than 3 h, or ahead of the source clock
  by more than 15 min, is not published; a forecast read more than 12 h ago is
  not published. The source clock is the container clock corrected by the
  `Date` of the last answer (bounded to 7 days).
- **/data** (FileStore of gladys-uk-transport): unreadable (EACCES, EIO,
  EISDIR, a hung read) is not empty, never written over, read again every
  10 s; corrupt or over 1 MB: the same, then moved aside after 24 h; every I/O
  bounded to 2 s; the content is checked (codes, numbers, instants in the
  future brought back to now, pauses capped at 6 h).
- **Left out of 0.1.0**: scene triggers (see Ideas).
- **`.github/workflows` untouched** (template).
