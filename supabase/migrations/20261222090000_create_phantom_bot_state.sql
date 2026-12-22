-- PHANTOM MDBOT multi-user, multi-session storage.
-- All account credentials and Signal keys are AES-256-GCM encrypted by the app before write.
-- Browser roles cannot read these tables. The backend uses the Supabase secret key.

create table if not exists public.phantom_bot_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  phone_number text,
  display_name text,
  status text not null default 'disconnected'
    check (status in ('disconnected', 'connecting', 'qr_ready', 'connected', 'reconnecting', 'logged_out', 'retry_exhausted', 'error')),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_connected_at timestamptz
);

-- One linked WhatsApp account per registered app user; many users can connect independently.
create unique index if not exists phantom_bot_sessions_one_per_user_idx
  on public.phantom_bot_sessions (user_id);

create index if not exists phantom_bot_sessions_status_idx
  on public.phantom_bot_sessions (status, updated_at desc);

create table if not exists public.phantom_bot_auth_state (
  session_id uuid not null references public.phantom_bot_sessions(id) on delete cascade,
  key text not null,
  ciphertext text not null,
  updated_at timestamptz not null default now(),
  primary key (session_id, key)
);

create index if not exists phantom_bot_auth_state_updated_idx
  on public.phantom_bot_auth_state (updated_at desc);

alter table public.phantom_bot_sessions enable row level security;
alter table public.phantom_bot_auth_state enable row level security;

revoke all on table public.phantom_bot_sessions from anon, authenticated;
revoke all on table public.phantom_bot_auth_state from anon, authenticated;
grant all on table public.phantom_bot_sessions to service_role;
grant all on table public.phantom_bot_auth_state to service_role;
