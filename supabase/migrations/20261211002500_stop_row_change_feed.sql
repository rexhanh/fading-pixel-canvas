-- The app now listens to database broadcasts, so stop streaming every row change.
alter publication supabase_realtime drop table public.pixels;
