-- Canvas grows to 160x160 and stamps to 48x48.
alter table public.pixels
  drop constraint pixels_x_check,
  drop constraint pixels_y_check,
  add constraint pixels_x_check check (x between 0 and 159),
  add constraint pixels_y_check check (y between 0 and 159);

-- Live updates now go out as Realtime Broadcast messages sent from the database:
-- one message per painted pixel and ONE message per stamp (instead of one per row).
-- The 'canvas' topic is private: anyone may listen, only the database can send.
create policy "anyone can listen to the canvas topic"
  on realtime.messages for select
  to anon, authenticated
  using (realtime.topic() = 'canvas');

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

  perform realtime.send(
    jsonb_build_object('x', px, 'y', py, 'c', lower(pcolor),
                       't', (extract(epoch from now()) * 1000)::bigint),
    'pixel', 'canvas', true);
end;
$$;

create or replace function public.stamp(px int, py int, w int, cells text[])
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

  if w is null or w < 1 or w > 48 or n < 1 or n > 2304 or n % w <> 0 or n / w > 48
     or px is null or py is null or px < -48 or px > 159 or py < -48 or py > 159 then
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
    and px + ((t.i - 1) % w) between 0 and 159
    and py + ((t.i - 1) / w) between 0 and 159
  on conflict (x, y) do update
    set color = excluded.color,
        user_id = excluded.user_id,
        updated_at = now();

  get diagnostics painted = row_count;

  perform realtime.send(
    jsonb_build_object('x', px, 'y', py, 'w', w, 'cells', to_jsonb(cells),
                       't', (extract(epoch from now()) * 1000)::bigint),
    'stamp', 'canvas', true);

  return painted;
end;
$$;
