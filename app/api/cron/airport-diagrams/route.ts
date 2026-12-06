/**
 * GET /api/cron/airport-diagrams
 *
 * Vercel Cron, daily. Makes sure every airport with a listing has a cached
 * diagram: fetches airports never cached, retries ones that failed, and
 * refreshes diagrams older than 90 days. Paced and capped per run to stay
 * polite to the free Overpass servers.
 *
 * ?code=KPLU      only that airport
 * ?force=1        refetch even when the cached diagram is fresh
 *
 * Auth: Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`.
 */

import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { normalizeAirportCode, warmAirportDiagram } from '@/lib/airportDiagram'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

const MAX_FETCHES_PER_RUN = 20

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const force = req.nextUrl.searchParams.get('force') === '1'
  const only = req.nextUrl.searchParams.get('code')

  let codes: string[]
  if (only) {
    codes = [normalizeAirportCode(only)]
  } else {
    const { data, error } = await supabaseAdmin
      .from('listings')
      .select('airport_code')
      .in('status', ['approved', 'pending', 'draft'])
    if (error) {
      console.error('[cron/airport-diagrams] listing query failed:', error.message)
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 })
    }
    codes = [...new Set((data ?? []).map(r => normalizeAirportCode(r.airport_code ?? '')).filter(Boolean))]
  }

  const results = []
  let fetches = 0
  for (const code of codes) {
    if (fetches >= MAX_FETCHES_PER_RUN) break
    const r = await warmAirportDiagram(code, { force })
    results.push(r)
    if (r.action === 'fetched') {
      fetches++
      await new Promise(res => setTimeout(res, 1500))
    }
  }

  console.log('[cron/airport-diagrams]', JSON.stringify(results))
  return NextResponse.json({ ok: true, airports: codes.length, fetched: fetches, results })
}
