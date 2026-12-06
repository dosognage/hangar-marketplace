/**
 * Airport diagrams, served from our own database.
 *
 * The listing page used to ask the public Overpass API for an airport's
 * runways and taxiways straight from each visitor's browser, on every view.
 * Overpass is a free, volunteer-run service: it rate-limits, times out, and
 * its mirrors return HTML error pages or empty results when busy, so the
 * diagram failed often. Now:
 *
 *   1. The server fetches an airport's geometry from Overpass once, trying
 *      several servers, and stores it in public.airport_diagrams.
 *   2. Pages and /api/airport-diagram read that row. A visitor's page view
 *      never waits on Overpass when the airport is already cached.
 *   3. The airport-diagrams cron fills in new airports, retries failures and
 *      refreshes old diagrams.
 *
 * Geometry is converted on the server into a clean GeoJSON FeatureCollection:
 * runway centerlines become true-width runway polygons, runway ends get their
 * numbers ("16", "34"), and features are ordered so runways draw over aprons.
 *
 * Server-only: uses the service-role client.
 */

import { supabaseAdmin } from '@/lib/supabase-admin'

// ── Public types ──────────────────────────────────────────────────────────────

export type DiagramKind =
  | 'apron' | 'helipad' | 'taxiway' | 'runway' | 'hangar' | 'terminal' | 'label'

export type DiagramProps = { kind: DiagramKind; ref?: string; text?: string }

export type DiagramCollection = GeoJSON.FeatureCollection<GeoJSON.Geometry, DiagramProps>

export type DiagramStatus =
  | 'ok'               // geometry available
  | 'empty'            // OpenStreetMap has no aeroway data around this airport
  | 'error'            // Overpass unreachable on the last attempt, nothing cached
  | 'missing'          // not cached yet and the caller did not allow a fetch
  | 'unknown_airport'  // the code is not in our airports table

export type AirportDiagramResult = {
  code:      string
  ident:     string | null
  name:      string | null
  status:    DiagramStatus
  center:    { lat: number; lng: number } | null
  /** [south, west, north, east] */
  bbox:      [number, number, number, number] | null
  geojson:   DiagramCollection | null
  fetchedAt: string | null
}

// ── Tunables ──────────────────────────────────────────────────────────────────

/** A cached diagram older than this is refreshed by the cron. */
export const DIAGRAM_MAX_AGE_DAYS = 90
/** After a failed fetch, on-demand callers wait this long before trying again. */
const ERROR_RETRY_MINUTES = 10

const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
]
const PER_SERVER_TIMEOUT_MS = 12_000
const USER_AGENT = 'HangarMarketplace/1.0 (+https://hangarmarketplace.com; hello@hangarmarketplace.com)'

const DEFAULT_RUNWAY_WIDTH_M = 23 // 75 ft, the most common GA runway width

// ── Airport lookup ────────────────────────────────────────────────────────────

type ResolvedAirport = {
  id:        number
  ident:     string
  name:      string | null
  lat:       number
  lng:       number
  longestFt: number | null
  runways:   RunwayRow[]
}

type RunwayRow = {
  le: string | null
  he: string | null
  widthFt: number | null
  /** Threshold coordinates (OurAirports / FAA), when known. */
  leLat: number | null; leLng: number | null
  heLat: number | null; heLng: number | null
}

export function normalizeAirportCode(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Same expansion the old client used: A51 ↔ KA51 so FAA and ICAO forms both match. */
function codeVariants(code: string): string[] {
  const v = new Set<string>([code])
  if (/^[A-Z0-9]{3}$/.test(code)) v.add('K' + code)
  if (code.length === 4 && code.startsWith('K')) v.add(code.slice(1))
  return [...v]
}

async function resolveAirport(code: string): Promise<ResolvedAirport | null> {
  const variants = codeVariants(code)
  const list = variants.join(',')
  const { data, error } = await supabaseAdmin
    .from('airports')
    .select('id, ident, name, type, latitude_deg, longitude_deg, gps_code, local_code')
    .or(`ident.in.(${list}),gps_code.in.(${list}),local_code.in.(${list})`)
    .limit(20)
  if (error || !data || data.length === 0) return null

  // Prefer an exact match on the code as typed, then on its variants, and
  // never a closed airport when an open one matches.
  const rank = (a: { ident: string; gps_code: string | null; local_code: string | null; type: string | null }) => {
    let r = 0
    if (a.ident === code) r += 8
    else if (a.gps_code === code) r += 6
    else if (a.local_code === code) r += 4
    if (a.type !== 'closed') r += 16
    return r
  }
  const best = [...data].sort((a, b) => rank(b) - rank(a))[0]
  if (best.latitude_deg == null || best.longitude_deg == null) return null

  type RawRunway = {
    length_ft: number | null; width_ft: number | null; le_ident: string | null; he_ident: string | null; closed: boolean | null
    le_latitude_deg?: number | null; le_longitude_deg?: number | null; he_latitude_deg?: number | null; he_longitude_deg?: number | null
  }
  // Threshold coordinates arrived with the airport_diagrams migration; fall
  // back to the older columns if it has not been applied yet.
  let rw: RawRunway[] | null = null
  const withEnds = await supabaseAdmin
    .from('runways')
    .select('length_ft, width_ft, le_ident, he_ident, closed, le_latitude_deg, le_longitude_deg, he_latitude_deg, he_longitude_deg')
    .eq('airport_ref', best.id)
  if (!withEnds.error) rw = withEnds.data as RawRunway[]
  else {
    const basic = await supabaseAdmin
      .from('runways')
      .select('length_ft, width_ft, le_ident, he_ident, closed')
      .eq('airport_ref', best.id)
    rw = (basic.data ?? []) as RawRunway[]
  }
  const open = (rw ?? []).filter(r => !r.closed)
  const longestFt = open.reduce<number | null>((m, r) => (r.length_ft && (!m || r.length_ft > m) ? r.length_ft : m), null)

  return {
    id: best.id,
    ident: best.ident,
    name: best.name ?? null,
    lat: best.latitude_deg,
    lng: best.longitude_deg,
    longestFt,
    runways: open.map(r => ({
      le: r.le_ident, he: r.he_ident, widthFt: r.width_ft,
      leLat: r.le_latitude_deg ?? null, leLng: r.le_longitude_deg ?? null,
      heLat: r.he_latitude_deg ?? null, heLng: r.he_longitude_deg ?? null,
    })),
  }
}

// ── Overpass ──────────────────────────────────────────────────────────────────

type OverpassWay = {
  type: 'way'
  id: number
  tags?: Record<string, string>
  geometry?: { lat: number; lon: number }[]
}

type FetchOutcome =
  | { kind: 'ok'; ways: OverpassWay[] }
  | { kind: 'empty' }
  | { kind: 'error'; error: string }

/** Search radius: big enough for the longest runway, small enough to skip the neighbors. */
function searchRadiusM(longestFt: number | null): number {
  const runwayM = (longestFt ?? 4000) * 0.3048
  return Math.round(Math.min(4500, Math.max(1500, runwayM * 0.65 + 500)))
}

function buildQuery(lat: number, lng: number, radiusM: number): string {
  // An `around` search needs no area database, which is the part of Overpass
  // that mirrors most often lack or serve stale. `out geom` returns each
  // way's coordinates inline, so no separate node lookups are needed.
  return [
    '[out:json][timeout:20];',
    `way["aeroway"~"^(runway|taxiway|taxilane|apron|hangar|terminal|helipad)$"](around:${radiusM},${lat},${lng});`,
    'out tags geom qt;',
  ].join('')
}

async function fetchFromOverpass(query: string): Promise<FetchOutcome> {
  const errors: string[] = []
  let sawEmpty = false

  for (const server of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(server, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'application/json',
          'User-Agent': USER_AGENT,
        },
        body: 'data=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(PER_SERVER_TIMEOUT_MS),
        cache: 'no-store',
      })
      const host = new URL(server).host
      if (!res.ok) { errors.push(`${host} HTTP ${res.status}`); continue }
      if (!(res.headers.get('content-type') ?? '').includes('json')) {
        // Busy mirrors answer 200 with an HTML error page.
        errors.push(`${host} returned ${res.headers.get('content-type') ?? 'no content type'}`)
        continue
      }
      const body = await res.json() as { elements?: unknown[]; remark?: string }
      if (!Array.isArray(body.elements)) { errors.push(`${host} sent no elements`); continue }
      const ways = body.elements.filter((e): e is OverpassWay =>
        !!e && typeof e === 'object' && (e as OverpassWay).type === 'way' && Array.isArray((e as OverpassWay).geometry))
      if (ways.length > 0) return { kind: 'ok', ways }
      if (body.remark && /error|timeout|timed out/i.test(body.remark)) {
        errors.push(`${host} remark: ${body.remark.slice(0, 120)}`)
        continue
      }
      // An honest "nothing here". Ask one more server before believing it,
      // because a mirror with a broken database also answers empty.
      if (sawEmpty) return { kind: 'empty' }
      sawEmpty = true
    } catch (e) {
      errors.push(`${new URL(server).host} ${e instanceof Error ? e.name + ': ' + e.message : String(e)}`)
    }
  }
  if (sawEmpty) return { kind: 'empty' }
  return { kind: 'error', error: errors.join(' | ').slice(0, 1000) }
}

// ── Geometry → clean GeoJSON ──────────────────────────────────────────────────

const Z_ORDER: Record<DiagramKind, number> = {
  apron: 0, helipad: 1, taxiway: 2, runway: 3, hangar: 4, terminal: 4, label: 5,
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6
const toCoord = (p: { lat: number; lon: number }): [number, number] => [round6(p.lon), round6(p.lat)]

function metersPerDegree(lat: number) {
  return { lat: 110_540, lng: 111_320 * Math.cos((lat * Math.PI) / 180) }
}

/** Initial true bearing from a to b, in degrees 0..360. */
function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const φ1 = (a.lat * Math.PI) / 180
  const φ2 = (b.lat * Math.PI) / 180
  const Δλ = ((b.lon - a.lon) * Math.PI) / 180
  const y = Math.sin(Δλ) * Math.cos(φ2)
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ)
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360
}

function angleGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

/** Offset a point by (east, north) meters. */
function offset(p: { lat: number; lon: number }, east: number, north: number) {
  const m = metersPerDegree(p.lat)
  return { lat: p.lat + north / m.lat, lon: p.lon + east / m.lng }
}

/** Turn a runway centerline into true-width rectangles, one per segment. */
function runwayPolygon(line: { lat: number; lon: number }[], widthM: number): GeoJSON.MultiPolygon {
  const half = widthM / 2
  const polys: GeoJSON.Position[][][] = []
  for (let i = 0; i < line.length - 1; i++) {
    const a = line[i], b = line[i + 1]
    const m = metersPerDegree((a.lat + b.lat) / 2)
    const dx = (b.lon - a.lon) * m.lng
    const dy = (b.lat - a.lat) * m.lat
    const len = Math.hypot(dx, dy)
    if (len < 1) continue
    const nx = (-dy / len) * half
    const ny = (dx / len) * half
    const ring = [
      offset(a, nx, ny), offset(b, nx, ny), offset(b, -nx, -ny), offset(a, -nx, -ny), offset(a, nx, ny),
    ].map(toCoord)
    polys.push([ring])
  }
  return { type: 'MultiPolygon', coordinates: polys }
}

function parseWidthM(tag: string | undefined): number | null {
  if (!tag) return null
  const ft = /ft|'/.test(tag)
  const n = parseFloat(tag)
  if (!Number.isFinite(n) || n <= 0) return null
  const m = ft ? n * 0.3048 : n
  return m >= 5 && m <= 100 ? m : null
}

/** "07L/25R" → ["07L", "25R"]; "16" → ["16"]. */
function runwayEnds(ref: string | undefined): string[] {
  if (!ref) return []
  return ref.split(/[/;-]/).map(s => s.trim().toUpperCase()).filter(s => /^\d{1,2}[LRC]?$|^H\d*$/.test(s))
}

function widthFromRunwayTable(ends: string[], airport: ResolvedAirport): number | null {
  if (ends.length === 0) return null
  const match = airport.runways.find(r =>
    ends.some(e => e === r.le?.toUpperCase() || e === r.he?.toUpperCase()))
  return match?.widthFt ? match.widthFt * 0.3048 : null
}

function toCollection(ways: OverpassWay[], airport: ResolvedAirport): DiagramCollection {
  const features: GeoJSON.Feature<GeoJSON.Geometry, DiagramProps>[] = []

  for (const way of ways) {
    const pts = way.geometry ?? []
    if (pts.length < 2) continue
    const aeroway = way.tags?.aeroway ?? ''
    const first = pts[0], last = pts[pts.length - 1]
    const closed = pts.length >= 4 && first.lat === last.lat && first.lon === last.lon
    const coords = pts.map(toCoord)

    if (aeroway === 'runway') {
      const ref = way.tags?.ref
      if (closed) {
        // Mapped as an area already.
        features.push({ type: 'Feature', properties: { kind: 'runway', ref }, geometry: { type: 'Polygon', coordinates: [coords] } })
        continue
      }
      const ends = runwayEnds(ref)
      const widthM = parseWidthM(way.tags?.width) ?? widthFromRunwayTable(ends, airport) ?? DEFAULT_RUNWAY_WIDTH_M
      features.push({ type: 'Feature', properties: { kind: 'runway', ref }, geometry: runwayPolygon(pts, widthM) })

      // Runway numbers at each threshold. A runway numbered 16 is
      // flown on a heading near 160, so the "16" end is where that heading starts.
      const numbered = ends.filter(e => /^\d/.test(e))
      if (numbered.length === 2) {
        const brg = bearing(first, last)
        const n0 = parseInt(numbered[0], 10) * 10
        const n1 = parseInt(numbered[1], 10) * 10
        const [atStart, atEnd] = angleGap(brg, n0) <= angleGap(brg, n1) ? [numbered[0], numbered[1]] : [numbered[1], numbered[0]]
        const m = metersPerDegree(first.lat)
        const dx = (last.lon - first.lon) * m.lng
        const dy = (last.lat - first.lat) * m.lat
        const len = Math.hypot(dx, dy) || 1
        const ux = dx / len, uy = dy / len
        // Just inside each threshold, like an FAA diagram. Inside rather than
        // past the end keeps numbers apart where two runway ends meet.
        const pad = Math.min(len / 4, Math.max(90, widthM * 3))
        const startLabel = offset(first, ux * pad, uy * pad)
        const endLabel = offset(last, -ux * pad, -uy * pad)
        features.push({ type: 'Feature', properties: { kind: 'label', text: atStart }, geometry: { type: 'Point', coordinates: toCoord(startLabel) } })
        features.push({ type: 'Feature', properties: { kind: 'label', text: atEnd }, geometry: { type: 'Point', coordinates: toCoord(endLabel) } })
      }
      continue
    }

    if (aeroway === 'taxiway' || aeroway === 'taxilane') {
      features.push(closed
        ? { type: 'Feature', properties: { kind: 'apron' }, geometry: { type: 'Polygon', coordinates: [coords] } }
        : { type: 'Feature', properties: { kind: 'taxiway', ref: way.tags?.ref }, geometry: { type: 'LineString', coordinates: coords } })
      continue
    }

    if (aeroway === 'apron' || aeroway === 'hangar' || aeroway === 'terminal' || aeroway === 'helipad') {
      if (!closed) continue // an unclosed outline is a mapping error; skip it
      features.push({ type: 'Feature', properties: { kind: aeroway }, geometry: { type: 'Polygon', coordinates: [coords] } })
    }
  }

  // OpenStreetMap sometimes maps the buildings but not the runway.
  if (!features.some(f => f.properties.kind === 'runway')) features.push(...runwaysFromTable(airport))

  return sortFeatures({ type: 'FeatureCollection', features })
}

/**
 * Runways drawn from our own runways table (threshold coordinates from
 * OurAirports, which carries the FAA's data for US airports). No network call,
 * so this works when every OpenStreetMap server is down, and it covers
 * airports OpenStreetMap never mapped. Taxiways and buildings are not in it.
 */
function runwaysFromTable(airport: ResolvedAirport): GeoJSON.Feature<GeoJSON.Geometry, DiagramProps>[] {
  const out: GeoJSON.Feature<GeoJSON.Geometry, DiagramProps>[] = []
  for (const r of airport.runways) {
    if (r.leLat == null || r.leLng == null || r.heLat == null || r.heLng == null) continue
    const le = { lat: r.leLat, lon: r.leLng }
    const he = { lat: r.heLat, lon: r.heLng }
    const m = metersPerDegree(le.lat)
    const dx = (he.lon - le.lon) * m.lng
    const dy = (he.lat - le.lat) * m.lat
    const len = Math.hypot(dx, dy)
    if (len < 100) continue // bad or placeholder coordinates
    const widthM = r.widthFt ? r.widthFt * 0.3048 : DEFAULT_RUNWAY_WIDTH_M
    const ref = [r.le, r.he].filter(Boolean).join('/') || undefined
    out.push({ type: 'Feature', properties: { kind: 'runway', ref }, geometry: runwayPolygon([le, he], widthM) })
    const ux = dx / len, uy = dy / len
    const pad = Math.min(len / 4, Math.max(90, widthM * 3))
    if (r.le && /^\d/.test(r.le)) out.push({ type: 'Feature', properties: { kind: 'label', text: r.le.toUpperCase() }, geometry: { type: 'Point', coordinates: toCoord(offset(le, ux * pad, uy * pad)) } })
    if (r.he && /^\d/.test(r.he)) out.push({ type: 'Feature', properties: { kind: 'label', text: r.he.toUpperCase() }, geometry: { type: 'Point', coordinates: toCoord(offset(he, -ux * pad, -uy * pad)) } })
  }
  return out
}

function sortFeatures(fc: DiagramCollection): DiagramCollection {
  fc.features.sort((a, b) => Z_ORDER[a.properties.kind] - Z_ORDER[b.properties.kind])
  return fc
}

/** Exposed for tests: Overpass ways → the diagram the map draws. */
export function diagramFromOverpassWays(ways: unknown[], runways: RunwayRow[] = []): DiagramCollection {
  return toCollection(ways as OverpassWay[], { id: 0, ident: 'TEST', name: null, lat: 0, lng: 0, longestFt: null, runways })
}

function bboxOf(fc: DiagramCollection): [number, number, number, number] | null {
  let s = 90, w = 180, n = -90, e = -180, any = false
  const visit = (c: unknown): void => {
    if (Array.isArray(c) && typeof c[0] === 'number') {
      const [lng, lat] = c as number[]
      s = Math.min(s, lat); n = Math.max(n, lat); w = Math.min(w, lng); e = Math.max(e, lng); any = true
    } else if (Array.isArray(c)) c.forEach(visit)
  }
  for (const f of fc.features) {
    if (f.properties.kind === 'label') continue
    if ('coordinates' in f.geometry) visit(f.geometry.coordinates)
  }
  return any ? [s, w, n, e] : null
}

// ── Cache row ↔ result ────────────────────────────────────────────────────────

type DiagramRow = {
  ident: string
  status: 'ok' | 'empty' | 'error'
  geojson: DiagramCollection | null
  bbox: number[] | null
  feature_count: number
  center_lat: number | null
  center_lng: number | null
  source: 'osm-overpass' | 'runways'
  fetched_at: string | null
  attempted_at: string
  attempts: number
  error: string | null
}

let tableMissingWarned = false

async function readRow(ident: string): Promise<DiagramRow | null> {
  const { data, error } = await supabaseAdmin
    .from('airport_diagrams')
    .select('ident, status, geojson, bbox, feature_count, center_lat, center_lng, source, fetched_at, attempted_at, attempts, error')
    .eq('ident', ident)
    .maybeSingle()
  if (error) {
    if (!tableMissingWarned) {
      console.warn('[airportDiagram] cache read failed (is the airport_diagrams migration applied?):', error.message)
      tableMissingWarned = true
    }
    return null
  }
  return (data as DiagramRow | null) ?? null
}

async function writeRow(row: Partial<DiagramRow> & { ident: string; status: DiagramRow['status'] }) {
  const { error } = await supabaseAdmin.from('airport_diagrams').upsert(row, { onConflict: 'ident' })
  if (error) console.warn('[airportDiagram] cache write failed:', error.message)
}

function resultFromRow(code: string, airport: ResolvedAirport, row: DiagramRow): AirportDiagramResult {
  const hasGeometry = !!row.geojson && row.feature_count > 0
  return {
    code,
    ident: airport.ident,
    name: airport.name,
    // A failed refresh keeps serving the last good geometry.
    status: hasGeometry ? 'ok' : row.status,
    center: { lat: airport.lat, lng: airport.lng },
    bbox: row.bbox && row.bbox.length === 4 ? (row.bbox as [number, number, number, number]) : null,
    geojson: hasGeometry ? row.geojson : null,
    fetchedAt: row.fetched_at,
  }
}

const ageDays = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 86_400_000 : Infinity)
const ageMinutes = (iso: string | null) => (iso ? (Date.now() - new Date(iso).getTime()) / 60_000 : Infinity)

// ── Main entry points ─────────────────────────────────────────────────────────

/** A diagram drawn only from our runways table, or null when it has no threshold coordinates. */
function runwaysOnlyRow(airport: ResolvedAirport, now: string, error: string | null, attempts: number): DiagramRow | null {
  const features = runwaysFromTable(airport)
  if (!features.some(f => f.properties.kind === 'runway')) return null
  const geojson = sortFeatures({ type: 'FeatureCollection', features })
  return {
    ident: airport.ident, status: 'ok', geojson, bbox: bboxOf(geojson),
    feature_count: features.filter(f => f.properties.kind !== 'label').length,
    center_lat: airport.lat, center_lng: airport.lng, source: 'runways',
    fetched_at: now, attempted_at: now, attempts, error,
  }
}

/**
 * Fetch from Overpass now and store the outcome. When Overpass is down or has
 * nothing mapped, fall back to runways from our own table; a failed fetch
 * never replaces a diagram we already have.
 */
async function refresh(code: string, airport: ResolvedAirport, previous: DiagramRow | null): Promise<AirportDiagramResult> {
  const outcome = await fetchFromOverpass(buildQuery(airport.lat, airport.lng, searchRadiusM(airport.longestFt)))
  const now = new Date().toISOString()

  if (outcome.kind === 'ok') {
    const geojson = toCollection(outcome.ways, airport)
    const featureCount = geojson.features.filter(f => f.properties.kind !== 'label').length
    if (featureCount > 0) {
      const row: DiagramRow = {
        ident: airport.ident, status: 'ok', geojson, bbox: bboxOf(geojson), feature_count: featureCount,
        center_lat: airport.lat, center_lng: airport.lng, source: 'osm-overpass',
        fetched_at: now, attempted_at: now, attempts: 0, error: null,
      }
      await writeRow(row)
      return resultFromRow(code, airport, row)
    }
  }

  if (outcome.kind === 'ok' || outcome.kind === 'empty') {
    // OpenStreetMap answered but has nothing usable here.
    const row: DiagramRow = runwaysOnlyRow(airport, now, null, (previous?.attempts ?? 0) + 1) ?? {
      ident: airport.ident, status: 'empty', geojson: null, bbox: null, feature_count: 0,
      center_lat: airport.lat, center_lng: airport.lng, source: 'osm-overpass',
      fetched_at: now, attempted_at: now, attempts: 0, error: null,
    }
    await writeRow(row)
    return resultFromRow(code, airport, row)
  }

  // Every server failed. Keep whatever we had; only record the attempt.
  console.warn(`[airportDiagram] ${airport.ident}: all Overpass servers failed: ${outcome.error}`)
  const attempts = (previous?.attempts ?? 0) + 1
  const previousUsable = previous && previous.geojson && previous.feature_count > 0
  const row: DiagramRow = previousUsable
    ? { ...previous, attempted_at: now, attempts, error: outcome.error }
    : runwaysOnlyRow(airport, now, outcome.error, attempts) ?? {
        ident: airport.ident, status: 'error', geojson: null, bbox: null, feature_count: 0,
        center_lat: airport.lat, center_lng: airport.lng, source: 'osm-overpass',
        fetched_at: null, attempted_at: now, attempts, error: outcome.error,
      }
  await writeRow(row)
  return resultFromRow(code, airport, row)
}

/**
 * The diagram for an airport code.
 *
 * fetchIfMissing=false (page renders): database only, never waits on Overpass.
 * fetchIfMissing=true (API route, cron): fetches when nothing usable is cached.
 */
export async function getAirportDiagram(
  rawCode: string,
  opts: { fetchIfMissing: boolean },
): Promise<AirportDiagramResult> {
  const code = normalizeAirportCode(rawCode)
  const empty: AirportDiagramResult = {
    code, ident: null, name: null, status: 'unknown_airport', center: null, bbox: null, geojson: null, fetchedAt: null,
  }
  if (!code) return empty

  const airport = await resolveAirport(code)
  if (!airport) return empty

  const row = await readRow(airport.ident)
  if (row && (row.status === 'ok' || row.status === 'empty')) return resultFromRow(code, airport, row)

  const recentlyFailed = row?.status === 'error' && ageMinutes(row.attempted_at) < ERROR_RETRY_MINUTES
  if (!opts.fetchIfMissing || recentlyFailed) {
    return row
      ? resultFromRow(code, airport, row)
      : { ...empty, ident: airport.ident, name: airport.name, status: 'missing', center: { lat: airport.lat, lng: airport.lng } }
  }

  return refresh(code, airport, row)
}

/**
 * Cron helper: fetch the airport if it has never been cached, failed last
 * time, only has the runways-only stopgap, or is older than
 * DIAGRAM_MAX_AGE_DAYS (force refreshes regardless).
 */
export async function warmAirportDiagram(
  rawCode: string,
  opts: { force?: boolean } = {},
): Promise<{ code: string; ident: string | null; action: 'skipped' | 'fetched' | 'unknown_airport'; status: DiagramStatus }> {
  const code = normalizeAirportCode(rawCode)
  const airport = code ? await resolveAirport(code) : null
  if (!airport) return { code, ident: null, action: 'unknown_airport', status: 'unknown_airport' }

  const row = await readRow(airport.ident)
  // A runways-only diagram is a stopgap: try OpenStreetMap again daily for
  // the first week, then weekly, until the full diagram arrives.
  const upgradeDue = row?.source === 'runways' &&
    ageDays(row.attempted_at) >= ((row.attempts ?? 0) > 7 ? 7 : 0.9)
  const fresh = row && row.status !== 'error' && !upgradeDue && ageDays(row.fetched_at) < DIAGRAM_MAX_AGE_DAYS
  if (fresh && !opts.force) {
    return { code, ident: airport.ident, action: 'skipped', status: resultFromRow(code, airport, row).status }
  }
  const result = await refresh(code, airport, row)
  return { code, ident: airport.ident, action: 'fetched', status: result.status }
}
