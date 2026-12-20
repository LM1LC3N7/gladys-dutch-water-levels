# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

## [0.1.1] - 2026-12-20

### Added

- First version: the measured water level (cm against NAP, or the reference
  plane of the location: MSL, local reference, TAW) and its date, for up to 20
  Rijkswaterstaat locations chosen by code or name, read from the
  WaterWebservices 2.0 once per interval (10 to 60 minutes, never more often
  than every 10 minutes). A level older than 2 hours, or with a quality code
  Waterinfo does not show, is never published as current.
- The status is "connected" only while at least one location has a current
  level, and says why when none has (the date of the latest measurement, or
  no measurement returned).
- The forecast level in 1 hour and the highest forecast of the next 48 hours
  with its time, where Rijkswaterstaat forecasts one (each read once per 6
  hours), optional.
- The "Test the locations" and "Search locations" buttons.
- A pause after a 429 or a 5xx (Retry-After, or 10 minutes doubling up to 6
  hours), kept across restarts with the instants of the last reads in /data;
  a 5xx on the forecast of one location pauses only that forecast (an hour).
- /data keeps only the configured locations.

[Unreleased]: https://github.com/LM1LC3N7/gladys-dutch-water-levels/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/LM1LC3N7/gladys-dutch-water-levels/releases/tag/v0.1.1
