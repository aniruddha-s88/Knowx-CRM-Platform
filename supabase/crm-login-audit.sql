create table if not exists public.crm_login_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  email text not null,
  signed_in_at timestamptz not null default now()
);

create index if not exists crm_login_events_signed_in_at_idx
  on public.crm_login_events (signed_in_at desc);

alter table public.crm_login_events enable row level security;
revoke all on public.crm_login_events from anon, authenticated;
grant select, insert on public.crm_login_events to service_role;
