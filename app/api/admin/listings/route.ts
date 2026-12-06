import { NextRequest, NextResponse, after } from 'next/server'
import { createServerClient } from '@/lib/supabase-server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { sendEmail, listingRejectedEmail } from '@/lib/email'
import { createNotification } from '@/lib/notifications'
import { announceListingLive } from '@/lib/listingGoLive'
import { isAdminUser } from '@/lib/auth-admin'
import { verifyCurrentPassword } from '@/lib/reauth'
import { parseLeaseTerm } from '@/lib/leaseTerm'

async function requireAdmin(req: NextRequest) {
  void req
  const supabase = await createServerClient()
  const { data: { user } } = await supabase.auth.getUser()
  return isAdminUser(user) ? user : null
}

export async function POST(request: NextRequest) {
  const admin = await requireAdmin(request)
  if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json()
    const {
      title, listing_type, ownership_type, airport_code, airport_name, city, state,
      asking_price, monthly_lease, lease_term, square_feet, door_width, door_height, hangar_depth,
      contact_name, contact_email, contact_phone, description,
      broker_profile_id, broker_user_id,
    } = body

    if (!title || !listing_type || !airport_code || !city || !state || !contact_name || !contact_email) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 })
    }

    const { data, error } = await supabaseAdmin
      .from('listings')
      .insert({
        title,
        listing_type,
        ownership_type: ownership_type || 'Private',
        property_type: 'hangar',
        airport_code: airport_code.toUpperCase(),
        airport_name: airport_name || airport_code.toUpperCase(),
        city,
        state,
        asking_price:   asking_price   ? Number(asking_price)   : null,
        monthly_lease:  monthly_lease  ? Number(monthly_lease)  : null,
        lease_term:     parseLeaseTerm(lease_term, listing_type),
        square_feet:    square_feet    ? Number(square_feet)    : null,
        door_width:     door_width     ? Number(door_width)     : null,
        door_height:    door_height    ? Number(door_height)    : null,
        hangar_depth:   hangar_depth   ? Number(hangar_depth)   : null,
        contact_name,
        contact_email,
        contact_phone:  contact_phone  || null,
        description:    description    || null,
        user_id:        broker_user_id ?? admin.id,
        broker_profile_id: broker_profile_id ?? null,
        status: 'approved',
        is_sample: false,
      })
      .select('id')
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Notify the broker if one was assigned
    if (broker_user_id) {
      await createNotification({
        userId: broker_user_id,
        type:   'listing_approved',
        title:  `A listing was created for you: "${title}"`,
        body:   'An admin created and assigned a listing to your broker profile. You can edit it from your dashboard.',
        link:   `/listing/${data.id}`,
      }).catch(e => console.error('[admin/listings POST] notify broker failed:', e))
    }

    return NextResponse.json({ success: true, id: data.id })
  } catch (e) {
    console.error('[admin/listings POST]', e)
    return NextResponse.json({ error: 'Unexpected server error' }, { status: 500 })
  }
}

export async function PATCH(request: NextRequest) {
  const user = await requireAdmin(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const body = await request.json()
    const { id, status, broker_profile_id, broker_user_id } = body

    if (!id) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    // ── Broker assignment ────────────────────────────────────────────────────
    if (broker_profile_id !== undefined && !status) {
      const update: Record<string, unknown> = { broker_profile_id: broker_profile_id || null }
      if (broker_user_id) update.user_id = broker_user_id

      const { error } = await supabaseAdmin.from('listings').update(update).eq('id', id)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })

      // Fetch listing title for the notification
      const { data: listing } = await supabaseAdmin
        .from('listings').select('title').eq('id', id).single()

      if (broker_user_id && listing) {
        await createNotification({
          userId: broker_user_id,
          type:   'listing_approved',
          title:  `A listing was assigned to you: "${listing.title}"`,
          body:   'An admin assigned a listing to your broker profile. You can now edit and manage it.',
          link:   `/listing/${id}`,
        }).catch(e => console.error('[admin/listings PATCH] notify broker failed:', e))
      }

      return NextResponse.json({ success: true })
    }

    // ── Status update ────────────────────────────────────────────────────────
    if (!status) {
      return NextResponse.json({ error: 'Missing id or status' }, { status: 400 })
    }

    if (!['approved', 'rejected', 'pending'].includes(status)) {
      return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
    }

    const { data: listing } = await supabaseAdmin
      .from('listings')
      .select('id, title, user_id, contact_name, contact_email')
      .eq('id', id)
      .single()

    // Approving counts as the admin's review, so a paid listing that went
    // live on payment loses its auto_published_at stamp and the Facebook
    // autopost no longer has to wait out its 24 hours.
    const { error } = await supabaseAdmin
      .from('listings')
      .update(status === 'approved' ? { status, auto_published_at: null } : { status })
      .eq('id', id)

    if (error) {
      return NextResponse.json({ error: 'Failed to update listing' }, { status: 500 })
    }

    if (listing && status === 'approved') {
      // Seller email + bell, seekers at the airport, buyers within 50 nm.
      after(() => announceListingLive(listing.id))
    }

    if (listing && status === 'rejected') {
      await sendEmail({
        to: listing.contact_email,
        ...listingRejectedEmail({ name: listing.contact_name, title: listing.title }),
      }).catch(e => console.error('[admin/listings] seller email failed:', e))

      if (listing.user_id) {
        await createNotification({
          userId: listing.user_id,
          type:   'listing_rejected',
          title:  `Your listing "${listing.title}" was not approved`,
          body:   'Please review our listing guidelines and resubmit.',
          link:   '/dashboard',
        }).catch(e => console.error('[admin/listings] notification failed:', e))
      }
    }
    // status 'pending' (unpublish back to the review queue) is silent.

    return NextResponse.json({ success: true })
  } catch {
    return NextResponse.json({ error: 'Unexpected server error' }, { status: 500 })
  }
}

export async function DELETE(request: NextRequest) {
  const user = await requireAdmin(request)
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const { id, password } = await request.json()
    if (!id) return NextResponse.json({ error: 'Missing listing id' }, { status: 400 })

    // Sensitive admin action — destroying any user's listing (and cascading
    // to photos + inquiries) is irreversible. Require fresh password proof
    // so a stolen admin session alone can't mass-delete listings.
    const reauth = await verifyCurrentPassword(password)
    if (!reauth.ok) {
      return NextResponse.json({ error: reauth.error }, { status: 403 })
    }

    // Fetch listing details before deleting so we can email the owner
    const { data: listing } = await supabaseAdmin
      .from('listings')
      .select('title, contact_name, contact_email, status, is_sample')
      .eq('id', id)
      .single()

    // Delete associated photos first (storage objects are managed separately)
    await supabaseAdmin.from('listing_photos').delete().eq('listing_id', id)
    await supabaseAdmin.from('inquiries').delete().eq('listing_id', id)

    const { error } = await supabaseAdmin.from('listings').delete().eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Email the owner when a non-sample listing is deleted while pending or rejected
    // (if it was already rejected, the PATCH handler already sent a rejection email —
    //  but if the admin deletes without rejecting first, this is the only notification)
    if (listing && !listing.is_sample && listing.status === 'pending') {
      const emailData = listingRejectedEmail({
        name:  listing.contact_name,
        title: listing.title,
      })
      await sendEmail({ to: listing.contact_email, ...emailData }).catch(e =>
        console.error('[admin/listings] delete email failed:', e)
      )
    }

    return NextResponse.json({ success: true })
  } catch {
    return NextResponse.json({ error: 'Unexpected server error' }, { status: 500 })
  }
}
