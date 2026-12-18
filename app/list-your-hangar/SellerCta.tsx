'use client'

import Link from 'next/link'
import { trackGA } from '@/lib/analytics'

/** The "List your hangar" button. Reports the click to Google Analytics. */
export default function SellerCta({
  href,
  label,
  position,
}: {
  href: string
  label: string
  position: 'hero' | 'bottom'
}) {
  return (
    <Link
      href={href}
      onClick={() => trackGA('seller_landing_cta', { position })}
      style={{
        display: 'inline-block',
        padding: '0.9rem 1.75rem',
        backgroundColor: '#1a3a5c',
        color: 'white',
        borderRadius: '8px',
        textDecoration: 'none',
        fontWeight: 700,
        fontSize: '1rem',
      }}
    >
      {label}
    </Link>
  )
}
