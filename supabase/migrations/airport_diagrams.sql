-- Airport diagram cache.
--
-- One row per airport (airports.ident). The website used to call the public
-- Overpass API from every visitor's browser on every listing view, which
-- failed whenever Overpass was busy (often). Diagrams are now fetched once on
-- the server, stored here, and served from here; a daily cron fills in new
-- airports and refreshes old ones. Written only by the server (service role).
--
-- status:
--   ok    = geojson holds at least one feature
--   empty = Overpass answered but OpenStreetMap has no aeroway data there
--   error = every Overpass server failed on the last attempt (retried by cron)
--
-- source:
--   osm-overpass = full diagram from OpenStreetMap
--   runways      = stopgap drawn from public.runways threshold coordinates
--                  (used when Overpass is down or has nothing mapped; the cron
--                  keeps trying to replace it with the full diagram)
create table if not exists public.airport_diagrams (
  ident          text primary key,
  status         text not null check (status in ('ok', 'empty', 'error')),
  geojson        jsonb,
  bbox           double precision[],          -- [south, west, north, east]
  feature_count  integer not null default 0,
  center_lat     double precision,
  center_lng     double precision,
  source         text not null default 'osm-overpass' check (source in ('osm-overpass', 'runways')),
  fetched_at     timestamptz,                 -- last successful fetch
  attempted_at   timestamptz not null default now(),
  attempts       integer not null default 0,  -- consecutive failed attempts
  error          text
);

alter table public.airport_diagrams enable row level security;

-- Diagrams are public map data (OpenStreetMap, ODbL), so anyone may read them.
drop policy if exists "airport diagrams are readable by anyone" on public.airport_diagrams;
create policy "airport diagrams are readable by anyone"
  on public.airport_diagrams for select
  using (true);

comment on table public.airport_diagrams is
  'Cached OpenStreetMap aeroway geometry per airport for the listing page diagram. Filled by lib/airportDiagram.ts and the airport-diagrams cron.';

-- Runway threshold coordinates (OurAirports, which carries FAA data for US
-- airports), so a runway diagram can be drawn for any airport with no network
-- call. Filled by scripts/import-runways.mjs.
alter table public.runways
  add column if not exists le_latitude_deg  double precision,
  add column if not exists le_longitude_deg double precision,
  add column if not exists he_latitude_deg  double precision,
  add column if not exists he_longitude_deg double precision;
