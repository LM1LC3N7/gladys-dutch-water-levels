# Dutch Water Levels

> **Never tested against the real service by a Gladys installation yet.** The
> calls were checked by hand against the WaterWebservices 2.0 on 2026-12-20;
> the integration itself has only run against a fake service in its tests.
> Feedback is welcome on the Gladys forum.

**Not a warning system.** Follow the official water and flood messages of the
Dutch authorities. This is an unofficial integration, not affiliated with, nor
endorsed by, Rijkswaterstaat or the Dutch State.

Source of the data: **Rijkswaterstaat, WaterWebservices** (public domain,
Public Domain Mark 1.0). "Rijkswaterstaat" and "Waterinfo" are names of the
State of the Netherlands, used here only to credit the source.

## What it does

For each location you choose (a tide gauge on the coast, a river gauge, a
lock...), the integration brings into Gladys:

| Feature                                                 | Unit | What it is                                                                                                                       |
| ------------------------------------------------------- | ---- | -------------------------------------------------------------------------------------------------------------------------------- |
| Water level (cm NAP)                                    | cm   | The last measured level against NAP (Normaal Amsterdams Peil, the Dutch datum)                                                   |
| Water level (cm MSL) / (cm, local reference) / (cm TAW) | cm   | The same, at the few locations that measure against another reference plane; each plane is its own feature, never mixed with NAP |
| Measured at (Dutch time)                                | text | The date of the most recent level shown, e.g. `2026-12-20 13:40 CET`                                                             |
| Forecast in 1 hour (cm NAP)                             | cm   | The forecast level one hour from now (the forecast point nearest to it, 10 minutes away at most)                                 |
| Highest forecast, 48 h (cm NAP)                         | cm   | The highest level forecast over the next 48 hours (or until the end of the forecast, when it is shorter)                         |
| Highest forecast at (Dutch time)                        | text | When that highest level is expected                                                                                              |

The forecast features exist only where Rijkswaterstaat forecasts the water
level (about 180 locations, mostly the coast and the large rivers). A device
is named `Water level – <name of the location>`.

## Configuration

1. Install the integration from the Gladys store, open its configuration.
2. **Locations**: the codes of the locations, separated by commas, e.g.
   `hoekvanholland, vlissingen, nijmegen.waal` (20 at most). A code is lower
   case, words joined by dots. You may also type a name, e.g. `Hoek van
Holland`: it must match one location only. The **Search locations** button
   gives the codes: type a place or a river (`Nijmegen`, `Waal`, `Maas`).
3. **Read interval**: 10 minutes (the default) to 60 minutes. The levels are
   measured every 10 minutes: reading faster would bring nothing new.
4. **Read the forecasts**: on by default. Off, no forecast call is made and no
   forecast feature is published.
5. Save, then open the **Discovery** tab and add the devices you want.

The **Test the locations** button shows the last values of every location,
with the date of each measurement and the time of the next read. It reads the
service only when a read is due anyway: clicking it does not make the
integration read more often.

## When it reads

- The measured levels of all the locations: **one call per interval**
  (10 minutes or more). The call is made at the start, then once per interval.
- The forecast of each location: **one call per location every 6 hours**
  (Rijkswaterstaat computes its forecasts every 6 hours), one second apart.
  A location without forecast is asked again a day later. A failed forecast is
  tried again an hour later.
- The list of locations (for the names and the search): about 1.6 MB, read
  only when a name is configured or when you use the search, once a week at
  most (an hour after a failure).
- The instant of each attempt is written to `/data` **before** the call: a
  restart, a reconnection to Gladys or a configuration saved again does not
  make it read sooner. A location added to the configuration is read a minute
  after the last read, not before.
- After a **429** (too many requests) or a **5xx** (service unavailable),
  every call pauses: for the time the service asks (`Retry-After`, between 1
  minute and 6 hours), or 10 minutes, then 20, 40... up to 6 hours. The pause
  is kept in `/data` across restarts. The status shows its end.

## What is published, and what is not

- A measured level older than **3 hours** is not published as current: the
  feature keeps its last value in Gladys, with its date, and the status counts
  the locations "with a current water level".
- A forecast read more than **12 hours** ago is not published any more.
- A value the service marks as missing (`999999999`, quality code `99`), a
  text, or a value out of the plausible range (−10 m to +100 m) is unknown:
  it is never published as 0.
- The service sends, for each location, every series it ever had (older
  gauges included): the most recent measurement of each reference plane wins.
- The age of the data is measured on the clock of the service (its `Date`
  header): a container whose clock is wrong does not show old data as new.

## The status

The connection status of the integration shows: the number of locations and
how many have a current level, the interval, the pause or the last failure,
unknown codes, names not found, locations without a measured level, forecasts
not read, and the source. It is "connected" when at least one location has a
current level, or when the last read worked.

## Limits

- 20 locations at most; one call reads all of them.
- An unknown code makes the service refuse the whole call: the integration
  notes it ("Unknown location code") and reads the others again at once, in
  the same round; the unknown code is not asked again until the configuration
  changes or the integration restarts.
- The forecasts are those of Rijkswaterstaat, without their uncertainty.
- The levels are in cm; a level sensor in Gladys may show them in another
  length unit on the dashboard.
- `/data` unreadable (permissions, disk error): the file is not overwritten,
  it is read again every 10 seconds, and the first read waits a full interval
  (the instant of the last read is unknown). The status says so.

## Privacy

No account, no key, no personal data: the calls carry only the location codes
and the period of the forecast, and a User-Agent naming the integration.

## Credits and marks

Data: Rijkswaterstaat, WaterWebservices, public domain (Public Domain Mark
1.0). "Rijkswaterstaat" and "Waterinfo" and the logo of the Dutch State belong
to the State of the Netherlands; no logo is used. Unofficial integration, not
affiliated with, nor endorsed by, Rijkswaterstaat. See `THIRD_PARTY_NOTICES.md`.
