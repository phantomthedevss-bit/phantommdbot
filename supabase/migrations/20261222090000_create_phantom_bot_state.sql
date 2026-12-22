-- PHANTOM MDBOT session/state storage.
-- The application encrypts every value with AES-256-GCM before writing it.
-- This table is backend-only: no anon/authenticated access or public policies.

create table if not exists public.phantom_bot_state (
  key text primary key,
  ciphertext text not null,
  updated_at timestamptz not null default now()
);

alter table public.phantom_bot_state enable row level security;

revoke all on table public.phantom_bot_state from anon, authenticated;
grant all on table public.phantom_bot_state to service_role;

create index if not exists phantom_bot_state_updated_at_idx
  on public.phantom_bot_state (updated_at desc);
