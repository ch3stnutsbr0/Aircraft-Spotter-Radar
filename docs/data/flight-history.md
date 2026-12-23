# Flight history database

A SQLite file of the flights we have collected, so we can say how often an aircraft or type visits an airport. Tables are defined with Drizzle in `apps/web/lib/server/flight-history/schema.ts`.

The file is `datasets/flight-history.db`, beside the repository. Set `FLIGHT_HISTORY_DB` to use another path. Never commit it: it holds FlightAware data.

## Tables

| Table | Holds | Kept |
| --- | --- | --- |
| `collections` | Each pull: airport, hour, pages used, whether it was cut short | Forever |
| `flights` | Flight records from FlightAware | 30 days from when they were first received |
| `daily_sightings` | Our own counts per airport, day, registration, type and operator | Forever |

The [AeroAPI personal license](https://www.flightaware.com/commercial/aeroapi/AeroAPI_Personal_License_Jul2026_v2.pdf) limits raw data to 30 days and lets derived data be kept. We treat the daily counts as derived data, which is our reading of the license. They leave out flight numbers, routes and times.

Nothing runs on a schedule. Every `pnpm history` command and every live pull first deletes expired records, so run one at least monthly. This does not touch the saved runs in `datasets/probe-runs/`, which have the same limit.

## What counts as a visit

A flight is counted once, when it has an actual landing or takeoff time. Scheduled, cancelled and diverted arrivals are stored but not counted. Days follow the airport's own clock.

The counts only cover the hours we collected. Always read them next to the coverage that `status` and `show` print.

## What updates it

Every live FlightAware request saves its flights here: `history collect`, `probe:spotter-interest`, `probe:flightaware` and the web app in FlightAware mode. New code that calls FlightAware must use `createRecordedFlightAwareProvider`. If the database cannot be opened, no request is made.

`rank:saved`, sample flights and cached pages make no FlightAware request, so they add nothing.

Except for `collect`, these pulls read upcoming flights, which are stored but usually not visits yet. To count them, collect the same hour once it has passed, within 10 days.

The AI ranker does not read this history yet, because there is too little of it.

## Commands

From `apps/web`:

```sh
pnpm history status
pnpm history import <run-directory>     # a saved probe run, no network use
pnpm history collect                    # shows the requests for the last full hour
pnpm history collect --confirm          # makes them
pnpm history collect --start 2026-12-22T20:00:00Z --hours 3 --confirm
pnpm history show --registration N391DN --since 2026-12-01
pnpm history show --type A359
```

`collect` uses AeroAPI's `arrivals` and `departures` endpoints, which reach back 10 days. It costs up to $0.08 an hour and skips hours already saved in full. It stops before the recorded monthly total could pass the free $5.

After changing the schema, run `pnpm db:generate` and commit the new file in `apps/web/drizzle/`. Migrations are applied when the database is opened.
