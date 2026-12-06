'use client'

/**
 * AirportMap: the airport diagram with the hangar pin.
 *
 * Geometry comes from our own cache (lib/airportDiagram.ts), never straight
 * from OpenStreetMap: the listing page passes it in already loaded, and the
 * submit and edit forms ask /api/airport-diagram. The map draws runways,
 * taxiways, aprons, hangars and runway numbers on a plain background, like an
 * FAA airport diagram.
 *
 * When an airport has no diagram (OpenStreetMap has nothing mapped there, or
 * it is not cached yet), the map shows street tiles centered on the hangar
 * pin or the airport instead. It never shows an error box to a buyer.
 *
 * In editable mode, clicking places or moves the hangar pin and the parent
 * gets the lat/lng through onLocationSelect.
 *
 * Must be loaded with next/dynamic + ssr:false because Leaflet requires window.
 */

import { useEffect, useMemo, useState, useCallback } from 'react'
import { MapContainer, TileLayer, GeoJSON, Marker, useMap, useMapEvents } from 'react-leaflet'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { AirportDiagramResult, DiagramProps } from '@/lib/airportDiagram'

// ── Hangar pin icon ───────────────────────────────────────────────────────────
const HANGAR_ICON = L.divIcon({
  html: `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="44" viewBox="0 0 32 44">
    <path d="M16 0C7.16 0 0 7.16 0 16c0 10.67 16 28 16 28S32 26.67 32 16C32 7.16 24.84 0 16 0z"
      fill="#2563eb" stroke="#1d4ed8" stroke-width="1.5"/>
    <rect x="8" y="11" width="16" height="10" rx="1" fill="white" opacity="0.95"/>
    <path d="M8 13 Q16 8 24 13" fill="white" opacity="0.95" stroke="none"/>
    <rect x="13" y="15" width="6" height="6" rx="0.5" fill="#2563eb"/>
  </svg>`,
  className: '',
  iconSize: [32, 44],
  iconAnchor: [16, 44],
  popupAnchor: [0, -46],
})

// ── Diagram styling (FAA diagram look: dark runways, gray taxiways) ───────────
function featureStyle(feature?: GeoJSON.Feature): L.PathOptions {
  const kind = (feature?.properties as DiagramProps | undefined)?.kind
  switch (kind) {
    case 'runway':
      return { color: '#111827', weight: 0.5, fillColor: '#1f2937', fillOpacity: 1, fill: true }
    case 'taxiway':
      return { color: '#94a3b8', weight: 5, opacity: 1, lineCap: 'round', lineJoin: 'round', fill: false }
    case 'apron':
      return { color: '#cbd5e1', weight: 1, fillColor: '#e2e8f0', fillOpacity: 1, fill: true }
    case 'helipad':
      return { color: '#94a3b8', weight: 1, fillColor: '#e5e7eb', fillOpacity: 1, fill: true }
    case 'hangar':
    case 'terminal':
      return { color: '#93c5fd', weight: 1, fillColor: '#dbeafe', fillOpacity: 1, fill: true }
    default:
      return { color: '#cbd5e1', weight: 1, fillColor: '#f1f5f9', fillOpacity: 1, fill: true }
  }
}

function runwayLabel(feature: GeoJSON.Feature, latlng: L.LatLng): L.Layer {
  const text = String((feature.properties as DiagramProps | undefined)?.text ?? '')
  return L.marker(latlng, {
    interactive: false,
    keyboard: false,
    icon: L.divIcon({
      className: '',
      html: `<span style="display:inline-block;transform:translate(-50%,-50%);padding:1px 4px;border:1px solid #111827;border-radius:3px;background:#fff;color:#111827;font:700 11px/1.2 ui-sans-serif,system-ui,-apple-system,sans-serif;white-space:nowrap">${text.replace(/[^0-9A-Z]/g, '')}</span>`,
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    }),
  })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Fit the view to the diagram (and the pin, if any) whenever they change. */
function FitView({ bounds, center, zoom }: { bounds: L.LatLngBounds | null; center: [number, number] | null; zoom: number }) {
  const map = useMap()
  useEffect(() => {
    if (bounds && bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 17 })
    else if (center) map.setView(center, zoom)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bounds?.toBBoxString(), center?.[0], center?.[1], zoom, map])
  return null
}

/**
 * Leaflet caches its container size on first render. Inside a layout that has
 * not settled yet (common with dynamic imports) it caches 0x0 and never
 * paints, so recompute on mount, after a tick, and on resize.
 */
function InvalidateSizeOnMount() {
  const map = useMap()
  useEffect(() => {
    const fire = () => map.invalidateSize()
    fire()
    const t1 = setTimeout(fire, 50)
    const t2 = setTimeout(fire, 250)
    window.addEventListener('resize', fire)
    return () => {
      clearTimeout(t1)
      clearTimeout(t2)
      window.removeEventListener('resize', fire)
    }
  }, [map])
  return null
}

function ClickHandler({ onLocationSelect }: { onLocationSelect: (lat: number, lng: number) => void }) {
  useMapEvents({ click(e) { onLocationSelect(e.latlng.lat, e.latlng.lng) } })
  return null
}

// ── Props ─────────────────────────────────────────────────────────────────────
type Props = {
  icao: string
  /** Diagram already loaded on the server (listing page). Skips the fetch when usable. */
  diagram?: AirportDiagramResult | null
  savedLat?: number | null
  savedLng?: number | null
  /** Where to center the street map when the airport has no diagram. */
  centerLat?: number | null
  centerLng?: number | null
  editable?: boolean
  onLocationSelect?: (lat: number, lng: number) => void
  height?: string
  /** Hide the +/- zoom buttons on mobile screens (768 px and under). Defaults to false. */
  hideZoomMobile?: boolean
}

type Phase = 'loading' | 'ready' | 'failed'

/** A server-provided diagram is final unless it says "not cached yet" or "failed". */
const isSettled = (d: AirportDiagramResult | null | undefined) =>
  !!d && (d.status === 'ok' || d.status === 'empty' || d.status === 'unknown_airport')

async function loadDiagram(code: string, signal: AbortSignal): Promise<AirportDiagramResult> {
  let lastError: unknown
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`/api/airport-diagram?code=${encodeURIComponent(code)}`, { signal })
      if (res.ok) return await res.json()
      lastError = new Error(`HTTP ${res.status}`)
    } catch (e) {
      if (signal.aborted) throw e
      lastError = e
    }
    await new Promise(r => setTimeout(r, 1500))
  }
  throw lastError
}

// ── Main component ────────────────────────────────────────────────────────────
export default function AirportMap({
  icao,
  diagram,
  savedLat,
  savedLng,
  centerLat,
  centerLng,
  editable = false,
  onLocationSelect,
  height = '420px',
  hideZoomMobile = false,
}: Props) {
  const code = icao.trim().toUpperCase()
  const provided = diagram && diagram.code === code.replace(/[^A-Z0-9]/g, '') ? diagram : null

  const [result, setResult] = useState<AirportDiagramResult | null>(isSettled(provided) ? provided! : null)
  const [phase, setPhase] = useState<Phase>(isSettled(provided) ? 'ready' : 'loading')
  const [markerPos, setMarkerPos] = useState<[number, number] | null>(
    savedLat != null && savedLng != null ? [savedLat, savedLng] : null,
  )
  // The pin as first loaded. Framing uses this, not the live pin, so moving
  // the pin in the editor does not make the map jump.
  const [initialPin] = useState<[number, number] | null>(markerPos)

  // Load from our API when the server did not hand us a usable diagram.
  useEffect(() => {
    if (!code) { setResult(null); setPhase('ready'); return }
    if (isSettled(provided)) { setResult(provided!); setPhase('ready'); return }

    const ctrl = new AbortController()
    setPhase('loading')
    loadDiagram(code, ctrl.signal)
      .then(r => { setResult(r); setPhase('ready') })
      .catch(() => { if (!ctrl.signal.aborted) { setResult(provided ?? null); setPhase('failed') } })
    return () => ctrl.abort()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code])

  useEffect(() => {
    if (savedLat != null && savedLng != null) setMarkerPos([savedLat, savedLng])
  }, [savedLat, savedLng])

  const handleMapClick = useCallback((lat: number, lng: number) => {
    setMarkerPos([lat, lng])
    onLocationSelect?.(lat, lng)
  }, [onLocationSelect])

  const hasDiagram = result?.status === 'ok' && !!result.geojson

  const diagramBounds = useMemo(() => {
    if (!hasDiagram || !result?.bbox) return null
    const [s, w, n, e] = result.bbox
    const b = L.latLngBounds([s, w], [n, e])
    if (initialPin) b.extend(initialPin)
    return b
  }, [hasDiagram, result?.bbox, initialPin])

  // Street-map fallback center: the pin, then the airport, then the caller's hint.
  const fallbackCenter: [number, number] | null =
    initialPin ??
    (result?.center ? [result.center.lat, result.center.lng] : null) ??
    (centerLat != null && centerLng != null ? [centerLat, centerLng] : null) ??
    markerPos

  const showTiles = !hasDiagram && phase !== 'loading' && fallbackCenter != null
  const unknownAirport = phase !== 'loading' && result?.status === 'unknown_airport' && !fallbackCenter

  const overlay = (() => {
    if (phase === 'loading') return (
      <div style={overlayStyle}>
        <div style={spinnerStyle} />
        <p style={{ margin: '0.75rem 0 0', color: '#6b7280', fontSize: '0.875rem' }}>
          Loading airport diagram for {code}…
        </p>
      </div>
    )
    if (!code) return (
      <div style={overlayStyle}>
        <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>🛫</div>
        <p style={{ margin: 0, color: '#9ca3af', fontSize: '0.875rem' }}>Enter an airport code to load the airport diagram.</p>
      </div>
    )
    if (unknownAirport) return (
      <div style={overlayStyle}>
        <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>✈️</div>
        <p style={{ margin: 0, color: '#6b7280', fontSize: '0.875rem', textAlign: 'center', maxWidth: '280px' }}>
          We could not find <strong>{code}</strong>. Check the airport code above.
        </p>
      </div>
    )
    if (!hasDiagram && !fallbackCenter) return (
      <div style={overlayStyle}>
        <div style={{ fontSize: '2rem', marginBottom: '0.5rem' }}>✈️</div>
        <p style={{ margin: 0, color: '#6b7280', fontSize: '0.875rem', textAlign: 'center', maxWidth: '280px' }}>
          The airport diagram for <strong>{code}</strong> is not available right now.
        </p>
      </div>
    )
    return null
  })()

  return (
    <div
      className={hideZoomMobile ? 'hide-zoom-mobile' : undefined}
      style={{ position: 'relative', width: '100%', height, borderRadius: '8px', overflow: 'hidden', border: '1px solid #e5e7eb' }}
    >
      <MapContainer
        center={fallbackCenter ?? [39.5, -98.35]}
        zoom={fallbackCenter ? 15 : 4}
        style={{ width: '100%', height: '100%', background: '#f8fafc' }}
        scrollWheelZoom={editable}
        zoomControl
        attributionControl={false}
      >
        <InvalidateSizeOnMount />
        <FitView bounds={diagramBounds} center={showTiles ? fallbackCenter : null} zoom={16} />

        {showTiles && (
          <TileLayer url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png" maxZoom={19} />
        )}

        {editable && <ClickHandler onLocationSelect={handleMapClick} />}

        {hasDiagram && result?.geojson && (
          <GeoJSON
            key={`${result.ident}-${result.fetchedAt}`}
            data={result.geojson}
            style={featureStyle}
            pointToLayer={runwayLabel}
            interactive={false}
          />
        )}

        {markerPos && (
          <Marker
            position={markerPos}
            icon={HANGAR_ICON}
            draggable={editable}
            eventHandlers={editable ? {
              dragend(e) {
                const latlng = e.target.getLatLng()
                setMarkerPos([latlng.lat, latlng.lng])
                onLocationSelect?.(latlng.lat, latlng.lng)
              },
            } : {}}
          />
        )}
      </MapContainer>

      {overlay && (
        <div style={{
          position: 'absolute', inset: 0, zIndex: 1000,
          backgroundColor: 'rgba(248,250,252,0.92)',
          display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
          borderRadius: '8px',
        }}>
          {overlay}
        </div>
      )}

      {editable && (hasDiagram || showTiles) && (
        <div style={{
          position: 'absolute', bottom: '12px', left: '50%', transform: 'translateX(-50%)',
          zIndex: 999, backgroundColor: 'rgba(17,24,39,0.8)', color: 'white',
          padding: '0.4rem 0.85rem', borderRadius: '20px',
          fontSize: '0.75rem', fontWeight: '500', pointerEvents: 'none', whiteSpace: 'nowrap',
        }}>
          {markerPos ? 'Drag the pin or click to move it' : 'Click to place your hangar'}
        </div>
      )}

      {showTiles && (
        <div style={{
          position: 'absolute', top: '10px', left: '50%', transform: 'translateX(-50%)',
          zIndex: 999, backgroundColor: 'rgba(255,255,255,0.92)',
          border: '1px solid #e5e7eb', borderRadius: '20px',
          padding: '0.3rem 0.85rem', fontSize: '0.72rem', color: '#6b7280',
          fontWeight: '500', pointerEvents: 'none', whiteSpace: 'nowrap',
        }}>
          {result?.status === 'empty' ? `No airport diagram mapped for ${code}` : `Airport diagram for ${code} coming soon`}
        </div>
      )}

      {(hasDiagram || showTiles) && (
        <div style={{
          position: 'absolute', bottom: 0, right: 0, zIndex: 999,
          backgroundColor: 'rgba(255,255,255,0.7)',
          fontSize: '0.6rem', color: '#6b7280', padding: '2px 6px',
        }}>
          © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" style={{ color: '#6b7280' }}>OpenStreetMap</a> contributors
        </div>
      )}

      <style>{`@keyframes airport-spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  )
}

// ── Style constants ───────────────────────────────────────────────────────────
const overlayStyle: React.CSSProperties = {
  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
}

const spinnerStyle: React.CSSProperties = {
  width: '32px', height: '32px',
  border: '3px solid #e5e7eb', borderTopColor: '#2563eb',
  borderRadius: '50%', animation: 'airport-spin 0.8s linear infinite',
}
