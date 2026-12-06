/**
 * Everything that should happen when a listing becomes visible to buyers,
 * whichever path got it there:
 *   - an admin approved it (PATCH /api/admin/listings)
 *   - the seller paid the listing fee and it published on payment (Stripe webhook)
 *
 * 1. Email the seller that the listing is live, and ping their bell.
 * 2. Email seekers with an active hangar request at the same airport.
 * 3. Email buyers whose home airport is within 50 nm (lib/listingAlerts).
 *
 * Each step is best effort: one failure is logged and never stops the rest.
 * Callers run this inside after() so the response is not held up.
 */

import { supabaseAdmin } from './supabase-admin'
import { sendEmail, listingApprovedEmail, newListingAtAirportEmail } from './email'
import { createNotification } from './notifications'
import { notifyBuyersOfNewListing } from './listingAlerts'

export async function announceListingLive(listingId: string): Promise<void> {
  const { data: listing, error } = await supabaseAdmin
    .from('listings')
    .select('id, title, user_id, contact_name, contact_email, airport_code, airport_name, listing_type, asking_price, monthly_lease, latitude, longitude')
    .eq('id', listingId)
    .single()

  if (error || !listing) {
    console.error('[listingGoLive] listing lookup failed:', error?.message ?? 'no row')
    return
  }

  // ── 1. Seller ──────────────────────────────────────────────────────────────
  const sellerEmail = listingApprovedEmail({
    name:      listing.contact_name,
    title:     listing.title,
    listingId: listing.id,
  })
  await sendEmail({ to: listing.contact_email, ...sellerEmail }).catch(e =>
    console.error('[listingGoLive] seller email failed:', e),
  )

  if (listing.user_id) {
    await createNotification({
      userId: listing.user_id,
      type:   'listing_approved',
      title:  `Your listing "${listing.title}" is live!`,
      body:   'Buyers can now find and contact you through your listing.',
      link:   `/listing/${listing.id}`,
    }).catch(e => console.error('[listingGoLive] seller notification failed:', e))
  }

  // ── 2. Seekers with an active request at this airport ──────────────────────
  if (listing.airport_code) {
    try {
      const { data: activeRequests } = await supabaseAdmin
        .from('hangar_requests')
        .select('contact_name, contact_email')
        .eq('airport_code', listing.airport_code)
        .eq('status', 'active')

      if (activeRequests && activeRequests.length > 0) {
        const emails = activeRequests.map(r => r.contact_email)
        const { data: subs } = await supabaseAdmin
          .from('email_subscribers')
          .select('email, unsubscribe_token')
          .in('email', emails)
          .is('unsubscribed_at', null)

        const tokenMap = Object.fromEntries((subs ?? []).map(s => [s.email, s.unsubscribe_token]))
        const price = listing.asking_price ?? listing.monthly_lease ?? null

        for (const req of activeRequests) {
          const { subject, html } = newListingAtAirportEmail({
            seekerName:   req.contact_name,
            airportCode:  listing.airport_code,
            airportName:  listing.airport_name ?? listing.airport_code,
            listingTitle: listing.title,
            listingId:    listing.id,
            listingType:  listing.listing_type ?? 'lease',
            price:        price != null ? Number(price) : null,
            unsubToken:   tokenMap[req.contact_email] ?? 'unsubscribe',
          })
          await sendEmail({ to: req.contact_email, subject, html }).catch(e =>
            console.error('[listingGoLive] seeker alert failed:', e),
          )
        }
        console.log(`[listingGoLive] notified ${activeRequests.length} seekers at ${listing.airport_code}`)
      }
    } catch (e) {
      console.error('[listingGoLive] seeker alerts failed:', e)
    }
  }

  // ── 3. Buyers within 50 nm ─────────────────────────────────────────────────
  if (listing.latitude != null && listing.longitude != null) {
    await notifyBuyersOfNewListing(listing.id).catch(e =>
      console.error('[listingGoLive] nearby-buyer alert failed:', e),
    )
  }
}
