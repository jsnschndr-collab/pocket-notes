-- Pocket Notes schema. Applied to the Supabase project "pocket-notes" (ref gegpgdcbgxafwpxjgbmm).

create table public.notes (
  id uuid primary key,                      -- generated on the device, so notes can be made offline
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  body text not null default '',            -- first line is shown as the title
  color text,                               -- colour label: green, lime, sky, sun, coral, lavender or null
  pinned boolean not null default false,
  deleted boolean not null default false,   -- soft delete (trash)
  deleted_at timestamptz,                   -- when it went to the trash (emptied after 30 days)
  client_updated_at timestamptz not null default now(),  -- set by the device; later one wins a conflict
  server_updated_at timestamptz not null default now(),  -- set by the trigger; the pull cursor
  created_at timestamptz not null default now()
);

create index notes_user_server_updated_idx on public.notes (user_id, server_updated_at);

create or replace function public.set_server_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.server_updated_at := clock_timestamp();
  return new;
end;
$$;

create trigger notes_set_server_updated_at
before insert or update on public.notes
for each row execute function public.set_server_updated_at();

-- Row Level Security: each signed-in user can only see and change their own notes.
alter table public.notes enable row level security;

create policy "Users read own notes" on public.notes
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users insert own notes" on public.notes
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users update own notes" on public.notes
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users delete own notes" on public.notes
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.notes from anon;
grant select, insert, update, delete on public.notes to authenticated;
revoke all on function public.set_server_updated_at() from public, anon, authenticated;
