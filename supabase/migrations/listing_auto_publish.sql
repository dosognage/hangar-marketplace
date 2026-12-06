-- Paid listings go live on payment, without waiting for admin review.
--
-- auto_published_at is stamped by the Stripe webhook when a paid listing is
-- published straight from pending_payment. It stays null for broker listings,
-- admin-approved listings and listings held for review. The Facebook autopost
-- skips a listing until 24 hours after this, so the admin has a window to
-- unpublish a bad one before it reaches the Page. Approving the listing in
-- admin clears it (the admin has looked), which makes it eligible right away.
alter table public.listings
  add column if not exists auto_published_at timestamptz;

comment on column public.listings.auto_published_at is
  'When a paid listing went live on payment without admin review. Null once an admin approves it. The Facebook autopost waits 24 hours after this.';
