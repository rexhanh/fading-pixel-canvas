-- Afterglow: a shared canvas where pixels fade unless someone repaints them.

create table public.pixels (
  x smallint not null check (x between 0 and 63),
  y smallint not null check (y between 0 and 63),
  color text not null check (color ~ '^#[0-9a-f]{6}$'),
  user_id uuid not null references auth.users on delete cascade,
  updated_at timestamptz not null default now(),
  primary key (x, y)
);

create table public.painters (
  user_id uuid primary key references auth.users on delete cascade,
  last_paint timestamptz not null default now(),
  total int not null default 0
);

alter table public.pixels enable row level security;
alter table public.painters enable row level security;

create policy "anyone reads pixels" on public.pixels for select to anon, authenticated using (true);
create policy "anyone reads painters" on public.painters for select to anon, authenticated using (true);

grant select on public.pixels, public.painters to anon, authenticated;
revoke insert, update, delete, truncate on public.pixels, public.painters from anon, authenticated;

-- The only write path. Rate limited per user inside the database,
-- so the cooldown cannot be bypassed from the client.
create function public.paint(px int, py int, pcolor text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'sign in first';
  end if;

  if exists (
    select 1 from public.painters
    where user_id = uid and last_paint > now() - interval '250 milliseconds'
  ) then
    raise exception 'cooldown';
  end if;

  insert into public.painters (user_id, total) values (uid, 1)
  on conflict (user_id) do update
    set last_paint = now(), total = public.painters.total + 1;

  insert into public.pixels (x, y, color, user_id)
  values (px, py, lower(pcolor), uid)
  on conflict (x, y) do update
    set color = excluded.color,
        user_id = excluded.user_id,
        updated_at = now();
end;
$$;

revoke execute on function public.paint(int, int, text) from public, anon;
grant execute on function public.paint(int, int, text) to authenticated;

alter publication supabase_realtime add table public.pixels;
