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
- **Licence wording (review r1, M8)**: the WaterWebservices page
  (`rijkswaterstaatdata.nl/ondersteuning-extern/waterwebservices/`, read again
  on 2026-12-20) says "Op de inhoud van de WaterWebservices is de Creative
  Commons zero verklaring (CC0) van toepassing", reuse allowed unless a part
  states a copyright exception. Both are cited: CC0 for the service (the
  status says "WaterWebservices (CC0)"), Public Domain Mark 1.0 for the
  data.overheid.nl dataset. Marks: "are or may be protected" (no trademark
  page read), never "belong to"; CC0 covers the data, not names or marks.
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
- **One pause for the host** after 429 or 5xx (except a 5xx on a forecast,
  below): Retry-After (seconds, or an
  HTTP date read against the server's `Date`) bounded to 1 min..6 h, else
  10 min doubling to 6 h; any other answer lifts it. A forecast round stops on
  it; three network failures in a row stop the round and the locations left
  wait the hour of a failure (no call each at the next ticks).
- **Unknown code**: the service refuses the whole batch (400) naming the bad
  indexes; they are kept aside for this configuration and the call is made
  once more without them, in the same round. A 400 that names nothing else is
  a refusal (`http`), not "unknown".
- **Freshness**: a measurement older than 2 h (fiche § 4; review r1, I1: the
  real measurements arrive 23 to 70 min late, so 2 h leaves 50 min), or ahead of the source clock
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
- **Connected (review r1, I2)**: the status is connected only while at least
  one configured location has a current level (`fresh > 0`), whatever the
  success of the reads: a frozen feed, a 204 or only missing values for
  hours are "not connected". When no location is current the status says why:
  the date and the location of the latest measurement kept, else "the service
  returned no measurement", else "no measurement read yet". A /data
  unreadable at start (first read an interval later) is not connected either.
- **Quality codes (review r1, M1)**: the WaterWebservices page says that
  Waterinfo shows only the codes `["00","10","20","25","30","40"]` and that
  `99` is a gap value; the Aquo list it links
  (`aquo_kwaliteitsoordeelcodes.xlsx`, read on 2026-12-20): 00 normal, 10
  interpolated in space, 20 in time, 25 in space and time, 50 not plausible,
  90 deviating value approved after validation, 99 gap (30 and 40 are not in
  that list, but Waterinfo shows them). The integration publishes exactly the
  Waterinfo list (`PUBLISHED_QUALITY`); any other code, or none, is left out,
  and the number left out is logged when it changes (the answer also carries
  old series, so it is not a warning).
- **Unknown codes named one at a time (review r1, M2)**: the call is made
  again while a 400 names unknown codes, at most once per code plus one (each
  try removes at least one code). The real service names them all at once.
- **A 5xx on a forecast (review r1, M3)**: pauses that location only (its
  forecast waits the hour of a failure), never the host: the levels and the
  other forecasts go on. A 429 still pauses the host (a rate limit is the
  host's). Three 5xx or network failures in a row still stop the round.
- **Forecast-only locations (review r1, M4)**: about 30 catalogue locations
  have a forecast and no measurement; they are not offered (said in Limits).
- **"Highest forecast, 48 h" (review r1, M5)**: name kept (the horizon asked
  is 48 h); the docs say it reaches only about 42 h just before the next 6-hour
  read (about 36 h after a failure), and to the end of a shorter forecast.
- **/data pruned (review r1, M6)**: each save drops the readings, forecasts,
  attempts and known features of locations no longer configured, once the
  configuration is known and every name is resolved (a name waiting for the
  catalogue keeps its data).
- **Mutants (review r1, M7)**: tests added for TAW, an older reading,
  the gap after a failed read, an unknown code never sent again, a
  redirection to a live route, a date ahead in `isFresh`. Removing
  `OLDEST_BELIEVED` is an equivalent mutant: a date before 2000 is older than
  2 hours, so the freshness drops it anyway; kept as a cheap first filter of
  the historic series.

## Next patch

Next patch: r2 minors N1-N6 (unknown codes forgotten after 24 h and applied at once, tests for 3 survivors, manifest says CC0, one-word names, redundant status).
