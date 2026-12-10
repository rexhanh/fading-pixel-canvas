-- Shorten the per-user cooldown so dragging to draw feels smooth.
create or replace function public.paint(px int, py int, pcolor text)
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
    where user_id = uid and last_paint > now() - interval '80 milliseconds'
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
