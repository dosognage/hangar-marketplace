'use client'

/**
 * AirportMapClient — thin client wrapper around AirportMap.
 *
 * next/dynamic with ssr:false cannot be used in Server Components (Next.js 16+).
 * This 'use client' wrapper owns the dynamic import so server pages can simply
 * import AirportMapClient without violating that rule.
 */

import dynamic from 'next/dynamic'
import type { AirportDiagramResult } from '@/lib/airportDiagram'

const AirportMap = dynamic(() => import('./AirportMap'), {
  ssr: false,
  // Same footprint as the map, so the page does not jump when it mounts.
  loading: () => <div style={{ width: '100%', height: '360px', backgroundColor: '#f8fafc', borderRadius: '8px', border: '1px solid #e5e7eb' }} />,
})

export type AirportMapClientProps = {
  icao: string
  /** Diagram loaded on the server; the map draws it without a network call. */
  diagram?: AirportDiagramResult | null
  centerLat?: number | null
  centerLng?: number | null
  savedLat?: number | null
  savedLng?: number | null
  editable?: boolean
  onLocationSelect?: (lat: number, lng: number) => void
  height?: string
  hideZoomMobile?: boolean
}

export default function AirportMapClient(props: AirportMapClientProps) {
  return <AirportMap {...props} />
}
