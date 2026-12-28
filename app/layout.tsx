import type { Metadata, Viewport } from 'next'
import Link from 'next/link'
import './globals.css'
import { createServerClient } from '@/lib/supabase-server'
import ProfileMenu from '@/app/components/ProfileMenu'
import NotificationBell from '@/app/components/NotificationBell'
import MessageBell from '@/app/components/MessageBell'
import ChatDrawer from '@/app/components/ChatDrawer'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isAdminUser } from '@/lib/auth-admin'
import ToastProvider from '@/app/components/ToastProvider'
import ProgressBar from '@/app/components/ProgressBar'
import SavedCountProvider from '@/app/components/SavedCountProvider'
import NewsletterSignup from '@/app/components/NewsletterSignup'
import MobileMenu from '@/app/components/MobileMenu'
import BugReportProvider from '@/app/components/BugReportProvider'
import BugReportButton from '@/app/components/BugReportButton'
import HomeAirportWidget from '@/app/components/HomeAirportWidget'
import GoogleAnalytics from '@/app/components/GoogleAnalytics'
import MetaPixel from '@/app/components/MetaPixel'
import MetaPixelPageViews from '@/app/components/MetaPixelPageViews'
import OwnerPromoStrip from '@/app/components/OwnerPromoStrip'
import { ownerListingsFree, OWNER_FREE_THROUGH, OWNER_FREE_THROUGH_LONG } from '@/lib/listingPromo'
import { Plane } from 'lucide-react'

// The root layout reads auth cookies and queries Supabase on every request
// (profile menu, notifications, saved count). Skip static prerender so build
// doesn't evaluate these with no env vars exposed.
export const dynamic = 'force-dynamic'

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://hangarmarketplace.com'

// Built per request, not once per server start, so the description drops the
// free offer the day it ends.
export function generateMetadata(): Metadata {
  return {
    metadataBase: new URL(SITE_URL),
    title: {
      default: 'Hangar Marketplace | Find & List Airplane Hangars for Sale or Lease',
      template: '%s | Hangar Marketplace',
    },
    description: ownerListingsFree()
      ? `Search aircraft hangars for sale, lease, and rent across the US, by airport. Owners list free through ${OWNER_FREE_THROUGH}. Find space at your airport today.`
      : 'Search aircraft hangars for sale, lease, and rent across the US, by airport. List your hangar for a one-time $25 (brokers list free). Find space at your airport today.',
    keywords: ['airplane hangar', 'hangar for sale', 'hangar for lease', 'aircraft hangar rental', 't-hangar', 'aviation property', 'hangar space'],
    icons: {
      icon: [
        { url: '/favicon.svg',       type: 'image/svg+xml' },
        { url: '/favicon-32x32.png', type: 'image/png', sizes: '32x32' },
        { url: '/favicon-16x16.png', type: 'image/png', sizes: '16x16' },
      ],
      apple: [
        { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
      ],
      other: [
        { rel: 'mask-icon', url: '/favicon.svg', color: '#1a3a5c' },
      ],
    },
    // PWA / iOS web-app integration. Pairs with app/manifest.ts so users who
    // tap "Add to Home Screen" from Safari get a real app icon and a
    // fullscreen launch experience (no browser chrome). Next.js auto-injects
    // the <link rel="manifest"> tag pointing at /manifest.webmanifest, so no
    // explicit `manifest:` field is needed.
    appleWebApp: {
      capable:        true,
      title:          'Hangar Marketplace',
      statusBarStyle: 'black-translucent',
    },
    openGraph: {
      siteName: 'Hangar Marketplace',
      type: 'website',
      locale: 'en_US',
      url: SITE_URL,
      title: 'Hangar Marketplace | Find & List Airplane Hangars',
      description: 'Search aircraft hangars for sale, lease, and rent across the US, by airport.',
      images: [{ url: '/og-default.png', width: 1200, height: 630, alt: 'Hangar Marketplace' }],
    },
    twitter: {
      card: 'summary_large_image',
      title: 'Hangar Marketplace | Find & List Airplane Hangars',
      description: 'Search aircraft hangars for sale, lease, and rent across the US, by airport.',
      images: ['/og-default.png'],
    },
    robots: {
      index: true,
      follow: true,
      googleBot: { index: true, follow: true, 'max-image-preview': 'large' as const },
    },
  }
}

// Viewport + theme color. The theme_color matches the deep navy used
// throughout the app and shows up as the iOS Safari URL-bar tint and the
// Android system navigation bar tint when installed as a PWA.
export const viewport: Viewport = {
  themeColor:    '#1a3a5c',
  width:         'device-width',
  initialScale:  1,
  // Allow user pinch-zoom — accessibility requirement, even though most
  // mobile sites disable it. Brokers reading specs in the sun on a phone
  // need to zoom.
  maximumScale:  5,
  userScalable:  true,
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  // Wrap the Supabase auth check in try-catch so the layout never crashes
  // during Next.js build-time prerender of system routes like /_not-found.
  // Those routes have no request context (no cookies, env vars may be
  // unavailable), so we fall back to the logged-out state gracefully.
  let user: Awaited<ReturnType<Awaited<ReturnType<typeof createServerClient>>['auth']['getUser']>>['data']['user'] = null
  let isAdmin = false
  let initialSavedCount = 0
  let hasTeam = false
  let pendingApplications = 0
  let initialUnreadNotifications = 0
  let initialUnreadMessages = 0
  let brokerProfileId: string | undefined = undefined

  try {
    const supabase = await createServerClient()
    const { data: { user: u } } = await supabase.auth.getUser()
    user = u

    isAdmin = isAdminUser(user)

    if (user) {
      const { count } = await supabase
        .from('saved_listings')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
      initialSavedCount = count ?? 0

      const { count: orgCount } = await supabase
        .from('organization_members')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
      hasTeam = (orgCount ?? 0) > 0

      const { count: notifCount } = await supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('read', false)
      initialUnreadNotifications = notifCount ?? 0

      // Unread message count (conversations where user is buyer or broker)
      // Query broker_profiles table directly — more reliable than user_metadata cache
      const { data: brokerProfiles } = await supabaseAdmin
        .from('broker_profiles')
        .select('id')
        .eq('user_id', user.id)
      const brokerProfileIds = (brokerProfiles ?? []).map(r => r.id)
      brokerProfileId = brokerProfileIds[0]

      let conversationFilter = `buyer_id.eq.${user.id}`
      if (brokerProfileIds.length > 0) {
        conversationFilter += `,broker_profile_id.in.(${brokerProfileIds.join(',')})`
      }

      const { data: userConvos } = await supabaseAdmin
        .from('conversations')
        .select('id')
        .or(conversationFilter)
      if (userConvos?.length) {
        const convoIds = userConvos.map(c => c.id)
        const { count: msgCount } = await supabaseAdmin
          .from('messages')
          .select('id', { count: 'exact', head: true })
          .in('conversation_id', convoIds)
          .eq('read', false)
          .neq('sender_id', user.id)
        initialUnreadMessages = msgCount ?? 0
      }
    }

    if (isAdmin) {
      const { count: appCount } = await supabase
        .from('broker_applications')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
      pendingApplications = appCount ?? 0
    }
  } catch {
    // Build-time prerender: env vars / cookies not available → show logged-out nav
  }

  // JSON-LD structured data — signals site structure to Google for sitelinks
  const ownersFree = ownerListingsFree()

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_URL}/#website`,
        url: SITE_URL,
        name: 'Hangar Marketplace',
        description: 'Find and list aircraft hangars for sale, lease, and rent across the US.',
        potentialAction: {
          '@type': 'SearchAction',
          target: {
            '@type': 'EntryPoint',
            urlTemplate: `${SITE_URL}/?q={search_term_string}`,
          },
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'Organization',
        '@id': `${SITE_URL}/#organization`,
        name: 'Hangar Marketplace',
        url: SITE_URL,
        logo: {
          '@type': 'ImageObject',
          url: `${SITE_URL}/favicon-512x512.png`,
        },
      },
      {
        '@type': 'SiteLinksAction',
        '@id': `${SITE_URL}/#sitelinks`,
        name: 'Hangar Marketplace Navigation',
        url: SITE_URL,
        hasPart: [
          { '@type': 'WebPage', name: 'Browse Hangars',    url: SITE_URL,                       description: 'Search aircraft hangars for sale and lease across the US.' },
          { '@type': 'WebPage', name: 'Airport Homes',     url: `${SITE_URL}/airport-homes`,    description: 'Residential properties on or near airports — live where you fly.' },
          { '@type': 'WebPage', name: 'Hangar Requests',   url: `${SITE_URL}/requests`,         description: 'Pilots looking for hangar space — post or browse requests.' },
          { '@type': 'WebPage', name: 'Find a Broker',     url: `${SITE_URL}/brokers`,          description: 'Verified aviation property brokers across the United States.' },
          { '@type': 'WebPage', name: 'List a Property',   url: `${SITE_URL}/submit`,           description: ownersFree ? `List your hangar or aviation property free through ${OWNER_FREE_THROUGH_LONG}.` : 'List your hangar or aviation property. Brokers list free.' },
          { '@type': 'WebPage', name: 'Sign In',           url: `${SITE_URL}/login`,            description: 'Sign in to your Hangar Marketplace account.' },
        ],
      },
    ],
  }

  return (
    <html lang="en">
      <head>
        <GoogleAnalytics />
        <MetaPixel />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
        />
      </head>
      <body
        style={{
          margin: 0,
          fontFamily: 'Arial, sans-serif',
          backgroundColor: '#f8f8f8',
          display: 'flex',
          flexDirection: 'column',
          minHeight: '100vh',
        }}
      >
        {/*
          BugReportProvider wraps everything so its log capture runs on
          every page. The floating BugReportButton is rendered at the
          bottom so it sits above all other content in the stacking order.

          SavedCountProvider wraps the ENTIRE body so that both:
            • ProfileMenu (in the header) — reads the live count
            • SplitView / FavoriteButton (in pages) — writes to it
          share the exact same context instance.

          ToastProvider is nested inside so toasts can appear on top of
          everything, including the progress bar.
        */}
        <BugReportProvider>
        <SavedCountProvider initialCount={initialSavedCount}>
          <ProgressBar />

          <header
            className="site-header"
            style={{
              backgroundColor: '#1a3a5c',
              borderBottom: '1px solid #254e7a',
              boxShadow: '0 2px 8px rgba(0,0,0,0.18)',
            }}
          >
            <nav className="nav-inner">
              {/* Brand / Logo */}
              <Link
                href="/"
                className="nav-logo"
                style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', textDecoration: 'none' }}
              >
                <svg width="32" height="34" viewBox="0 0 32 34" fill="none" xmlns="http://www.w3.org/2000/svg">
                  <path d="M2 14 L16 2 L30 14" stroke="white" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" fill="none"/>
                  <path d="M16 8.5a2 2 0 0 0-2 2V17L2 23.5V26l12-3.5V28l-2.5 2V32L16 30.5l4.5 1.5v-2L18 28v-5.5l12 3.5V23.5L18 17v-6.5a2 2 0 0 0-2-2z" fill="white"/>
                </svg>
                <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.1 }}>
                  <span style={{ color: 'white', fontWeight: '700', fontSize: '1.05rem', letterSpacing: '-0.01em' }}>
                    Hangar Marketplace
                  </span>
                  <span style={{ color: '#bfdbfe', fontSize: '0.65rem', fontWeight: '600', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
                    Aviation Properties
                  </span>
                </div>
              </Link>

              {/* Secondary nav links */}
              <div className="nav-links">
                <Link href="/" style={navLinkStyle} className="nav-link-item">Browse</Link>
                <Link href="/airport-homes" style={navLinkStyle} className="nav-link-item">Airport Homes</Link>
                <Link href="/requests" style={navLinkStyle} className="nav-link-item">Requests</Link>
                <Link href="/brokers" style={navLinkStyle} className="nav-link-item">Brokers</Link>
                <Link href="/submit" style={navLinkStyle} className="nav-link-item">List a Property</Link>
              </div>

              {/* Mobile hamburger — only visible on mobile via CSS */}
              <MobileMenu />

              {/* Auth / profile */}
              <div className="nav-auth">
                {/* Home airport weather widget — only shown when logged in + airport set, hidden on mobile */}
                {user && user.user_metadata?.home_airport && (
                  <div className="home-airport-widget">
                    <HomeAirportWidget icao={user.user_metadata.home_airport as string} />
                  </div>
                )}
                {user ? (
                  <NotificationBell initialUnread={initialUnreadNotifications} />
                ) : null}
                {user ? (
                  <MessageBell
                    initialUnread={initialUnreadMessages}
                    currentUserId={user.id}
                    isBroker={!!brokerProfileId}
                  />
                ) : null}
                {user ? (
                  <ProfileMenu
                    displayName={
                      (user.user_metadata?.full_name as string | undefined)?.split(' ')[0]
                      ?? user.email!.split('@')[0]
                    }
                    isAdmin={!!isAdmin}
                    pendingApplications={pendingApplications}
                    // SECURITY: derive broker identity from broker_profiles
                    // (queried above by user.id) rather than reading
                    // user_metadata.is_broker / .broker_profile_id, both
                    // of which are end-user-editable.
                    isBroker={!!brokerProfileId}
                    brokerProfileId={brokerProfileId}
                    hasTeam={hasTeam}
                  />
                ) : (
                  <>
                    <Link href="/login" style={navLinkStyle}>Sign in</Link>
                    <Link
                      href="/signup"
                      style={{
                        ...navLinkStyle,
                        backgroundColor: '#2563eb',
                        padding: '0.4rem 1rem',
                        borderRadius: '6px',
                        fontWeight: '600',
                        marginLeft: '0.25rem',
                      }}
                    >
                      Sign up
                    </Link>
                  </>
                )}
              </div>
            </nav>
            {ownersFree && <OwnerPromoStrip />}
          </header>

          <ToastProvider>
            <main className="site-main" style={{ flex: 1, maxWidth: '1100px', width: '100%', margin: '0 auto', padding: '2rem', boxSizing: 'border-box' }}>
              {children}
            </main>
          </ToastProvider>

          {/* ── HangarNight promo banner ────────────────────────────────── */}
          <div style={{
            backgroundColor: '#0f172a',
            borderTop: '1px solid #1e3a5f',
            borderBottom: '1px solid #1e3a5f',
            padding: '0.75rem 2rem',
          }}>
            <div style={{
              maxWidth: '1100px',
              margin: '0 auto',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '1rem',
              flexWrap: 'wrap',
            }}>
              <span style={{ fontSize: '1rem' }}>✈️</span>
              <p style={{ margin: 0, color: '#94a3b8', fontSize: '0.8rem' }}>
                <strong style={{ color: '#e2e8f0' }}>Planning a cross-country trip?</strong>{' '}
                Keep your plane safe and plan ahead —
              </p>
              <a
                href="https://hangarnight.com"
                target="_blank"
                rel="noopener noreferrer"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  backgroundColor: '#1d4ed8',
                  color: 'white',
                  fontSize: '0.78rem',
                  fontWeight: '700',
                  padding: '0.35rem 0.85rem',
                  borderRadius: '6px',
                  textDecoration: 'none',
                  whiteSpace: 'nowrap',
                }}
              >
                Book overnight hangar space →
              </a>
            </div>
          </div>

          {/* ── Site footer ─────────────────────────────────────────────── */}
          <footer style={{
            backgroundColor: '#111827',
            borderTop: '1px solid #1f2937',
            padding: '2rem 2rem 1.5rem',
          }}>
            <div style={{
              maxWidth: '1100px',
              margin: '0 auto',
            }}>

              {/* ── Top row: newsletter + nav columns ───────────────────── */}
              <div style={{
                display: 'flex',
                gap: '3rem',
                flexWrap: 'wrap',
                marginBottom: '1.75rem',
                alignItems: 'flex-start',
              }}>
                {/* Newsletter */}
                <div style={{ flex: '1 1 260px', minWidth: '220px' }}>
                  <p style={{ margin: '0 0 0.75rem', color: '#e5e7eb', fontSize: '0.825rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <Plane size={14} />{' '}Hangar Marketplace
                  </p>
                  <p style={{ margin: '0 0 1rem', color: '#6b7280', fontSize: '0.75rem', lineHeight: 1.6 }}>
                    The easiest way to find, list, and lease aviation hangar space across the US.
                  </p>
                  <NewsletterSignup source="footer_form" compact />
                </div>

                {/* Nav columns */}
                <div style={{ display: 'flex', gap: '2.5rem', flexWrap: 'wrap' }}>
                  <FooterCol title="Platform">
                    <FooterLink href="/">Browse hangars</FooterLink>
                    <FooterLink href="/airport-homes">Airport Homes &amp; Land</FooterLink>
                    <FooterLink href="/submit">List a property</FooterLink>
                    <FooterLink href="/requests">Hangar requests</FooterLink>
                    <FooterLink href="/brokers">Find a broker</FooterLink>
                    <FooterLink href="/pricing">Pricing</FooterLink>
                  </FooterCol>
                  <FooterCol title="Company">
                    <FooterLink href="/about">About Us</FooterLink>
                    <FooterLink href="/blog">Blog</FooterLink>
                    <FooterLink href="/app">Mobile app (soon)</FooterLink>
                    <FooterLink href="/privacy">Privacy Policy</FooterLink>
                    <FooterLink href="/unsubscribe">Unsubscribe</FooterLink>
                    <FooterLink href="/apply-broker">Broker verification</FooterLink>
                    <a href="https://hangarnight.com" target="_blank" rel="noopener noreferrer" style={{ color: '#60a5fa', fontSize: '0.775rem', textDecoration: 'none', lineHeight: 1.8, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                      ✈️ HangarNight — overnight hangar booking
                    </a>
                  </FooterCol>
                  <FooterCol title="Contact us">
                    <a href="mailto:hello@hangarmarketplace.com" style={footerContactStyle}>hello@hangarmarketplace.com</a>
                  </FooterCol>
                </div>
              </div>

              {/* ── Bottom bar: copyright ────────────────────────────────── */}
              <div style={{
                borderTop: '1px solid #1f2937',
                paddingTop: '1rem',
              }}>
                <span style={{ color: '#4b5563', fontSize: '0.72rem' }}>
                  © {new Date().getFullYear()} Hangar Marketplace · All rights reserved ·{' '}
                  <Link href="/privacy" style={{ color: '#4b5563', textDecoration: 'none' }}>Privacy Policy</Link>
                </span>
              </div>

            </div>
          </footer>

        </SavedCountProvider>

          {/* Bug report floating button — renders on every page */}
          <BugReportButton userEmail={user?.email ?? null} />
          <MetaPixelPageViews />

          {/* Global chat drawer — opened via openChat() event bus */}
          {user && <ChatDrawer />}

        </BugReportProvider>
      </body>
    </html>
  )
}

const navLinkStyle: React.CSSProperties = {
  color: '#e2e8f0',
  textDecoration: 'none',
  fontSize: '0.875rem',
  fontWeight: '500',
  padding: '0.4rem 0.65rem',
  borderRadius: '6px',
  whiteSpace: 'nowrap',
  transition: 'background-color 0.15s, color 0.15s',
}

const footerContactStyle: React.CSSProperties = {
  display: 'block',
  color: '#9ca3af',
  fontSize: '0.775rem',
  textDecoration: 'none',
  lineHeight: 1.8,
}

function FooterCol({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p style={{ margin: '0 0 0.6rem', color: '#4b5563', fontSize: '0.7rem', fontWeight: '700', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
        {title}
      </p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.1rem' }}>
        {children}
      </div>
    </div>
  )
}

function FooterLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} style={{ color: '#9ca3af', fontSize: '0.775rem', textDecoration: 'none', lineHeight: 1.8 }}>
      {children}
    </Link>
  )
}
