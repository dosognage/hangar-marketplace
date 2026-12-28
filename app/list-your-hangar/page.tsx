/**
 * /list-your-hangar
 *
 * Landing page for hangar owners, built for the Meta seller ads (which used
 * to drop owners on the buyer-facing browse page). One job: get an owner
 * from the ad to the listing form.
 *
 * Logged-out visitors go to signup with next=/submit, so after confirming
 * their email they come back to the form. Signed-in visitors go straight
 * to /submit.
 *
 * The example card is the newest live hangar listing, read at request
 * time, so the page never shows a listing that has come down.
 */

import type { Metadata } from 'next'
import Link from 'next/link'
import { MapPin, Map as MapIcon, Bell, MessageSquare, Eye, Share2 } from 'lucide-react'
import { createServerClient } from '@/lib/supabase-server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { getListingFeeInfo } from '@/app/actions/listing'
import { ownerListingsFree, OWNER_FREE_THROUGH, OWNER_FREE_THROUGH_LONG } from '@/lib/listingPromo'
import AnalyticsEvent from '@/app/components/AnalyticsEvent'
import SellerCta from './SellerCta'

// Reads auth cookies and live listings on every request.
export const dynamic = 'force-dynamic'

export function generateMetadata(): Metadata {
  return {
    title: ownerListingsFree() ? 'List Your Hangar Free' : 'List Your Hangar for Sale or Lease',
    description: ownerListingsFree()
      ? `Sell or lease your hangar to pilots searching your airport. Free for owners through ${OWNER_FREE_THROUGH_LONG}. No commission on the sale.`
      : 'Sell or lease your hangar to pilots searching your airport. One-time listing fee, no commission on the sale. Brokers list free.',
  }
}

const PHOTO_BUCKET = 'listing-photos'

type Example = {
  id: string
  title: string
  airport_code: string | null
  city: string | null
  state: string | null
  listing_type: string
  asking_price: number | null
  monthly_lease: number | null
  photoUrl: string
}

/** Newest live hangar listing that has a photo, or null. */
async function getExampleListing(): Promise<Example | null> {
  const { data: rows } = await supabaseAdmin
    .from('listings')
    .select('id, title, airport_code, city, state, listing_type, asking_price, monthly_lease, listing_photos(storage_path, display_order)')
    .eq('status', 'approved')
    .eq('property_type', 'hangar')
    .order('created_at', { ascending: false })
    .limit(5)

  for (const row of rows ?? []) {
    const photos = [...(row.listing_photos ?? [])].sort(
      (a, b) => (a.display_order ?? 0) - (b.display_order ?? 0),
    )
    if (!photos[0]?.storage_path) continue
    return {
      id: row.id,
      title: row.title,
      airport_code: row.airport_code,
      city: row.city,
      state: row.state,
      listing_type: row.listing_type,
      asking_price: row.asking_price != null ? Number(row.asking_price) : null,
      monthly_lease: row.monthly_lease != null ? Number(row.monthly_lease) : null,
      photoUrl: supabaseAdmin.storage.from(PHOTO_BUCKET).getPublicUrl(photos[0].storage_path).data.publicUrl,
    }
  }
  return null
}

function priceLabel(l: Example): string {
  if (l.listing_type === 'sale' && l.asking_price) return `$${l.asking_price.toLocaleString('en-US')}`
  if (l.monthly_lease) return `$${l.monthly_lease.toLocaleString('en-US')}/mo`
  return 'Contact for price'
}

export default async function ListYourHangarPage() {
  let signedIn = false
  try {
    const supabase = await createServerClient()
    const { data: { user } } = await supabase.auth.getUser()
    signedIn = !!user
  } catch { /* treat as signed out */ }

  const [feeInfo, example] = await Promise.all([
    getListingFeeInfo().catch(() => null),
    getExampleListing().catch(() => null),
  ])
  const trialActive = ownerListingsFree()
  const hangarFee = feeInfo?.feeHangar ?? 25
  const homeFee = feeInfo?.feeHome ?? 49

  const ctaHref = signedIn ? '/submit' : '/signup?next=%2Fsubmit'
  const ctaLabel = trialActive ? 'List your hangar free' : `List your hangar for $${hangarFee}`
  const costLine = trialActive
    ? `Free through ${OWNER_FREE_THROUGH_LONG}. No card needed, no commission on the sale.`
    : `One-time fee. No commission on the sale. Airport homes are $${homeFee}.`

  const benefits = [
    { icon: <MapPin size={20} />, title: 'Found by airport', body: "Every listing appears on its airport's page, and pilots search by airport code, city or state." },
    { icon: <MapIcon size={20} />, title: 'On the airport diagram', body: 'Drop a pin on your hangar and buyers see exactly where it sits on the field.' },
    { icon: <Bell size={20} />, title: 'Buyer alerts', body: 'Pilots who save a search for your area get an email when a matching listing goes up.' },
    { icon: <MessageSquare size={20} />, title: 'Buyers contact you directly', body: 'Inquiries come straight to you. We take no commission and stay out of the sale.' },
    { icon: <Eye size={20} />, title: 'See your views', body: 'Your dashboard shows how many people have looked at your listing.' },
    { icon: <Share2 size={20} />, title: 'Shared on Facebook', body: 'We share new listings on the Hangar Marketplace Facebook page.' },
  ]

  const steps = [
    { n: 1, title: 'Create your account', body: 'A free account, so interested pilots have a way to reach you.' },
    { n: 2, title: 'Add your hangar', body: 'Photos, door size, price and the airport. It takes about ten minutes.' },
    trialActive
      ? { n: 3, title: 'Submit and go live', body: 'We review new listings, usually within a day.' }
      : { n: 3, title: 'Pay once and go live', body: `Pay the one-time $${hangarFee} and your listing goes live as soon as the payment clears, usually within a minute.` },
  ]

  const faqs = [
    {
      q: 'What does it cost?',
      a: trialActive
        ? `Nothing. Owners list free through ${OWNER_FREE_THROUGH_LONG}, for hangars and airport homes, with no card needed. We take no commission on the sale. Licensed real estate agents always list free.`
        : `$${hangarFee} one time for a hangar, $${homeFee} for an airport home. We take no commission on the sale. Licensed real estate agents list free.`,
    },
    ...(trialActive ? [{
      q: `What happens after ${OWNER_FREE_THROUGH}?`,
      a: `Anything you list by then stays free for as long as it is up. New listings after that cost $${hangarFee} one time for a hangar, or $${homeFee} for an airport home.`,
    }] : []),
    { q: 'How long does my listing stay up?', a: 'Until you take it down or mark it sold. There is no expiration date.' },
    { q: 'Can I lease it instead of selling?', a: 'Yes. List it for sale or for lease, or list just the extra space in a hangar you share.' },
    { q: 'Who runs Hangar Marketplace?', a: 'It was built by an airline pilot who got tired of hunting for hangar space with no central place to look.' },
  ]

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto', padding: '0.5rem 0 3rem' }}>
      {/* Meta: someone from the seller ads (or anywhere) looked at this page. */}
      <AnalyticsEvent meta={{ event: 'ViewContent', params: { content_name: 'list_your_hangar', content_category: 'seller_landing' } }} once="seller_landing" />

      {/* ── Hero ─────────────────────────────────────────────────────── */}
      <section style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
        gap: '2.5rem',
        alignItems: 'center',
        marginBottom: '3.5rem',
      }}>
        <div>
          {trialActive ? (
            <p style={freeBadgeStyle}>Free for owners through {OWNER_FREE_THROUGH}</p>
          ) : (
            <p style={eyebrowStyle}>For hangar owners</p>
          )}
          <h1 style={{ margin: '0 0 1rem', fontSize: 'clamp(1.9rem, 5vw, 2.6rem)', fontWeight: 800, color: '#111827', lineHeight: 1.15 }}>
            Sell or lease your hangar to the pilots looking for one.
          </h1>
          <p style={{ margin: '0 0 1.75rem', fontSize: '1.08rem', color: '#4b5563', lineHeight: 1.7 }}>
            Hangar Marketplace is built only for aviation property. Pilots search by airport,
            so your hangar shows up where the right buyer is already looking, not buried on a
            general real estate site.
          </p>
          <SellerCta href={ctaHref} label={ctaLabel} position="hero" />
          {!signedIn && (
            <p style={{ margin: '0.85rem 0 0', fontSize: '0.9rem', color: '#6b7280' }}>
              Already have an account?{' '}
              <Link href="/login?next=%2Fsubmit" style={linkStyle}>Log in</Link>
            </p>
          )}
          <p style={{ margin: '1rem 0 0', fontSize: '0.875rem', color: '#6b7280', lineHeight: 1.6 }}>
            {costLine}
            <br />
            Licensed real estate agent? <Link href="/apply-broker" style={linkStyle}>Brokers list free</Link>.
          </p>
        </div>

        {example && (
          <Link href={`/listing/${example.id}`} style={{ textDecoration: 'none', color: 'inherit' }}>
            <div style={{
              border: '1px solid #e5e7eb',
              borderRadius: '12px',
              overflow: 'hidden',
              backgroundColor: 'white',
              boxShadow: '0 8px 24px rgba(17,24,39,0.08)',
            }}>
              <img
                src={example.photoUrl}
                alt={example.title}
                style={{ width: '100%', aspectRatio: '4 / 3', objectFit: 'cover', display: 'block' }}
              />
              <div style={{ padding: '1rem 1.1rem 1.15rem' }}>
                <p style={{ margin: '0 0 0.35rem', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#16a34a' }}>
                  Live on Hangar Marketplace
                </p>
                <p style={{ margin: '0 0 0.3rem', fontWeight: 700, color: '#111827', fontSize: '1.02rem', lineHeight: 1.35 }}>
                  {example.title}
                </p>
                <p style={{ margin: '0 0 0.5rem', color: '#6b7280', fontSize: '0.9rem' }}>
                  {[example.airport_code, [example.city, example.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ')}
                </p>
                <p style={{ margin: 0, fontWeight: 800, color: '#1a3a5c', fontSize: '1.1rem' }}>
                  {priceLabel(example)}
                </p>
              </div>
            </div>
          </Link>
        )}
      </section>

      {/* ── How it works ─────────────────────────────────────────────── */}
      <section style={{ marginBottom: '3.5rem' }}>
        <h2 style={h2Style}>How it works</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '1.25rem' }}>
          {steps.map(s => (
            <div key={s.n} style={cardStyle}>
              <div style={{
                width: '2rem', height: '2rem', borderRadius: '999px',
                backgroundColor: '#1a3a5c', color: 'white',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontWeight: 800, marginBottom: '0.75rem',
              }}>
                {s.n}
              </div>
              <p style={cardTitleStyle}>{s.title}</p>
              <p style={cardBodyStyle}>{s.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── What you get ─────────────────────────────────────────────── */}
      <section style={{ marginBottom: '3.5rem' }}>
        <h2 style={h2Style}>What your listing gets</h2>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '1.25rem' }}>
          {benefits.map(b => (
            <div key={b.title} style={cardStyle}>
              <div style={{ color: '#2563eb', marginBottom: '0.6rem' }}>{b.icon}</div>
              <p style={cardTitleStyle}>{b.title}</p>
              <p style={cardBodyStyle}>{b.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* ── Questions ────────────────────────────────────────────────── */}
      <section style={{ marginBottom: '3.5rem', maxWidth: '760px' }}>
        <h2 style={h2Style}>Questions</h2>
        {faqs.map(f => (
          <div key={f.q} style={{ padding: '1rem 0', borderBottom: '1px solid #e5e7eb' }}>
            <p style={{ margin: '0 0 0.35rem', fontWeight: 700, color: '#111827' }}>{f.q}</p>
            <p style={{ margin: 0, color: '#4b5563', lineHeight: 1.7, fontSize: '0.95rem' }}>{f.a}</p>
          </div>
        ))}
        <p style={{ margin: '1rem 0 0', fontSize: '0.9rem' }}>
          <Link href="/about" style={linkStyle}>Read our story</Link>
        </p>
      </section>

      {/* ── Closing CTA ──────────────────────────────────────────────── */}
      <section style={{
        textAlign: 'center',
        backgroundColor: '#f0f4f8',
        borderRadius: '14px',
        padding: '2.5rem 1.5rem',
      }}>
        <h2 style={{ ...h2Style, fontSize: '1.5rem', marginBottom: '0.5rem' }}>Ready to list your hangar?</h2>
        <p style={{ margin: '0 0 1.5rem', color: '#4b5563' }}>{costLine}</p>
        <SellerCta href={ctaHref} label={ctaLabel} position="bottom" />
      </section>
    </div>
  )
}

const eyebrowStyle: React.CSSProperties = {
  margin: '0 0 0.6rem',
  fontSize: '0.78rem',
  fontWeight: 700,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
  color: '#2563eb',
}

const freeBadgeStyle: React.CSSProperties = {
  display: 'inline-block',
  margin: '0 0 0.9rem',
  padding: '0.4rem 0.85rem',
  borderRadius: '9999px',
  backgroundColor: '#dcfce7',
  color: '#166534',
  fontSize: '0.9rem',
  fontWeight: 700,
}

const h2Style: React.CSSProperties = {
  margin: '0 0 1.25rem',
  fontSize: '1.35rem',
  fontWeight: 800,
  color: '#111827',
}

const cardStyle: React.CSSProperties = {
  border: '1px solid #e5e7eb',
  borderRadius: '12px',
  padding: '1.25rem',
  backgroundColor: 'white',
}

const cardTitleStyle: React.CSSProperties = {
  margin: '0 0 0.35rem',
  fontWeight: 700,
  color: '#111827',
}

const cardBodyStyle: React.CSSProperties = {
  margin: 0,
  color: '#4b5563',
  fontSize: '0.92rem',
  lineHeight: 1.65,
}

const linkStyle: React.CSSProperties = {
  color: '#2563eb',
  fontWeight: 600,
}
