# gladys-dutch-water-levels

A [Gladys Assistant](https://gladysassistant.com) external integration: the
measured water level (cm against NAP, or the reference plane of the location)
and its date, and where one exists the forecast level in 1 hour and the
highest forecast of the next 48 hours, for up to 20 locations of the
Netherlands, from the open WaterWebservices 2.0 of Rijkswaterstaat.

**Never tested against the real service by a Gladys installation yet.** Not
a warning system. **Unofficial integration, not affiliated with, nor endorsed
by, Rijkswaterstaat or the Dutch State.** Source: Rijkswaterstaat,
WaterWebservices (CC0, as Rijkswaterstaat states for the content of the
WaterWebservices; dataset "Waterinfo Rijkswateren" under the Public Domain
Mark 1.0 on data.overheid.nl). "Rijkswaterstaat", "Waterinfo" and the logo of
the Dutch State are or may be protected names or marks: no logo is used, and
the name only credits the source.

User guide: [English](docs/en.md) · [Français](docs/fr.md).

## How it works

```
index.js            the SDK, the /data store and the app, wired by src/wiring.js
src/wiring.js       the SDK handlers (Discovery, buttons, config, connection)
src/app.js          what is due, the reads, the devices and states, the status, the buttons
src/client.js       the three calls (catalogue, latest, forecast) and the 429/5xx pause
src/http.js         fetch: timeout, User-Agent, no redirection, bounded body
src/model.js        answers -> readings, forecasts, catalogue; Gladys devices and states
src/store.js        /data: an unreliable file handled safely, its content checked
src/config.js       the configuration, normalized
src/i18n.js         the status and button texts (en, fr)
src/constants.js    endpoints, pacing, bounds, the keys (forever)
```

- One `OphalenLaatsteWaarnemingen` call per interval (10 minutes at least)
  reads all the locations; one `OphalenWaarnemingen` call per location every
  6 hours reads its forecast; `OphalenCatalogus` (1.6 MB) is read only for the
  names and the search, once a week at most.
- Every wait runs on the monotonic clock; the instants of the last attempts
  and the pause are written to `/data` before each call, so a restart does
  not read sooner (an unreadable `/data` makes the first read wait an interval). The age of the data is read on the server's `Date`.
- A value older than 2 hours (measurement) or 12 hours (forecast), a missing
  value (`999999999`, quality `99`), a quality code Waterinfo does not show
  (only `00`, `10`, `20`, `25`, `30`, `40` are published) or a text is
  unknown, never 0. The status is "connected" only while a location has a
  current level.

## Development

```bash
npm install
npm test                                        # node --test, no network
npm run lint && npm run format:check
npm audit --omit=dev
npm run cover                                   # draws cover.png (no dependency)
npm run mutants                                 # mutation check of the guards (use memcap)
npx github:GladysAssistant/integration-store .  # store admission checks
```

The fixtures are synthetic (`test/helpers/rws.js`), shaped like the answers
of the service seen on 2026-12-20: no answer of the service is redistributed.
`test/kit/` is copied from gladys-testkit (fake HTTP server, virtual and real
clocks).

## Releasing

**Actions → Release → Run workflow** (patch / minor / major): bumps the
version in `package.json`, the lock and the manifest, rolls `CHANGELOG.md`,
tags, builds the multi-arch image to GHCR and publishes the GitHub Release.

A hand-pushed tag (`git tag v0.1.0 && git push --tags`) builds the same image
and Release, but touches no file: bump `version` in `package.json`, the lock
and the manifest (with its `docker_image` tag) and commit **before** tagging.

## Credits

- Data: [Rijkswaterstaat WaterWebservices](https://rijkswaterstaatdata.nl/ondersteuning-extern/waterwebservices/),
  CC0 (dataset "Waterinfo Rijkswateren": Public Domain Mark 1.0). Unofficial
  integration, not affiliated with Rijkswaterstaat. See
  [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## License

Apache-2.0 ([LICENSE](LICENSE)).
