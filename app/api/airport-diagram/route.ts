import { NextRequest, NextResponse } from 'next/server'
import { getAirportDiagram } from '@/lib/airportDiagram'

/**
 * GET /api/airport-diagram?code=KPLU
 *
 * The airport diagram (runways, taxiways, aprons, hangars) as GeoJSON, from
 * our airport_diagrams cache. On a cache miss the server fetches it from
 * OpenStreetMap once and stores it, so later requests never leave our stack.
 * Used by the listing map and the pin-your-hangar map on the submit and edit
 * forms. Successful answers are cached at the CDN for a day.
 */

export const maxDuration = 60

export async function GET(req: NextRequest) {
  const code = (req.nextUrl.searchParams.get('code') ?? '').trim().toUpperCase()
  if (!/^[A-Z0-9]{2,7}$/.test(code)) {
    return NextResponse.json({ error: 'A 2 to 7 character airport code is required.' }, { status: 400 })
  }

  try {
    const result = await getAirportDiagram(code, { fetchIfMissing: true })
    const cacheControl =
      result.status === 'ok'              ? 'public, s-maxage=86400, stale-while-revalidate=604800' :
      result.status === 'empty'           ? 'public, s-maxage=21600' :
      result.status === 'unknown_airport' ? 'public, s-maxage=3600' :
      'no-store' // error or missing: let the next request try again
    return NextResponse.json(result, { headers: { 'Cache-Control': cacheControl } })
  } catch (e) {
    console.error('[airport-diagram] failed for', code, e)
    return NextResponse.json({ error: 'Could not load the airport diagram.' }, { status: 500, headers: { 'Cache-Control': 'no-store' } })
  }
}
