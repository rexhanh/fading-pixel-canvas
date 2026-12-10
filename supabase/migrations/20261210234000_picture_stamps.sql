alter table public.painters add column last_stamp timestamptz;

-- Stamp a small picture (up to 24x24) in one call.
-- cells is row-major, w columns wide; null entries are transparent.
create function public.stamp(px int, py int, w int, cells text[])
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  n int := coalesce(array_length(cells, 1), 0);
  painted int;
begin
  if uid is null then
    raise exception 'sign in first';
  end if;

  if w is null or w < 1 or w > 24 or n < 1 or n > 576 or n % w <> 0 or n / w > 24
     or px is null or py is null or px < -24 or px > 99 or py < -24 or py > 99 then
    raise exception 'bad stamp';
  end if;

  if exists (
    select 1 from public.painters
    where user_id = uid and last_stamp > now() - interval '20 seconds'
  ) then
    raise exception 'stamp cooldown';
  end if;

  insert into public.painters (user_id, total, last_stamp) values (uid, n, now())
  on conflict (user_id) do update
    set last_stamp = now(), total = public.painters.total + excluded.total;

  insert into public.pixels (x, y, color, user_id)
  select px + ((t.i - 1) % w)::int, py + ((t.i - 1) / w)::int, lower(t.c), uid
  from unnest(cells) with ordinality as t(c, i)
  where t.c is not null
    and px + ((t.i - 1) % w) between 0 and 99
    and py + ((t.i - 1) / w) between 0 and 99
  on conflict (x, y) do update
    set color = excluded.color,
        user_id = excluded.user_id,
        updated_at = now();

  get diagnostics painted = row_count;
  return painted;
end;
$$;

revoke execute on function public.stamp(int, int, int, text[]) from public, anon;
grant execute on function public.stamp(int, int, int, text[]) to authenticated;
