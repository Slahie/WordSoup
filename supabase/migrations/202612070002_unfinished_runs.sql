-- Why a ranked bowl never got a score: what the player did, and how many seconds into the bowl.
-- 'tracked' is false for runs issued before this, so they don't fill the report with unknowns.
alter table word_soup.runs
  add column left_reason text check (left_reason in ('quit','paused','hidden','closed')),
  add column left_second integer check (left_second between 0 and 90),
  add column tracked boolean not null default false;
alter table word_soup.runs alter column tracked set default true;

-- Quitting or closing the page settles a pause or tab switch just before it, whichever request lands first.
create function public.ws_left(p_player uuid, p_run uuid, p_reason text, p_second integer) returns void
language sql security definer set search_path = '' as $$
  update word_soup.runs set left_reason = p_reason, left_second = p_second
    where id = p_run and player_id = p_player and status = 'issued' and claimed_at is null
      and (left_reason is null or (left_reason in ('paused','hidden') and p_reason in ('quit','closed')));
$$;

-- The last 7 days, for the administration page. A ticket lives 20 minutes; until then a silent run may still finish.
create function public.ws_unfinished(p_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('reason', reason, 'from', since, 'total', total) order by total desc, reason, since), '[]'::jsonb)
  from (
    select case when r.claimed_at is not null then 'check' else coalesce(r.left_reason, 'unknown') end as reason,
      case when r.claimed_at is not null or r.left_reason is null then null
        when r.left_second < 10 then 0 when r.left_second < 30 then 10 when r.left_second < 60 then 30 else 60 end as since,
      count(*) as total
    from word_soup.runs r join word_soup.counted_players p on p.id = r.player_id
    where r.day between p_day - 6 and p_day and r.status = 'issued' and r.tracked
      and ((r.left_reason is not null and r.claimed_at is null) or r.issued_at < now() - interval '20 minutes')
    group by 1, 2
  ) groups
$$;

revoke all on function public.ws_left(uuid, uuid, text, integer), public.ws_unfinished(date) from public, anon, authenticated;
grant execute on function public.ws_left(uuid, uuid, text, integer), public.ws_unfinished(date) to service_role;
