'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { trackMeta } from '@/lib/meta-pixel'

/** Sends a Meta PageView on first load and on every client-side navigation. */
export default function MetaPixelPageViews() {
  const pathname = usePathname()
  useEffect(() => {
    trackMeta('PageView')
  }, [pathname])
  return null
}
