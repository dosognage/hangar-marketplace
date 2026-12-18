'use client'

import { useEffect } from 'react'
import { trackMeta } from '@/lib/meta-pixel'
import { trackGA } from '@/lib/analytics'

/**
 * Drop on a server-rendered page to send one event to Google Analytics
 * and/or Meta when it loads, e.g. sign_up + CompleteRegistration on the
 * "check your email" page after signup. `once` keeps a reload from
 * counting twice (each tool keeps its own record).
 */
export default function AnalyticsEvent({
  ga,
  meta,
  once,
}: {
  ga?: { event: string; params?: Record<string, unknown> }
  meta?: { event: string; params?: Record<string, unknown>; eventID?: string }
  once?: string
}) {
  useEffect(() => {
    if (ga) trackGA(ga.event, ga.params ?? {}, { once })
    if (meta) trackMeta(meta.event, meta.params ?? {}, { once, eventID: meta.eventID })
    // Fire once per mount; the props are fixed for a given page render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}
