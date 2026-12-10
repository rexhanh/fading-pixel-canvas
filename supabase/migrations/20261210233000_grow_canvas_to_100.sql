-- Grow the canvas from 64x64 to 100x100.
alter table public.pixels
  drop constraint pixels_x_check,
  drop constraint pixels_y_check,
  add constraint pixels_x_check check (x between 0 and 99),
  add constraint pixels_y_check check (y between 0 and 99);
