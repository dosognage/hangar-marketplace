/**
 * /admin/sales: the Sales flight deck (gamified sales tracker).
 *
 * A self-contained page (its own look, no site header or analytics), served
 * as-is from deck.html next to this file. All data goes through
 * /api/admin/sales. The proxy already limits /admin to ADMIN_EMAILS;
 * checked again here.
 */

import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { NextResponse } from 'next/server'
import { createServerClient } from '@/lib/supabase-server'
import { isAdminUser } from '@/lib/auth-admin'

export const dynamic = 'force-dynamic'

let cached: string | null = null

export async function GET(req: Request) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.redirect(new URL('/login?next=/admin/sales', req.url))
  if (!isAdminUser(user)) return NextResponse.redirect(new URL('/', req.url))

  if (!cached || process.env.NODE_ENV !== 'production') {
    // next.config.ts traces this file into the deployment (outputFileTracingIncludes).
    cached = await readFile(path.join(process.cwd(), 'app', 'admin', 'sales', 'deck.html'), 'utf8')
  }
  return new NextResponse(cached, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  })
}
