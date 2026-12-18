/**
 * Google Analytics (GA4) event helper.
 *
 * gtag.js is loaded by app/components/GoogleAnalytics.tsx with
 * strategy="afterInteractive", so a page's first effect can run before
 * window.gtag exists. trackGA waits for it briefly instead of dropping the
 * event. When GA isn't configured (no NEXT_PUBLIC_GA_ID), gtag never
 * appears and the event is silently skipped.
 *
 * The funnel for sellers, in order:
 *   seller_landing_cta  clicked "List your hangar" on /list-your-hangar
 *   sign_up             created an account
 *   begin_listing       opened the listing form
 *   generate_lead       submitted a listing that needs no payment
 *   begin_checkout      submitted a listing and was sent to Stripe
 *   purchase            paid the listing fee
 */

type Gtag = (...args: unknown[]) => void
declare global {
  interface Window { gtag?: Gtag }
}

const WAIT_MS = 250
const MAX_TRIES = 24 // about six seconds

/**
 * Send a GA4 event. `once` makes it fire at most once per browser session
 * under that key, so a reload doesn't count a second signup or purchase.
 */
export function trackGA(
  event: string,
  params: Record<string, unknown> = {},
  opts: { once?: string } = {},
): void {
  if (typeof window === 'undefined') return
  if (window.location.pathname.startsWith('/admin')) return

  const key = opts.once ? `ga:${opts.once}` : null
  try {
    if (key && window.sessionStorage.getItem(key)) return
  } catch { /* private mode: fire anyway */ }

  let tries = 0
  const send = () => {
    if (typeof window.gtag === 'function') {
      try { if (key) window.sessionStorage.setItem(key, '1') } catch { /* ignore */ }
      window.gtag('event', event, params)
      return
    }
    if (++tries < MAX_TRIES) window.setTimeout(send, WAIT_MS)
  }
  send()
}
