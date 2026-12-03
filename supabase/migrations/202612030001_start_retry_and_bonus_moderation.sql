-- A ranked start whose response was lost (timeout, dropped mobile connection) used to burn the
-- player's daily attempt: the run row existed, so every later start returned 'attempt'. The client
-- now sends a key with each start and resends the same key when it never received a ticket; the
-- same key gets the same unplayed ticket back. A reload makes a new key, so a bowl that was already
-- seen can't be restarted.
alter table word_soup.runs add column start_key text;

drop function public.ws_start(uuid, boolean, date, bigint, integer, text);
create function public.ws_start(p_player uuid, p_registered boolean, p_day date, p_seed bigint, p_rules integer,
  p_source text, p_key text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_run word_soup.runs;
begin
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  insert into word_soup.runs(player_id, day, seed, rules, start_key)
    values (p_player, p_day, p_seed, p_rules, p_key)
    on conflict (player_id, day) do nothing returning * into v_run;
  if v_run.id is null and p_key is not null then
    select * into v_run from word_soup.runs
      where player_id = p_player and day = p_day and start_key = p_key and rules = p_rules
        and status = 'issued' and claimed_at is null and issued_at > now() - interval '15 minutes';
  end if;
  if v_run.id is null then return null; end if;
  return jsonb_build_object('id', v_run.id, 'seed', v_run.seed, 'day', v_run.day, 'rules', v_run.rules);
end
$$;

-- Moderation covers practice and 1v1 bowls too, and removing a result also removes it from the game count.
create or replace function public.ws_moderate(p_actor uuid, p_target uuid, p_action text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_player uuid;
  v_day date;
  v_points integer;
  v_bonus boolean := false;
begin
  if not exists(select 1 from word_soup.admins where player_id = p_actor) then return false; end if;
  select player_id, day, points into v_player, v_day, v_points from word_soup.runs where id = p_target;
  if not found then
    -- Practice and 1v1 bowls carry their own flags and lifetime points.
    select player_id, day, points into v_player, v_day, v_points from word_soup.bonus_runs where id = p_target;
    if not found then return false; end if;
    v_bonus := true;
  end if;
  perform 1 from word_soup.players where id = v_player for update;
  if p_action = 'clear_flag' then
    update word_soup.runs set flag = null where id = p_target;
    update word_soup.bonus_runs set flag = null where id = p_target;
  elsif p_action = 'reset_name' then
    update word_soup.players set username = word_soup.guest_name(v_player), renamed_at = now() where id = v_player;
  elsif p_action = 'remove_result' and v_bonus then
    update word_soup.bonus_runs set status = 'removed', flag = coalesce(flag, 'moderated')
      where id = p_target and status = 'verified';
    if not found then return false; end if;
    update word_soup.lifetime set points = greatest(0, points - coalesce(v_points, 0)), games = greatest(0, games - 1)
      where player_id = v_player;
  elsif p_action = 'remove_result' then
    update word_soup.runs set status = 'removed', flag = coalesce(flag, 'moderated')
      where id = p_target and status = 'verified';
    if not found then return false; end if;
    update word_soup.lifetime set points = greatest(0, points - coalesce(v_points, 0)), games = greatest(0, games - 1)
      where player_id = v_player;
    delete from word_soup.bests where player_id = v_player and (
      period = 'all' or (period = 'weekly' and since = date_trunc('week', v_day::timestamp)::date));
    insert into word_soup.bests(period, since, player_id, score)
      select 'all', date '2000-01-01', v_player, max(score) from word_soup.runs
        where player_id = v_player and status = 'verified' having count(*) > 0
      union all
      select 'weekly', date_trunc('week', v_day::timestamp)::date, v_player, max(score)
        from word_soup.runs where player_id = v_player and status = 'verified'
          and day >= date_trunc('week', v_day::timestamp)::date and day < date_trunc('week', v_day::timestamp)::date + 7
        having count(*) > 0;
    delete from word_soup.skill where player_id = v_player;
  else
    return false;
  end if;
  insert into word_soup.moderation(actor, target, action) values (p_actor, p_target, p_action);
  return true;
end
$$;

create or replace function public.ws_admin(p_actor uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from word_soup.admins where player_id = p_actor) then return null; end if;
  return jsonb_build_object(
    'dau', (select count(*) from word_soup.activity where day = p_day),
    'mau', (select count(distinct player_id) from word_soup.activity where day between p_day - 29 and p_day),
    'newPlayers', (select count(*) from word_soup.players where (joined_at at time zone 'America/New_York')::date = p_day),
    'returning', (select count(*) from word_soup.activity a join word_soup.players p on p.id = a.player_id
      where a.day = p_day and (p.joined_at at time zone 'America/New_York')::date < p_day),
    'started', (select count(*) from word_soup.runs where day = p_day),
    'completed', (select count(*) from word_soup.runs where day = p_day and status = 'verified'),
    'averageDuration', (select round(avg(duration_seconds)) from word_soup.runs where day = p_day and status = 'verified'),
    'conversion', (select round(100 * avg(registered::integer), 2) from word_soup.players
      where joined_at >= now() - interval '30 days'),
    'retention', (select jsonb_object_agg(n, percentage) from (
      select n, round(100 * avg((a.player_id is not null)::integer), 2) percentage
      from (values (1), (7), (30)) v(n)
      left join word_soup.players p on (p.joined_at at time zone 'America/New_York')::date between p_day - n - 29 and p_day - n
      left join word_soup.activity a on a.player_id = p.id and a.day = (p.joined_at at time zone 'America/New_York')::date + n
      group by n having count(p.id) > 0
    ) cohorts),
    'sources', (select coalesce(jsonb_object_agg(source, total), '{}'::jsonb) from (
      select source, count(*) total from word_soup.activity where day between p_day - 29 and p_day group by source
    ) sources),
    'scores', (select coalesce(jsonb_object_agg(floor, total), '{}'::jsonb) from (
      select (score / 500) * 500 as floor, count(*) total from word_soup.runs where day = p_day and status = 'verified' group by 1
    ) buckets),
    'errors', (select coalesce(jsonb_object_agg(code, total), '{}'::jsonb) from (
      select code, sum(hits) total from word_soup.errors where day between p_day - 6 and p_day group by code
    ) errors),
    'flags', (select coalesce(jsonb_agg(f order by f.finished_at desc), '[]'::jsonb) from (
      select * from (
        select r.id, r.day, p.username, r.score, r.flag, r.status, 'daily' as kind, r.finished_at
        from word_soup.runs r join word_soup.players p on p.id = r.player_id
        where r.flag is not null
        union all
        select b.id, b.day, p.username, b.score, b.flag, b.status, b.kind, b.finished_at
        from word_soup.bonus_runs b join word_soup.players p on p.id = b.player_id
        where b.flag is not null
      ) all_flags order by finished_at desc nulls last limit 50
    ) f)
  );
end
$$;

-- create or replace keeps the existing grants on ws_moderate and ws_admin; ws_start was recreated.
revoke all on function public.ws_start(uuid, boolean, date, bigint, integer, text, text) from public, anon, authenticated;
grant execute on function public.ws_start(uuid, boolean, date, bigint, integer, text, text) to service_role;
