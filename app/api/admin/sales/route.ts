/**
 * Sales flight deck data (/admin/sales).
 *
 * GET  → everything the page needs: settings, wins, daily taps, the names
 *        of whoever logged them, and live counts from both sites
 *        (HangarNight and Hangar Marketplace share this database).
 * POST → one write: { op: 'win.add' | 'win.remove' | 'activity.set' | 'settings.set', ... }
 *
 * Admin only (the proxy gates /api/admin/*, checked again here). The
 * tables have RLS on with no policies, so only this service-role code
 * can read or write them.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase-server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isAdminUser } from '@/lib/auth-admin'

export const dynamic = 'force-dynamic'

const WIN_TYPES = new Set([
  'hn_hangar', 'hn_wake', 'hn_member',
  'hm_broker', 'hm_blist', 'hm_owner', 'hm_boost', 'hm_plan', 'hm_request',
])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DAY = /^\d{4}-\d{2}-\d{2}$/

type WinRow = {
  id: string; type: string; opt: number | null; value: number; xp: number; bonus: number
  name: string | null; airport: string | null; state: string | null; note: string | null
  win_date: string; logged_by: string | null; created_at: string
}
type ActRow = {
  user_id: string; day: string; calls: number; emails: number; texts: number; meetings: number
}

async function adminUser() {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  return isAdminUser(user) ? user : null
}

const deny = () => NextResponse.json({ error: 'Admin access required' }, { status: 403 })
const bad = (msg: string) => NextResponse.json({ error: msg }, { status: 400 })

function num(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < min || n > max) return null
  return n
}
function str(v: unknown, max: number): string | null {
  if (v == null) return null
  const s = String(v).trim().slice(0, max)
  return s || null
}
function validDay(v: unknown): string | null {
  if (typeof v !== 'string' || !DAY.test(v)) return null
  const d = new Date(v + 'T12:00:00Z')
  return Number.isNaN(d.getTime()) ? null : v
}

async function count(q: PromiseLike<{ count: number | null }>) {
  const { count: n } = await q
  return n ?? 0
}

/** Live counts and 2026 revenue booked, straight from the sites' tables. */
async function liveStats() {
  const [hnLive, hnPaused, hmLive, brokers, bookings, fees] = await Promise.all([
    count(supabaseAdmin.from('hangars').select('id', { count: 'exact', head: true })
      .eq('is_active', true).eq('is_approved', true).is('deleted_at', null)),
    count(supabaseAdmin.from('hangars').select('id', { count: 'exact', head: true })
      .eq('is_active', false).eq('is_approved', true).is('deleted_at', null)),
    count(supabaseAdmin.from('listings').select('id', { count: 'exact', head: true })
      .eq('status', 'approved').or('is_sample.is.null,is_sample.eq.false')),
    count(supabaseAdmin.from('broker_profiles').select('id', { count: 'exact', head: true })
      .eq('is_verified', true)),
    supabaseAdmin.from('bookings').select('platform_fee, protection_fee')
      .eq('status', 'completed').gte('check_in', '2026-01-01').lt('check_in', '2027-01-01'),
    supabaseAdmin.from('listings').select('listing_fee_amount')
      .eq('listing_fee_paid', true).gte('created_at', '2026-01-01').lt('created_at', '2027-01-01'),
  ])
  let rev2026 = 0
  for (const b of bookings.data ?? []) rev2026 += Number(b.platform_fee ?? 0) + Number(b.protection_fee ?? 0)
  for (const l of fees.data ?? []) rev2026 += Number(l.listing_fee_amount ?? 0)
  return {
    hnLive, hnPaused, hmLive, brokers,
    rev2026: Math.round(rev2026 * 100) / 100,
    syncedAt: new Date().toISOString(),
  }
}

export async function GET() {
  const user = await adminUser()
  if (!user) return deny()

  const [settings, wins, acts, stats] = await Promise.all([
    supabaseAdmin.from('sales_settings').select('data').eq('id', 'main').maybeSingle(),
    supabaseAdmin.from('sales_wins').select('*').order('created_at', { ascending: true }).limit(5000),
    supabaseAdmin.from('sales_activity').select('user_id, day, calls, emails, texts, meetings').limit(20000),
    liveStats(),
  ])
  if (settings.error || wins.error || acts.error) {
    return NextResponse.json({ error: 'Could not load the sales tables' }, { status: 500 })
  }

  const winRows = (wins.data ?? []) as WinRow[]
  const actRows = (acts.data ?? []) as ActRow[]

  // Display names for everyone on the board.
  const ids = new Set<string>([user.id])
  winRows.forEach(w => w.logged_by && ids.add(w.logged_by))
  actRows.forEach(a => ids.add(a.user_id))
  const names: Record<string, string> = {}
  await Promise.all([...ids].map(async id => {
    const { data } = await supabaseAdmin.auth.admin.getUserById(id)
    const u = data?.user
    if (!u) return
    const meta = (u.user_metadata ?? {}) as { full_name?: string; name?: string }
    names[id] = meta.full_name || meta.name || (u.email ?? '').split('@')[0] || 'Teammate'
  }))

  return NextResponse.json({
    me: user.id,
    names,
    settings: settings.data?.data ?? null,
    stats,
    wins: winRows.map(w => ({
      id: w.id, type: w.type, opt: w.opt, value: Number(w.value), xp: w.xp, bonus: Number(w.bonus),
      name: w.name ?? '', airport: w.airport ?? '', state: w.state ?? '', note: w.note ?? '',
      date: w.win_date, ts: new Date(w.created_at).getTime(), by: w.logged_by,
    })),
    acts: actRows.map(a => ({
      id: `${a.user_id}_${a.day}`, by: a.user_id, date: a.day,
      call: a.calls, email: a.emails, text: a.texts, meet: a.meetings,
    })),
  }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: NextRequest) {
  const user = await adminUser()
  if (!user) return deny()

  let body: Record<string, unknown>
  try { body = await req.json() } catch { return bad('Bad JSON') }

  switch (body.op) {
    case 'win.add': {
      const w = (body.win ?? {}) as Record<string, unknown>
      const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : null
      const type = typeof w.type === 'string' && WIN_TYPES.has(w.type) ? w.type : null
      const date = validDay(w.date)
      const value = num(w.value, 0, 1_000_000)
      const xp = num(w.xp, 0, 100_000)
      const bonus = num(w.bonus ?? 0, 0, 100_000)
      const opt = w.opt == null ? null : num(w.opt, 0, 20)
      if (!id || !type || !date || value == null || xp == null || bonus == null || (w.opt != null && opt == null)) {
        return bad('Bad win')
      }
      const { error } = await supabaseAdmin.from('sales_wins').insert({
        id, type, opt: opt == null ? null : Math.round(opt), value, xp: Math.round(xp), bonus,
        name: str(w.name, 80), airport: str(w.airport, 5)?.toUpperCase() ?? null,
        state: str(w.state, 2), note: str(w.note, 200), win_date: date, logged_by: user.id,
      })
      if (error) return NextResponse.json({ error: 'Could not save the win' }, { status: 500 })
      return NextResponse.json({ ok: true, id })
    }

    case 'win.remove': {
      const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : null
      if (!id) return bad('Bad id')
      const { error } = await supabaseAdmin.from('sales_wins').delete().eq('id', id)
      if (error) return NextResponse.json({ error: 'Could not remove the win' }, { status: 500 })
      return NextResponse.json({ ok: true })
    }

    case 'activity.set': {
      const day = validDay(body.day)
      const counts = (['call', 'email', 'text', 'meet'] as const).map(k => num(body[k] ?? 0, 0, 10_000))
      if (!day || counts.some(n => n == null)) return bad('Bad activity')
      const [calls, emails, texts, meetings] = counts.map(n => Math.round(n as number))
      const { error } = await supabaseAdmin.from('sales_activity').upsert({
        user_id: user.id, day, calls, emails, texts, meetings, updated_at: new Date().toISOString(),
      }, { onConflict: 'user_id,day' })
      if (error) return NextResponse.json({ error: 'Could not save taps' }, { status: 500 })
      return NextResponse.json({ ok: true })
    }

    case 'settings.set': {
      const d = (body.data ?? {}) as Record<string, unknown>
      const year = num(d.year, 2026, 2035)
      const touches = num(d.touches, 0, 1000)
      const headStart = validDay(d.headStart)
      const goalsIn = (d.goals ?? {}) as Record<string, unknown>
      const typesIn = (d.types ?? {}) as Record<string, unknown>
      if (year == null || touches == null || !headStart || typeof goalsIn !== 'object' || typeof typesIn !== 'object') {
        return bad('Bad settings')
      }
      const goals: Record<string, number> = {}
      for (const k of ['revenue', 'hangars', 'listings', 'brokers', 'boosts', 'plans', 'members']) {
        const n = num(goalsIn[k] ?? 0, 0, 100_000_000)
        if (n == null) return bad('Bad goal: ' + k)
        goals[k] = n
      }
      const types: Record<string, Record<string, number>> = {}
      for (const [id, raw] of Object.entries(typesIn)) {
        if (!WIN_TYPES.has(id) || !raw || typeof raw !== 'object') continue
        const t: Record<string, number> = {}
        for (const [k, max] of [['value', 1_000_000], ['xp', 100_000], ['bonus', 100_000], ['pct', 100]] as const) {
          const v = (raw as Record<string, unknown>)[k]
          if (v == null) continue
          const n = num(v, 0, max)
          if (n == null) return bad(`Bad ${k} for ${id}`)
          t[k] = n
        }
        types[id] = t
      }
      const data = { year: Math.round(year), headStart, touches: Math.round(touches), goals, types }
      const { error } = await supabaseAdmin.from('sales_settings').upsert({
        id: 'main', data, updated_by: user.id, updated_at: new Date().toISOString(),
      })
      if (error) return NextResponse.json({ error: 'Could not save settings' }, { status: 500 })
      return NextResponse.json({ ok: true, data })
    }

    default:
      return bad('Unknown op')
  }
}
