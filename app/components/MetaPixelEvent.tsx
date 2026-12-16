'use client'

import { useEffect } from 'react'
import { trackMeta } from '@/lib/meta-pixel'

/**
 * Drop on a server-rendered page to send one Meta event when it loads,
 * e.g. CompleteRegistration on the "check your email" page after signup.
 */
export default function MetaPixelEvent({
  event,
  params,
  once,
  eventID,
}: {
  event: string
  params?: Record<string, unknown>
  once?: string
  eventID?: string
}) {
  useEffect(() => {
    trackMeta(event, params ?? {}, { once, eventID })
    // Fire once per mount; the props are fixed for a given page render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}
