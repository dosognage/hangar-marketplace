/**
 * Meta (Facebook/Instagram) Pixel helpers.
 *
 * The base snippet is rendered by app/components/MetaPixel.tsx, only in
 * production and only for visitors outside the EEA, UK and Switzerland, and
 * it stands down when the browser sends Global Privacy Control. When it is
 * not on the page, window.fbq is undefined and every call here is a no-op.
 */

export const META_PIXEL_ID = '1074624588986566'

// EEA + UK + Switzerland: the pixel would need opt-in consent there, and
// Hangar Marketplace serves US airports, so it simply doesn't load.
export const META_PIXEL_BLOCKED_COUNTRIES = new Set([
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR',
  'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK',
  'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'GB', 'CH',
])

// Pages that never report to Meta.
export function isPixelExcludedPath(pathname: string): boolean {
  return pathname.startsWith('/admin')
}

type Fbq = (...args: unknown[]) => void
declare global {
  interface Window { fbq?: Fbq }
}

/**
 * Send a standard event. `once` makes it fire at most once per browser
 * session under that key, so a page reload doesn't count a second signup
 * or purchase.
 */
export function trackMeta(
  event: string,
  params: Record<string, unknown> = {},
  opts: { once?: string; eventID?: string } = {},
): void {
  if (typeof window === 'undefined' || typeof window.fbq !== 'function') return
  if (isPixelExcludedPath(window.location.pathname)) return
  if (opts.once) {
    try {
      const key = `meta-pixel:${opts.once}`
      if (window.sessionStorage.getItem(key)) return
      window.sessionStorage.setItem(key, '1')
    } catch { /* private mode: fire anyway */ }
  }
  if (opts.eventID) window.fbq('track', event, params, { eventID: opts.eventID })
  else window.fbq('track', event, params)
}
