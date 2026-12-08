-- Every finished bowl counts. There is no daily attempt and no practice any more: each solo game is a fresh ranked
-- bowl, and its points add to the player's total for the day and to their lifetime total. Speedruns (empty the bowl
-- against the clock, as often as you like) have their own boards: fastest today and fastest ever.
--
-- New bowls of every kind live in word_soup.bonus_runs. word_soup.runs keeps the old one-a-day results, and the
-- functions behind them (ws_start, ws_claim, ws_finish, ws_bonus_start...) stay so the previous release keeps working
-- while this one is being deployed.

alter table word_soup.bonus_runs drop constraint bonus_runs_kind_check;
alter table word_soup.bonus_runs
  add constraint bonus_runs_kind_check check (kind in ('ranked','versus','speedrun','practice')),
  add column time_ms integer check (time_ms > 0),
  add column left_reason text check (left_reason in ('quit','hidden','closed')),
  add column left_second integer check (left_second between 0 and 90),
  add column tracked boolean not null default false;
alter table word_soup.bonus_runs alter column tracked set default true;
update word_soup.bonus_runs set kind = 'ranked' where kind = 'practice';
create index speed_runs on word_soup.bonus_runs (player_id, time_ms) where kind = 'speedrun' and status = 'verified';

-- What each player earned on each day: the daily board, the streak and the history on the account page.
create table word_soup.daily_points (
  day date not null,
  player_id uuid not null references word_soup.players on delete cascade,
  points bigint not null default 0 check (points >= 0),
  games integer not null default 0,
  primary key (day, player_id)
);
create index daily_points_board on word_soup.daily_points (day, points desc, player_id);
create index daily_points_player on word_soup.daily_points (player_id, day desc);
alter table word_soup.daily_points enable row level security;
revoke all on word_soup.daily_points from public, anon, authenticated;

alter table word_soup.lifetime
  add column best integer not null default 0,
  add column words bigint not null default 0;

with played as (
  select player_id, day, score, points, summary from word_soup.runs where status = 'verified'
  union all
  select player_id, day, score, points, summary from word_soup.bonus_runs where status = 'verified'
), days as (
  insert into word_soup.daily_points(day, player_id, points, games)
    select day, player_id, coalesce(sum(points), 0), count(*) from played group by day, player_id
)
update word_soup.lifetime l set best = t.best, words = t.words
  from (select player_id, coalesce(max(score), 0) as best, coalesce(sum((summary->>'wordCount')::integer), 0) as words
    from played group by player_id) t
  where t.player_id = l.player_id;

-- Consecutive days with a finished bowl of any kind, ending today or yesterday.
create or replace function word_soup.streak(p_player uuid, p_day date) returns integer
language sql stable set search_path = '' as $$
  with days as (
    select p_day - day as back, row_number() over (order by day desc) - 1 as idx
    from word_soup.daily_points where player_id = p_player and day <= p_day and day > p_day - 400
  ), head as (select min(back) as first from days)
  select count(*)::integer from days, head where head.first <= 1 and days.back - days.idx = head.first
$$;

-- As before, plus the day's total. Callers hold the player's row lock.
create or replace function word_soup.award(p_player uuid, p_day date, p_score integer) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_streak integer;
  v_bonus numeric;
  v_points integer;
  v_today word_soup.daily_points;
  v_total bigint;
  v_croutons integer := p_score / 500;
  v_balance bigint;
begin
  insert into word_soup.daily_points(day, player_id, games) values (p_day, p_player, 1)
    on conflict (day, player_id) do update set games = word_soup.daily_points.games + 1;
  v_streak := word_soup.streak(p_player, p_day);
  v_bonus := word_soup.streak_bonus(v_streak);
  v_points := floor(greatest(p_score, 0) * v_bonus)::integer;
  update word_soup.daily_points set points = points + v_points where day = p_day and player_id = p_player returning * into v_today;
  insert into word_soup.lifetime(player_id, points, games) values (p_player, v_points, 1)
    on conflict (player_id) do update
      set points = word_soup.lifetime.points + excluded.points, games = word_soup.lifetime.games + 1
    returning points into v_total;
  insert into word_soup.kitchen(player_id, croutons, earned) values (p_player, v_croutons, v_croutons)
    on conflict (player_id) do update
      set croutons = word_soup.kitchen.croutons + excluded.croutons, earned = word_soup.kitchen.earned + excluded.earned
    returning croutons into v_balance;
  return jsonb_build_object('points', v_points, 'multiplier', v_bonus, 'streak', v_streak, 'lifetime', v_total,
    'today', v_today.points, 'todayGames', v_today.games, 'croutons', v_croutons, 'balance', v_balance);
end
$$;

-- Issues a bowl. A player can play a given 1v1 bowl once: a second request for it gets no id.
create function public.ws_bowl_start(p_player uuid, p_registered boolean, p_day date, p_kind text,
  p_seed bigint, p_rules integer, p_source text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
  v_upgrades jsonb;
begin
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  v_upgrades := case when p_kind = 'ranked' then word_soup.kitchen_levels(p_player) else '{}'::jsonb end;
  insert into word_soup.bonus_runs(player_id, kind, day, seed, rules, upgrades)
    values (p_player, p_kind, p_day, p_seed, p_rules, v_upgrades)
    on conflict (player_id, seed) do nothing returning id into v_id;
  return jsonb_build_object('id', v_id, 'upgrades', v_upgrades);
end
$$;

-- Ranked and 1v1 bowls take 90 seconds, so nobody finishes two that started within 85 seconds of each other.
-- Without a daily limit, that is what stops a script from playing many bowls at once.
create function public.ws_bowl_claim(p_player uuid, p_run uuid, p_rules integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_run word_soup.bonus_runs;
begin
  perform 1 from word_soup.players where id = p_player for update;
  select * into v_run from word_soup.bonus_runs where id = p_run and player_id = p_player for update;
  if not found then return jsonb_build_object('status', 'missing'); end if;
  if v_run.status = 'verified' then return jsonb_build_object('status', 'finished', 'result', v_run.result); end if;
  if v_run.status <> 'issued' then return jsonb_build_object('status', 'closed'); end if;
  if v_run.rules <> p_rules then return jsonb_build_object('status', 'version'); end if;
  if now() > v_run.issued_at + interval '20 minutes' then return jsonb_build_object('status', 'expired'); end if;
  if v_run.kind <> 'speedrun' then
    if now() < v_run.issued_at + interval '90 seconds' then return jsonb_build_object('status', 'early'); end if;
    if exists (select 1 from word_soup.bonus_runs o where o.player_id = p_player and o.id <> p_run and o.kind <> 'speedrun'
      and o.status in ('issued','verified') and o.claimed_at is not null
      and o.issued_at > v_run.issued_at - interval '85 seconds' and o.issued_at < v_run.issued_at + interval '85 seconds') then
      return jsonb_build_object('status', 'overlap');
    end if;
  end if;
  if v_run.claimed_at > now() - interval '15 seconds' then return jsonb_build_object('status', 'busy'); end if;
  update word_soup.bonus_runs set claim_id = gen_random_uuid(), claimed_at = now() where id = p_run returning * into v_run;
  return jsonb_build_object('status', 'claimed', 'claim', v_run.claim_id, 'kind', v_run.kind, 'seed', v_run.seed,
    'upgrades', v_run.upgrades, 'age', floor(extract(epoch from now() - v_run.issued_at) * 1000));
end
$$;

-- Ranked and 1v1 scores become points. A speedrun is only about its time, but it counts as a game played that day.
create function public.ws_bowl_finish(p_player uuid, p_run uuid, p_claim uuid, p_summary jsonb, p_hash text, p_flag text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run word_soup.bonus_runs;
  v_score integer := (p_summary->>'score')::integer;
  v_time integer;
  v_previous integer;
  v_award jsonb;
  v_result jsonb;
begin
  perform 1 from word_soup.players where id = p_player for update;
  select * into v_run from word_soup.bonus_runs where id = p_run and player_id = p_player for update;
  if not found then return null; end if;
  if v_run.status = 'verified' then return v_run.result; end if;
  if v_run.status <> 'issued' or v_run.claim_id is distinct from p_claim then return null; end if;
  v_result := jsonb_build_object('id', p_run, 'kind', v_run.kind, 'score', v_score);
  if v_run.kind = 'speedrun' then
    v_time := (p_summary->>'time')::integer;
    select min(time_ms) into v_previous from word_soup.bonus_runs
      where player_id = p_player and kind = 'speedrun' and status = 'verified';
    v_award := word_soup.award(p_player, v_run.day, 0);
    v_result := v_result || jsonb_build_object('time', v_time, 'best', least(v_time, v_previous),
      'newBest', v_previous is null or v_time < v_previous);
  else
    select best into v_previous from word_soup.lifetime where player_id = p_player;
    v_award := word_soup.award(p_player, v_run.day, v_score);
    update word_soup.lifetime set best = greatest(best, v_score) where player_id = p_player;
    v_result := v_result || jsonb_build_object('best', greatest(v_score, v_previous), 'newBest', v_score > coalesce(v_previous, 0));
  end if;
  update word_soup.lifetime set words = words + coalesce((p_summary->>'wordCount')::integer, 0) where player_id = p_player;
  v_result := v_result || v_award;
  update word_soup.bonus_runs set status = 'verified', finished_at = now(), score = v_score, time_ms = v_time, summary = p_summary,
    replay_hash = p_hash, flag = p_flag, points = (v_award->>'points')::integer, result = v_result
    where id = p_run;
  return v_result;
end
$$;

-- The four boards: 'daily' and 'points' (the day's and the lifetime total), 'speed' and 'speed-all' (fastest times in ms).
create function word_soup.board(p_period text, p_day date) returns table (player_id uuid, value bigint, sort bigint)
language sql stable as $$
  select d.player_id, d.points, -d.points from word_soup.daily_points d where p_period = 'daily' and d.day = p_day and d.points > 0
  union all
  select l.player_id, l.points, -l.points from word_soup.lifetime l where p_period = 'points' and l.points > 0
  union all
  select b.player_id, min(b.time_ms)::bigint, min(b.time_ms)::bigint from word_soup.bonus_runs b
    where p_period in ('speed','speed-all') and b.kind = 'speedrun' and b.status = 'verified' and (p_period = 'speed-all' or b.day = p_day)
    group by b.player_id
$$;

create or replace function public.ws_leaderboard(p_period text, p_day date, p_offset integer, p_limit integer) returns jsonb
language sql stable security definer set search_path = '' as $$
  with ranked as (
    select player_id, value, sort, rank() over (order by sort) as place, row_number() over (order by sort, player_id) as pos
    from word_soup.board(p_period, p_day) order by sort, player_id offset p_offset limit p_limit + 1
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object('rank', r.place, 'username', p.username, 'value', r.value) order by r.pos)
      from ranked r join word_soup.players p on p.id = r.player_id where r.pos <= p_offset + p_limit), '[]'::jsonb),
    'more', (select count(*) > p_limit from ranked)
  );
$$;

create or replace function public.ws_around(p_player uuid, p_day date, p_period text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with ranked as (
    select player_id, value, rank() over (order by sort) as place, row_number() over (order by sort, player_id) as pos
    from word_soup.board(p_period, p_day)
  ), me as (select * from ranked where player_id = p_player)
  select case when exists(select 1 from me) then jsonb_build_object(
    'place', (select place from me), 'players', (select count(*) from ranked), 'value', (select value from me),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
        'rank', r.place, 'pos', r.pos, 'username', p.username, 'value', r.value, 'me', r.player_id = p_player
      ) order by r.pos), '[]'::jsonb)
      from ranked r join word_soup.players p on p.id = r.player_id, me
      where r.pos <= 3 or r.pos between me.pos - 2 and me.pos + 2)
  ) end
$$;

create or replace function public.ws_profile(p_player uuid, p_registered boolean, p_day date, p_source text, p_offset integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_profile jsonb;
  v_streak integer;
begin
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  v_streak := word_soup.streak(p_player, p_day);
  select jsonb_build_object(
    'username', p.username, 'registered', p.registered, 'admin', exists(select 1 from word_soup.admins a where a.player_id = p.id),
    'points', coalesce(l.points, 0), 'games', coalesce(l.games, 0), 'words', coalesce(l.words, 0), 'best', coalesce(l.best, 0),
    'today', coalesce((select d.points from word_soup.daily_points d where d.day = p_day and d.player_id = p.id), 0),
    'bestTime', (select min(b.time_ms) from word_soup.bonus_runs b where b.player_id = p.id and b.kind = 'speedrun' and b.status = 'verified'),
    'streak', v_streak, 'multiplier', word_soup.streak_bonus(v_streak),
    'history', (select coalesce(jsonb_agg(h order by h.day desc), '[]'::jsonb)
      from (select d.day, d.points, d.games from word_soup.daily_points d where d.player_id = p.id
        order by d.day desc limit 21 offset p_offset) h)
  ) into v_profile from word_soup.players p left join word_soup.lifetime l on l.player_id = p.id
    where p.id = p_player;
  return v_profile;
end
$$;

-- Removing a result takes its points off the day and the lifetime total, and a speedrun off its boards.
create or replace function public.ws_moderate(p_actor uuid, p_target uuid, p_action text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_player uuid;
  v_day date;
  v_points integer;
  v_words integer;
begin
  if not exists(select 1 from word_soup.admins where player_id = p_actor) then return false; end if;
  select player_id, day, coalesce(points, 0), coalesce((summary->>'wordCount')::integer, 0) into v_player, v_day, v_points, v_words from (
    select id, player_id, day, points, summary from word_soup.runs where id = p_target
    union all
    select id, player_id, day, points, summary from word_soup.bonus_runs where id = p_target
  ) target;
  if not found then return false; end if;
  perform 1 from word_soup.players where id = v_player for update;
  if p_action = 'clear_flag' then
    update word_soup.runs set flag = null where id = p_target;
    update word_soup.bonus_runs set flag = null where id = p_target;
  elsif p_action = 'reset_name' then
    update word_soup.players set username = word_soup.guest_name(v_player), renamed_at = now() where id = v_player;
  elsif p_action = 'remove_result' then
    update word_soup.runs set status = 'removed', flag = coalesce(flag, 'moderated') where id = p_target and status = 'verified';
    if not found then
      update word_soup.bonus_runs set status = 'removed', flag = coalesce(flag, 'moderated') where id = p_target and status = 'verified';
      if not found then return false; end if;
    end if;
    update word_soup.daily_points set points = greatest(0, points - v_points), games = games - 1 where day = v_day and player_id = v_player;
    delete from word_soup.daily_points where day = v_day and player_id = v_player and games <= 0;
    update word_soup.lifetime set points = greatest(0, points - v_points), games = greatest(0, games - 1), words = greatest(0, words - v_words),
      best = coalesce((select max(score) from (
        select score from word_soup.runs where player_id = v_player and status = 'verified'
        union all
        select score from word_soup.bonus_runs where player_id = v_player and status = 'verified' and kind <> 'speedrun'
      ) left_over), 0)
      where player_id = v_player;
  else
    return false;
  end if;
  insert into word_soup.moderation(actor, target, action) values (p_actor, p_target, p_action);
  return true;
end
$$;

-- Ranked bowls for the administration page: the old one-a-day runs and today's kind.
create view word_soup.ranked_bowls as
  select id, player_id, day, status, score, issued_at, claimed_at, finished_at, left_reason, left_second, tracked from word_soup.runs
  union all
  select id, player_id, day, status, score, issued_at, claimed_at, finished_at, left_reason, left_second, tracked
    from word_soup.bonus_runs where kind = 'ranked';
revoke all on word_soup.ranked_bowls from public, anon, authenticated;

create or replace function public.ws_admin(p_actor uuid, p_day date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists(select 1 from word_soup.admins where player_id = p_actor) then return null; end if;
  return jsonb_build_object(
    'dau', (select count(distinct player_id) from word_soup.counted_plays where day = p_day),
    'mau', (select count(distinct player_id) from word_soup.counted_plays where day between p_day - 29 and p_day),
    'totalBowls', (select coalesce(sum(l.games), 0) from word_soup.lifetime l join word_soup.counted_players p on p.id = l.player_id),
    'newPlayers', (select count(*) from word_soup.counted_players where (joined_at at time zone 'America/New_York')::date = p_day),
    'returning', (select count(distinct a.player_id) from word_soup.counted_plays a join word_soup.players p on p.id = a.player_id
      where a.day = p_day and (p.joined_at at time zone 'America/New_York')::date < p_day),
    'started', (select count(*) from word_soup.ranked_bowls r join word_soup.counted_players p on p.id = r.player_id where r.day = p_day),
    'completed', (select count(*) from word_soup.ranked_bowls r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.status = 'verified'),
    'averageDuration', (select round(avg(extract(epoch from r.finished_at - r.issued_at)))
      from word_soup.ranked_bowls r join word_soup.counted_players p on p.id = r.player_id where r.day = p_day and r.status = 'verified'),
    'speedStarted', (select count(*) from word_soup.bonus_runs r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.kind = 'speedrun'),
    'speedCompleted', (select count(*) from word_soup.bonus_runs r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.kind = 'speedrun' and r.status = 'verified'),
    'conversion', (select round(100 * avg(registered::integer), 2) from word_soup.counted_players
      where joined_at >= now() - interval '30 days'),
    -- Retention and traffic sources still describe visits.
    'retention', (select jsonb_object_agg(n, percentage) from (
      select n, round(100 * avg((a.player_id is not null)::integer), 2) percentage
      from (values (1), (7), (30)) v(n)
      left join word_soup.counted_players p on (p.joined_at at time zone 'America/New_York')::date between p_day - n - 29 and p_day - n
      left join word_soup.activity a on a.player_id = p.id and a.day = (p.joined_at at time zone 'America/New_York')::date + n
      group by n having count(p.id) > 0
    ) cohorts),
    'sources', (select coalesce(jsonb_object_agg(source, total), '{}'::jsonb) from (
      select a.source, count(*) total from word_soup.activity a join word_soup.counted_players p on p.id = a.player_id
      where a.day between p_day - 29 and p_day group by a.source
    ) sources),
    'scores', (select coalesce(jsonb_object_agg(floor, total), '{}'::jsonb) from (
      select (r.score / 500) * 500 as floor, count(*) total from word_soup.ranked_bowls r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.status = 'verified' group by 1
    ) buckets),
    'errors', (select coalesce(jsonb_object_agg(code, total), '{}'::jsonb) from (
      select code, sum(hits) total from word_soup.errors where day between p_day - 6 and p_day group by code
    ) errors),
    'flags', (select coalesce(jsonb_agg(f order by f.finished_at desc), '[]'::jsonb) from (
      select * from (
        select r.id, r.day, p.username, r.score, null::integer as time, r.flag, r.status, 'ranked' as kind, r.finished_at
        from word_soup.runs r join word_soup.players p on p.id = r.player_id
        where r.flag is not null
        union all
        select b.id, b.day, p.username, b.score, b.time_ms, b.flag, b.status, b.kind, b.finished_at
        from word_soup.bonus_runs b join word_soup.players p on p.id = b.player_id
        where b.flag is not null
      ) all_flags order by finished_at desc nulls last limit 50
    ) f)
  );
end
$$;

-- Where players leave a ranked bowl. Pausing is fine now, and a bowl left in the background can still be finished,
-- so the last report stands, except that going out of sight never replaces the quit or close at the same second.
create or replace function public.ws_left(p_player uuid, p_run uuid, p_reason text, p_second integer) returns void
language sql security definer set search_path = '' as $$
  update word_soup.bonus_runs set left_reason = p_reason, left_second = p_second
    where id = p_run and player_id = p_player and status = 'issued' and claimed_at is null
      and not (p_reason = 'hidden' and left_reason is not null and left_second = p_second);
$$;

create or replace function public.ws_unfinished(p_day date) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('reason', reason, 'from', since, 'total', total) order by total desc, reason, since), '[]'::jsonb)
  from (
    select case when r.claimed_at is not null then 'check' else coalesce(r.left_reason, 'unknown') end as reason,
      case when r.claimed_at is not null or r.left_reason is null then null
        when r.left_second < 10 then 0 when r.left_second < 30 then 10 when r.left_second < 60 then 30 else 60 end as since,
      count(*) as total
    from word_soup.ranked_bowls r join word_soup.counted_players p on p.id = r.player_id
    where r.day between p_day - 6 and p_day and r.status = 'issued' and r.tracked
      and ((r.left_reason in ('quit','closed') and r.claimed_at is null) or r.issued_at < now() - interval '20 minutes')
    group by 1, 2
  ) groups
$$;

create or replace function word_soup.maintenance() returns void
language plpgsql set search_path = '' as $$
declare today date := (now() at time zone 'America/New_York')::date;
begin
  delete from word_soup.rate_limits where window_start < now() - interval '2 days';
  delete from word_soup.activity where day < today - 90;
  delete from word_soup.errors where day < today - 90;
  -- Abandoned bowls only matter to the 7-day report. Finished ones are kept a month for moderation, and each
  -- player's fastest speedrun is kept for good.
  delete from word_soup.bonus_runs where status = 'issued' and day < today - 8;
  delete from word_soup.bonus_runs b where b.day < today - 30 and not (b.kind = 'speedrun' and b.status = 'verified'
    and b.id = (select f.id from word_soup.bonus_runs f where f.player_id = b.player_id and f.kind = 'speedrun' and f.status = 'verified'
      order by f.time_ms, f.id limit 1));
end
$$;

revoke all on function word_soup.board(text, date) from public, anon, authenticated;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('ws_bowl_start', 'ws_bowl_claim', 'ws_bowl_finish') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
