-- One public row that the GitHub Actions keep-alive workflow reads every 3 days,
-- so the free Supabase project is not paused for inactivity. It holds no user data.

create table public.heartbeat (
  id int primary key,
  note text not null
);
insert into public.heartbeat (id, note) values (1, 'Read every few days by GitHub Actions so the free project is not paused.');

alter table public.heartbeat enable row level security;
create policy "Anyone can read the heartbeat row" on public.heartbeat
  for select to anon, authenticated using (true);
revoke all on public.heartbeat from anon, authenticated;
grant select on public.heartbeat to anon, authenticated;
