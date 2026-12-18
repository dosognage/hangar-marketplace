-- Sales flight deck: the gamified sales tracker at /admin/sales.
--
-- Three tables, written only by the server (service role) through
-- /api/admin/sales, which checks the admin allowlist. RLS on with no
-- policies keeps them out of client reach.

-- One row per closed win (a hangar listed, a boost sold, a broker signed).
-- value/xp/bonus are copied from the settings at the moment the win is
-- logged, so changing prices or bonuses later doesn't rewrite history.
create table if not exists public.sales_wins (
  id         uuid primary key default gen_random_uuid(),
  type       text not null,
  opt        integer,
  value      numeric not null default 0,
  xp         integer not null default 0,
  bonus      numeric not null default 0,
  name       text,
  airport    text,
  state      text,
  note       text,
  win_date   date not null,
  logged_by  uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists sales_wins_win_date_idx on public.sales_wins (win_date);

alter table public.sales_wins enable row level security;

-- One row per person per day: outreach taps (calls, emails, texts, meetings).
create table if not exists public.sales_activity (
  user_id    uuid not null references auth.users(id) on delete cascade,
  day        date not null,
  calls      integer not null default 0 check (calls >= 0),
  emails     integer not null default 0 check (emails >= 0),
  texts      integer not null default 0 check (texts >= 0),
  meetings   integer not null default 0 check (meetings >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.sales_activity enable row level security;

-- Goals, values, XP and bonus settings. One row, id 'main'.
create table if not exists public.sales_settings (
  id         text primary key,
  data       jsonb not null,
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.sales_settings enable row level security;

comment on table public.sales_wins is
  'Sales flight deck wins, logged by hand at /admin/sales. value is first-year revenue at the price when logged.';
comment on table public.sales_activity is
  'Sales flight deck daily outreach taps per admin user.';
comment on table public.sales_settings is
  'Sales flight deck goals and per-win value/XP/bonus. data.types overrides the defaults in app/admin/sales/deck.html.';

-- 2027 targets from the June 2026 five-year projection at today''s prices.
insert into public.sales_settings (id, data)
values ('main', '{"year":2027,"headStart":"2026-12-18","touches":40,"goals":{"revenue":71000,"hangars":797,"listings":650,"brokers":50,"boosts":220,"plans":21,"members":15},"types":{}}'::jsonb)
on conflict (id) do nothing;
