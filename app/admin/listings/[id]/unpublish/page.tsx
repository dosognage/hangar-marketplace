export const dynamic = 'force-dynamic'

/**
 * /admin/listings/[id]/unpublish
 *
 * Where the Unpublish button in the "New paid listing is live" and "Live
 * listing edited" admin emails lands. Paid listings go live on payment, so
 * this is the admin's undo: one button moves the listing back to pending,
 * which hides it and puts it in the review queue (approve or reject from
 * /admin as usual). The seller is not emailed.
 *
 * It is a page with a button rather than a link that acts on GET, because
 * mail scanners open links in emails and would unpublish on their own.
 */

import Link from 'next/link'
import { redirect, notFound } from 'next/navigation'
import { revalidatePath } from 'next/cache'
import { createServerClient } from '@/lib/supabase-server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { isAdminUser } from '@/lib/auth-admin'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Props = {
  params:       Promise<{ id: string }>
  searchParams: Promise<{ done?: string }>
}

async function requireAdmin(next: string) {
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`)
  if (!isAdminUser(user)) redirect('/')
}

export default async function UnpublishListingPage({ params, searchParams }: Props) {
  const { id } = await params
  const { done } = await searchParams
  if (!UUID_RE.test(id)) notFound()

  const selfPath = `/admin/listings/${id}/unpublish`
  await requireAdmin(selfPath)

  const { data: listing } = await supabaseAdmin
    .from('listings')
    .select('id, title, airport_code, city, state, status, contact_name, contact_email')
    .eq('id', id)
    .maybeSingle()
  if (!listing) notFound()

  async function unpublish() {
    'use server'
    await requireAdmin(selfPath)
    const { error } = await supabaseAdmin
      .from('listings')
      .update({ status: 'pending' })
      .eq('id', id)
      .eq('status', 'approved')
    if (error) throw new Error(`Unpublish failed: ${error.message}`)
    revalidatePath(`/listing/${id}`)
    revalidatePath('/')
    revalidatePath('/admin')
    redirect(`${selfPath}?done=1`)
  }

  const isLive = listing.status === 'approved'

  return (
    <div style={{ maxWidth: '560px', margin: '3rem auto', padding: '0 1rem' }}>
      <Link href="/admin" style={{ fontSize: '0.875rem', color: '#2563eb', textDecoration: 'none' }}>
        ← Admin panel
      </Link>

      <h1 style={{ margin: '1rem 0 0.5rem', fontSize: '1.5rem', fontWeight: 800, color: '#111827' }}>
        {done ? 'Listing unpublished' : 'Unpublish listing'}
      </h1>

      <div style={{ border: '1px solid #e5e7eb', borderRadius: '12px', padding: '1.25rem', margin: '1rem 0', backgroundColor: 'white' }}>
        <p style={{ margin: '0 0 0.25rem', fontWeight: 700, color: '#111827' }}>{listing.title}</p>
        <p style={{ margin: '0 0 0.25rem', color: '#4b5563', fontSize: '0.9rem' }}>
          {listing.airport_code} · {listing.city}, {listing.state}
        </p>
        <p style={{ margin: 0, color: '#6b7280', fontSize: '0.85rem' }}>
          Seller: {listing.contact_name} ({listing.contact_email})
        </p>
        <Link href={`/listing/${listing.id}`} style={{ display: 'inline-block', marginTop: '0.75rem', fontSize: '0.875rem', color: '#2563eb' }}>
          View the listing
        </Link>
      </div>

      {done ? (
        <p style={{ color: '#374151', lineHeight: 1.6 }}>
          It is hidden from buyers and back in your review queue. Approve it from the admin
          panel to put it back up, or reject it to let the seller know. The seller has not been emailed.
        </p>
      ) : isLive ? (
        <form action={unpublish}>
          <p style={{ color: '#374151', lineHeight: 1.6, marginTop: 0 }}>
            This hides the listing from buyers and moves it back to your review queue. The seller
            is not emailed, so reach out if you want to tell them why.
          </p>
          <button
            type="submit"
            style={{
              padding: '0.7rem 1.4rem', borderRadius: '8px', border: 'none', cursor: 'pointer',
              backgroundColor: '#b91c1c', color: 'white', fontWeight: 700, fontSize: '0.95rem',
            }}
          >
            Unpublish
          </button>
        </form>
      ) : (
        <p style={{ color: '#374151', lineHeight: 1.6 }}>
          This listing is not live right now (status: {listing.status}), so there is nothing to unpublish.
        </p>
      )}
    </div>
  )
}
