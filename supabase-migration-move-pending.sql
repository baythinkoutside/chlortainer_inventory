-- supabase-migration-move-pending
-- Bin moves in two steps: a part pulled from its bin is set aside as "Move pending"
-- (location cleared, old location kept in move_from) until it is placed in a new
-- bin, put back, or made inactive. The pending fields are cleared on placement.
alter table public.parts add column if not exists move_from       text;
alter table public.parts add column if not exists move_pending_at timestamptz;
alter table public.parts add column if not exists move_pending_by text;

comment on column public.parts.move_from       is 'Location the part was pulled from while a move is pending';
comment on column public.parts.move_pending_at is 'Set when the part was pulled from its bin and set aside; null = not pending';
comment on column public.parts.move_pending_by is 'Email of the user who set the part aside';

create index if not exists parts_move_pending_idx on public.parts(move_pending_at) where move_pending_at is not null;
