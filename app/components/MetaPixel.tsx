import { headers } from 'next/headers'
import { META_PIXEL_ID, META_PIXEL_BLOCKED_COUNTRIES } from '@/lib/meta-pixel'

/**
 * Meta Pixel base code, rendered in <head> as a plain inline script so
 * window.fbq exists before any page's event code runs. Page views are sent
 * by MetaPixelPageViews on every route change, not here.
 *
 * Production only. Skipped for EEA/UK/CH visitors (Vercel geo header), and
 * the script itself stands down on /admin and when the browser sends
 * Global Privacy Control. Automatic button-click events are off: only
 * page views and the events we send on purpose reach Meta.
 */
export default async function MetaPixel() {
  if (process.env.VERCEL_ENV !== 'production') return null
  const country = (await headers()).get('x-vercel-ip-country')?.toUpperCase()
  if (country && META_PIXEL_BLOCKED_COUNTRIES.has(country)) return null

  const snippet = `
(function(){
  if (navigator.globalPrivacyControl) return;
  if (location.pathname.indexOf('/admin') === 0) return;
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
  n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
  document,'script','https://connect.facebook.net/en_US/fbevents.js');
  fbq('set', 'autoConfig', false, '${META_PIXEL_ID}');
  fbq('init', '${META_PIXEL_ID}');
})();`

  return <script id="meta-pixel" dangerouslySetInnerHTML={{ __html: snippet }} />
}
