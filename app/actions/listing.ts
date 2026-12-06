'use server'

import { supabaseAdmin } from '@/lib/supabase-admin'
import { createServerClient } from '@/lib/supabase-server'
import { redirect } from 'next/navigation'
import { sendEmail, listingSubmittedEmail } from '@/lib/email'
import { getStripe } from '@/lib/stripe'
import { notifyBuyersOfNewListing } from '@/lib/listingAlerts'
import { resolveBrokerProfileId } from '@/lib/auth-broker'
import { after } from 'next/server'
import { notifyAdminsOfNewListing } from '@/lib/adminAlerts'
import { parseLeaseTerm } from '@/lib/leaseTerm'

export type ListingFormData = {
  title: string
  airport_name: string
  airport_code: string
  city: string
  state: string
  property_type: string
  listing_type: string
  ownership_type: string
  asking_price: string
  monthly_lease: string
  // Rentals only: shortest commitment ('month_to_month' | 'six_months' |
  // 'one_year' | 'multi_year'), '' or absent when not stated.
  lease_term?: string
  // Leasehold only — years left on the ground lease
  leasehold_years_remaining: string
  // Recurring costs (apply to homes + land; user can enter 0)
  hoa_monthly: string
  annual_property_tax: string
  // Hangar-specific
  square_feet: string
  door_width: string
  door_height: string
  hangar_depth: string
  // Home/land-specific
  bedrooms: string
  bathrooms: string
  home_sqft: string
  lot_acres: string
  has_runway_access: boolean
  airpark_name: string
  // Amenities (array of short keys — "heat", "power", "wifi", etc.)
  amenities: string[]
  // Address (non-hangar)
  address: string
  zip_code: string
  // Runway
  runway_length_ft: string
  runway_width_ft: string
  runway_surface: string
  description: string
  contact_name: string
  contact_email: string
  contact_phone: string
  hangar_lat: number | null
  hangar_lng: number | null
  // Searchable map coordinates — airport center or pin-drop location
  latitude: number | null
  longitude: number | null
  // When true, save as a draft (no payment, no email, no notifications).
  isDraft?: boolean
  // Per-attempt id from the submit form. A retry of the same attempt gets
  // back the listing that attempt already created instead of a second row.
  clientSubmissionId?: string
}

export type CreateListingResult =
  | {
      id: string
      requiresPayment?: boolean
      checkoutUrl?: string
      amount?: number
      // Set when the id belongs to an earlier attempt with the same
      // clientSubmissionId; the form skips photos the listing already has.
      resumed?: boolean
      existingPhotoCount?: number
    }
  | {
      // Tier cap or other up-front rejection. The form surfaces this as
      // a top-level error and offers the upgrade link.
      error: string
      upgradeUrl?: string
    }

const IS_RENTAL = (t: string) => t === 'lease' || t === 'space'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Stripe Checkout for the one-time listing fee. Sessions expire after 24h, so a resumed attempt gets a fresh one. */
async function createListingFeeCheckout(
  listingId: string,
  title: string,
  amount: number,
  isHangar: boolean,
): Promise<string> {
  const stripe    = getStripe()
  const siteUrl   = process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000'
  const typeLabel = isHangar ? 'hangar' : 'property'

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: [{
      price_data: {
        currency: 'usd',
        unit_amount: amount * 100,
        product_data: {
          name: `Listing Fee: ${title}`,
          description: `One-time fee to publish your ${typeLabel} listing on Hangar Marketplace`,
        },
      },
      quantity: 1,
    }],
    metadata: {
      type:       'listing_fee',
      listing_id: listingId,
    },
    success_url: `${siteUrl}/submit/success?listing=${listingId}`,
    cancel_url:  `${siteUrl}/`,
  })

  return session.url!
}

/**
 * The submit flow inserts the listing first and uploads photos after, so a
 * failure in between (checkout creation, a signed upload URL, the photo
 * record save) leaves a real listing behind while the form says "try
 * again". When the retry carries the same attempt id, hand back that
 * listing rather than inserting a copy.
 */
async function resumeSubmission(
  userId: string,
  submissionId: string,
  title: string,
  isHangar: boolean,
): Promise<CreateListingResult | null> {
  const { data: existing } = await supabaseAdmin
    .from('listings')
    .select('id, status, listing_fee_amount')
    .eq('user_id', userId)
    .eq('client_submission_id', submissionId)
    .maybeSingle()
  if (!existing) return null

  const { count } = await supabaseAdmin
    .from('listing_photos')
    .select('id', { count: 'exact', head: true })
    .eq('listing_id', existing.id)
  const existingPhotoCount = count ?? 0

  if (existing.status !== 'pending_payment') {
    return { id: existing.id, resumed: true, existingPhotoCount }
  }

  const amount = Number(existing.listing_fee_amount)
    || Number(isHangar ? process.env.LISTING_FEE_HANGAR ?? 25 : process.env.LISTING_FEE_HOME ?? 49)
  const checkoutUrl = await createListingFeeCheckout(existing.id, title, amount, isHangar)
  return { id: existing.id, requiresPayment: true, checkoutUrl, amount, resumed: true, existingPhotoCount }
}

/**
 * Returns true if today is before the free-trial cutoff date.
 * LISTING_TRIAL_ENDS should be an ISO date string, e.g. "2026-06-19".
 * If the env var is missing, the trial is considered active (always free).
 */
function isTrialActive(): boolean {
  const trialEnds = process.env.LISTING_TRIAL_ENDS
  if (!trialEnds) return true
  return new Date() < new Date(trialEnds)
}

/**
 * Insert a new listing.
 *
 * Uses supabaseAdmin to bypass RLS — auth is verified via the cookie
 * session first, so only logged-in users can actually insert.
 *
 * Returns the new listing ID. For non-broker, post-trial submissions
 * also returns requiresPayment=true and a Stripe checkoutUrl.
 */
export async function createListing(data: ListingFormData): Promise<CreateListingResult> {
  // Verify the user is logged in
  const serverSupabase = await createServerClient()
  const { data: { user } } = await serverSupabase.auth.getUser()

  if (!user) {
    redirect('/login?next=/submit')
  }

  // SECURITY: never derive broker identity from JWT user_metadata. End
  // users can write to it via supabase.auth.updateUser. The broker_profiles
  // table is the source of truth (admin sets user_id at verification time).
  const brokerProfileId = await resolveBrokerProfileId(user) ?? undefined
  const isBroker        = brokerProfileId !== undefined

  const isHangar = !data.property_type || data.property_type === 'hangar'
  const isHome   = data.property_type === 'airport_home' || data.property_type === 'fly_in_community'
  const isDraft  = data.isDraft === true

  // Idempotent retry: checked before the tier cap so the row the first
  // attempt created does not count against the retry of the same attempt.
  const submissionId = UUID_RE.test(data.clientSubmissionId ?? '') ? data.clientSubmissionId! : null
  if (submissionId) {
    const resumed = await resumeSubmission(user.id, submissionId, data.title, isHangar)
    if (resumed) return resumed
  }

  // Tier listing-count cap. Drafts and broker-owned listings bypass —
  // brokers have their own seat-based pricing on broker_profiles, and
  // a saved draft hasn't materially used a "slot" yet (lots of churn).
  if (!isDraft && !isBroker) {
    const { canCreateAnotherListing } = await import('@/lib/host-tier')
    const cap = await canCreateAnotherListing(user.id)
    if (!cap.ok) {
      return {
        error:      cap.reason,
        upgradeUrl: '/pricing/host',
      }
    }
  }

  // ── Determine status & fee ───────────────────────────────────────────────
  //
  // Drafts skip every monetization + review decision: they're always stored as
  // 'draft' regardless of broker/trial status. The user explicitly comes back
  // and clicks Publish to kick off the real flow.
  const trialFree       = !isDraft && !isBroker && isTrialActive()
  const paymentRequired = !isDraft && !isBroker && !isTrialActive()

  const feeAmountDollars = isHangar
    ? Number(process.env.LISTING_FEE_HANGAR ?? 25)
    : Number(process.env.LISTING_FEE_HOME   ?? 49)

  const initialStatus =
    isDraft          ? 'draft'            :
    isBroker         ? 'approved'         :
    paymentRequired  ? 'pending_payment'  : 'pending'

  // Accept literal 0 for HOA/tax (empty string → null, "0" → 0).
  const parseOptionalNumber = (s: string): number | null => {
    if (s == null || s === '') return null
    const n = Number(s)
    return Number.isFinite(n) ? n : null
  }

  // Sanitize amenities: unique, non-empty strings, capped at 40 entries.
  const cleanAmenities = Array.isArray(data.amenities)
    ? Array.from(new Set(
        data.amenities
          .map(a => typeof a === 'string' ? a.trim() : '')
          .filter(Boolean),
      )).slice(0, 40)
    : []

  // ── Insert listing ───────────────────────────────────────────────────────
  const { data: listing, error } = await supabaseAdmin
    .from('listings')
    .insert([{
      user_id:          user.id,
      title:            data.title,
      airport_name:     data.airport_name,
      airport_code:     data.airport_code,
      city:             data.city,
      state:            data.state,
      property_type:    data.property_type || 'hangar',
      listing_type:     data.listing_type,
      ownership_type:   data.ownership_type,
      asking_price:     data.listing_type === 'sale' && data.asking_price
                          ? Number(data.asking_price) : null,
      monthly_lease:    IS_RENTAL(data.listing_type) && data.monthly_lease
                          ? Number(data.monthly_lease) : null,
      lease_term:       parseLeaseTerm(data.lease_term, data.listing_type),
      hoa_monthly:         parseOptionalNumber(data.hoa_monthly),
      annual_property_tax: parseOptionalNumber(data.annual_property_tax),
      amenities:           cleanAmenities,
      // Only persist leasehold_years_remaining when ownership is leasehold —
      // otherwise clear any stale value from a previous edit.
      leasehold_years_remaining: data.ownership_type === 'leasehold'
                                   ? parseOptionalNumber(data.leasehold_years_remaining)
                                   : null,
      // Hangar-specific
      square_feet:      isHangar && data.square_feet  ? Number(data.square_feet)  : null,
      door_width:       isHangar && data.door_width   ? Number(data.door_width)   : null,
      door_height:      isHangar && data.door_height  ? Number(data.door_height)  : null,
      hangar_depth:     isHangar && data.hangar_depth ? Number(data.hangar_depth) : null,
      // Home/land-specific
      bedrooms:         isHome && data.bedrooms    ? Number(data.bedrooms)    : null,
      bathrooms:        isHome && data.bathrooms   ? Number(data.bathrooms)   : null,
      home_sqft:        isHome && data.home_sqft   ? Number(data.home_sqft)   : null,
      lot_acres:        data.lot_acres             ? Number(data.lot_acres)   : null,
      has_runway_access: data.has_runway_access ?? false,
      airpark_name:     data.airpark_name || null,
      // Address
      address:          !isHangar && data.address  ? data.address.trim()  : null,
      zip_code:         !isHangar && data.zip_code ? data.zip_code.trim() : null,
      // Runway
      runway_length_ft: data.runway_length_ft ? Number(data.runway_length_ft) : null,
      runway_width_ft:  data.runway_width_ft  ? Number(data.runway_width_ft)  : null,
      runway_surface:   data.runway_surface   || null,
      description:      data.description  || null,
      contact_name:     data.contact_name,
      contact_email:    data.contact_email,
      contact_phone:    data.contact_phone || null,
      status:           initialStatus,
      trial_listing:    trialFree,
      listing_fee_amount: paymentRequired ? feeAmountDollars : null,
      broker_profile_id: isBroker && brokerProfileId ? brokerProfileId : null,
      hangar_lat:       data.hangar_lat,
      hangar_lng:       data.hangar_lng,
      latitude:         data.latitude,
      longitude:        data.longitude,
      client_submission_id: submissionId,
    }])
    .select('id')
    .single()

  if (error || !listing) {
    // Two requests for the same attempt raced past the lookup above; the
    // unique index stopped this one, so return the row the other made.
    if (error?.code === '23505' && submissionId) {
      const resumed = await resumeSubmission(user.id, submissionId, data.title, isHangar)
      if (resumed) return resumed
    }
    throw new Error(error?.message ?? 'Failed to save listing.')
  }

  // ── Draft path — skip payment, email, and buyer alerts ──────────────────
  // The user can resume editing from the "My Drafts" section of the dashboard
  // and only trigger the full flow when they click Publish.
  if (isDraft) {
    return { id: listing.id }
  }

  // ── Payment required — create Stripe Checkout ────────────────────────────
  if (paymentRequired) {
    const checkoutUrl = await createListingFeeCheckout(listing.id, data.title, feeAmountDollars, isHangar)
    return {
      id:              listing.id,
      requiresPayment: true,
      checkoutUrl,
      amount:          feeAmountDollars,
    }
  }

  // ── Free path (broker or trial) — send confirmation email ───────────────
  // Brokers get auto-approved; skip the "under review" email for them
  if (!isBroker) {
    const emailData = listingSubmittedEmail({
      name:        data.contact_name,
      title:       data.title,
      airportCode: data.airport_code,
    })
    await sendEmail({ to: data.contact_email, ...emailData }).catch(e =>
      console.error('[createListing] submission email failed:', e)
    )
  }

  // Broker listings go live immediately, so trigger nearby-buyer alerts now.
  // Non-broker trial listings wait for admin approval before alerts fire;
  // that path lives in the admin approval handler (see admin approve action).
  if (isBroker && data.latitude != null && data.longitude != null) {
    void notifyBuyersOfNewListing(listing.id)
      .catch(e => console.error('[createListing] buyer alert failed:', e))
  }

  // ── Tell the admin ──────────────────────────────────────────────────────
  // A trial listing is now waiting in the review queue; a broker listing is
  // already live. Paid listings are announced by the Stripe webhook instead,
  // once the fee clears. after() keeps the function alive past the response
  // so the email actually leaves on Vercel.
  after(() =>
    notifyAdminsOfNewListing(listing.id)
      .catch(e => console.error('[createListing] admin notify failed:', e))
  )

  return { id: listing.id }
}

/**
 * Server action called by the submit page to find out trial / fee info.
 * This keeps the env vars server-side; the client just gets booleans + numbers.
 */
export async function getListingFeeInfo(): Promise<{
  trialActive:       boolean
  trialEnds:         string | null
  feeHangar:         number
  feeHome:           number
  isVerifiedBroker:  boolean
}> {
  const trialEnds = process.env.LISTING_TRIAL_ENDS ?? null

  // Best-effort broker check. If the cookie session isn't available (e.g. the
  // page is being prerendered), we fall through to false — the banner is
  // purely cosmetic and not a security boundary. Even so, source the answer
  // from broker_profiles rather than the user-editable is_broker metadata,
  // for consistency with the rest of the app.
  let isVerifiedBroker = false
  try {
    const supabase = await createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    isVerifiedBroker = (await resolveBrokerProfileId(user)) !== null
  } catch {
    /* non-fatal */
  }

  return {
    trialActive: isTrialActive(),
    trialEnds,
    feeHangar:   Number(process.env.LISTING_FEE_HANGAR ?? 25),
    feeHome:     Number(process.env.LISTING_FEE_HOME   ?? 49),
    isVerifiedBroker,
  }
}
