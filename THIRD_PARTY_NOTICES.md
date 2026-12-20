# Third-party notices

This integration is licensed under the Apache License 2.0 (see `LICENSE`).
It ports no third-party code. It reads public data, credited below.

## Rijkswaterstaat, WaterWebservices

The water levels (measured and forecast) and the list of locations come from
the WaterWebservices 2.0 of Rijkswaterstaat
(`https://ddapi20-waterwebservices.rijkswaterstaat.nl`), open to anyone
without a key, documented on
<https://rijkswaterstaatdata.nl/ondersteuning-extern/waterwebservices/>.

- **Licence of the data**: the WaterWebservices page of Rijkswaterstaat
  states (in Dutch, read on 2026-12-20) that the Creative Commons zero
  declaration (**CC0**, <https://creativecommons.org/publicdomain/zero/1.0/>)
  applies to the content of the WaterWebservices, so reuse is allowed unless a
  part states a copyright exception (none is stated for the water levels). The
  dataset "Waterinfo Rijkswateren" is also listed on data.overheid.nl under the
  **Public Domain Mark 1.0**
  (<https://creativecommons.org/publicdomain/mark/1.0/>). No attribution is
  required; the integration names its source anyway, in the status, the test
  button, the documentation and the README: "Source: Rijkswaterstaat,
  WaterWebservices (CC0)".
- **Fair use**: Rijkswaterstaat may limit unreasonable use. The integration
  reads the measurements once per interval (10 minutes at least, the step of
  the measurements), each forecast once per 6 hours (the step of the
  forecasts), the list of locations once a week at most, and pauses every call
  after a 429 or a 5xx. It names itself in its User-Agent.
- **No warranty**: Rijkswaterstaat gives no guarantee on the data; neither
  does this integration. It is not a warning system.
- **Names and marks**: "Rijkswaterstaat", "Waterinfo" and the logo of the
  Dutch State (Rijkshuisstijl) are or may be protected names or marks. No
  licence grants their use (CC0 covers the data, not names or marks): this integration shows no logo, its name, its
  devices and its features carry no such name, and it is **an unofficial
  integration, not affiliated with, nor endorsed by, Rijkswaterstaat or the
  Dutch State**. The name appears only to credit the source.
- No answer of the service is redistributed: the test fixtures are synthetic,
  built in `test/helpers/rws.js` with the shape of the real answers.

## gladys-testkit

`test/kit/clock.mjs`, `test/kit/http.mjs` and `test/kit/util.mjs` are copied
from gladys-testkit (Apache License 2.0), the shared test bench of these
integrations. They are test files, not part of the image.
