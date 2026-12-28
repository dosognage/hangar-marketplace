'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { trackGA } from '@/lib/analytics'
import { OWNER_FREE_THROUGH } from '@/lib/listingPromo'

/**
 * One-line offer under the header: owners list free through the date in
 * lib/listingPromo.ts. The layout renders it only while the offer is on.
 *
 * Shown on the public pages people land on. Left off the listing form, sign
 * in, admin and account pages, where it would interrupt someone mid-task.
 * globals.css raises --header-h while it is on screen, so the full-height
 * map pages still fit.
 */
const SHOW_ON = [
  /^\/$/,
  /^\/airport-homes(\/|$)/,
  /^\/hangars\//,
  /^\/listing\/[^/]+$/,
  /^\/requests$/,
  /^\/brokers$/,
  /^\/blog(\/|$)/,
  /^\/about$/,
  /^\/pricing(\/|$)/,
]

export default function OwnerPromoStrip() {
  const pathname = usePathname()
  if (!SHOW_ON.some(re => re.test(pathname))) return null

  return (
    <Link
      href="/list-your-hangar"
      className="promo-strip"
      onClick={() => trackGA('owner_promo_strip', { page: pathname })}
    >
      <span>
        <strong>Hangar owners:</strong> list free through {OWNER_FREE_THROUGH}
      </span>
      <span className="promo-strip-cta">List yours →</span>
    </Link>
  )
}
