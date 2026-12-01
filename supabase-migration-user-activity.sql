-- supabase-migration-user-activity
-- "Who's using the app" for the Admin → Users tab (same idea as the SCM Field Survey app).
--   user_activity: one row per user, overwritten by a check-in from the browser
--   every ~2 minutes while the app is open (last_seen_at + the tab they're on).
--   One row per person, so it never grows.
--   touch_user_activity(path): the check-in. Returns false when the account has
--   been deactivated (banned), so the app can sign that person out right away.
--   admin_user_activity(): admin-only read that combines the check-in with
--   Supabase's own sign-in records (last sign-in, last session refresh).
-- The table has no access rules on purpose — only these two functions touch it.

begin;

create table if not exists public.user_activity (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  last_seen_at timestamptz not null default now(),
  last_path    text
);

comment on table public.user_activity is
  'Latest app check-in per user (overwritten, not a history). Written by touch_user_activity(), read by admin_user_activity().';

alter table public.user_activity enable row level security;
-- No policies on purpose: no direct reads or writes from the browser.

create or replace function public.touch_user_activity(p_path text default null)
returns boolean
language plpgsql volatile security definer
set search_path to 'public', 'auth'
as $$
declare
  v_banned timestamptz;
begin
  if auth.uid() is null then
    return false;
  end if;
  select u.banned_until into v_banned from auth.users u where u.id = auth.uid();
  if not found or (v_banned is not null and v_banned > now()) then
    return false;   -- deactivated (or deleted): the app signs out
  end if;
  insert into public.user_activity as a (user_id, last_seen_at, last_path)
  values (auth.uid(), now(), left(p_path, 200))
  on conflict (user_id) do update
    set last_seen_at = excluded.last_seen_at,
        last_path    = excluded.last_path;
  return true;
end;
$$;

create or replace function public.admin_user_activity()
returns table (
  user_id          uuid,
  last_seen_at     timestamptz,
  last_path        text,
  last_sign_in_at  timestamptz,
  last_session_at  timestamptz
)
language plpgsql stable security definer
set search_path to 'public', 'auth'
as $$
#variable_conflict use_column
begin
  -- Read the role from the user record, not the token, so a just-changed role counts.
  if coalesce((select u.raw_app_meta_data->>'role' from auth.users u where u.id = auth.uid()), '') <> 'admin' then
    raise exception 'Administrators only';
  end if;
  return query
    select u.id,
           a.last_seen_at,
           a.last_path,
           u.last_sign_in_at,
           (select max(coalesce(s.refreshed_at, s.updated_at, s.created_at))
              from auth.sessions s where s.user_id = u.id)
    from auth.users u
    left join public.user_activity a on a.user_id = u.id;
end;
$$;

revoke all on function public.touch_user_activity(text) from public, anon;
revoke all on function public.admin_user_activity()    from public, anon;
grant execute on function public.touch_user_activity(text) to authenticated;
grant execute on function public.admin_user_activity()    to authenticated;

commit;

-- ── Verification (run after) ────────────────────────────────────────
-- Expect: user_activity | true (RLS on) | 0 policies
-- select c.relname, c.relrowsecurity,
--        (select count(*) from pg_policies where tablename = 'user_activity') as policies
-- from pg_class c where c.relname = 'user_activity';
