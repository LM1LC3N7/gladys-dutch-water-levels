# Changelog

All notable changes to this integration are documented in this file. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
uses [semantic versioning](https://semver.org/).

Describe each change under `## [Unreleased]` as you make it. The Release
workflow moves that section under the version it ships, and the section becomes
the notes of the version's GitHub Release.

## [Unreleased]

### Added

- First version: the measured water level (cm against NAP, or the reference
  plane of the location: MSL, local reference, TAW) and its date, for up to 20
  Rijkswaterstaat locations chosen by code or name, read every 10 minutes at
  most from the WaterWebservices 2.0.
- The forecast level in 1 hour and the highest forecast of the next 48 hours
  with its time, where Rijkswaterstaat forecasts one (each read once per 6
  hours), optional.
- The "Test the locations" and "Search locations" buttons.
- A pause after a 429 or a 5xx (Retry-After, or 10 minutes doubling up to 6
  hours), kept across restarts with the instants of the last reads in /data.
