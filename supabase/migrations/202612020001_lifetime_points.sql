-- Lifetime points: every verified bowl (the daily ranked run, practice bowls and 1v1 matches)
-- adds its score times a daily-streak bonus. The daily board still uses only the first ranked run.

create table word_soup.lifetime (
  player_id uuid primary key references word_soup.players on delete cascade,
  points bigint not null default 0 check (points >= 0),
  games integer not null default 0
);
create index lifetime_board on word_soup.lifetime (points desc, player_id);

-- Extra verified bowls. Seeds are issued by the server (practice) or signed by it (1v1),
-- so a player can't pick a bowl they have solved in advance.
create table word_soup.bonus_runs (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references word_soup.players on delete cascade,
  kind text not null check (kind in ('practice','versus')),
  day date not null,
  seed bigint not null check (seed between 0 and 4294967295),
  rules integer not null,
  issued_at timestamptz not null default now(),
  claimed_at timestamptz,
  claim_id uuid,
  finished_at timestamptz,
  status text not null default 'issued' check (status in ('issued','verified','rejected','removed')),
  score integer check (score >= 0),
  points integer check (points >= 0),
  summary jsonb,
  result jsonb,
  flag text,
  replay_hash text,
  unique (player_id, seed)
);
create index bonus_by_day on word_soup.bonus_runs (player_id, day, kind);
create index bonus_flagged on word_soup.bonus_runs (finished_at desc) where flag is not null;

alter table word_soup.lifetime enable row level security;
alter table word_soup.bonus_runs enable row level security;
alter table word_soup.runs add column points integer check (points >= 0);

-- Consecutive days with a verified ranked run, ending today or yesterday.
create function word_soup.streak(p_player uuid, p_day date) returns integer
language sql stable set search_path = '' as $$
  with days as (
    select p_day - day as back, row_number() over (order by day desc) - 1 as idx
    from word_soup.runs where player_id = p_player and status = 'verified' and day <= p_day and day > p_day - 400
  ), head as (select min(back) as first from days)
  select count(*)::integer from days, head where head.first <= 1 and days.back - days.idx = head.first
$$;

create function word_soup.streak_bonus(p_streak integer) returns numeric
language sql immutable set search_path = '' as $$
  select (case when p_streak >= 30 then 1.5 when p_streak >= 14 then 1.3 when p_streak >= 7 then 1.2
    when p_streak >= 3 then 1.1 else 1.0 end)::numeric
$$;

create function word_soup.award(p_player uuid, p_day date, p_score integer) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_streak integer := word_soup.streak(p_player, p_day);
  v_bonus numeric := word_soup.streak_bonus(v_streak);
  v_points integer := floor(greatest(p_score, 0) * v_bonus)::integer;
  v_total bigint;
begin
  insert into word_soup.lifetime(player_id, points, games) values (p_player, v_points, 1)
    on conflict (player_id) do update
      set points = word_soup.lifetime.points + excluded.points, games = word_soup.lifetime.games + 1
    returning points into v_total;
  return jsonb_build_object('points', v_points, 'multiplier', v_bonus, 'streak', v_streak, 'lifetime', v_total);
end
$$;

-- Ranked finish: unchanged, plus lifetime points (stored in the result so retries return the same award).
create or replace function public.ws_finish(p_player uuid, p_run uuid, p_claim uuid, p_summary jsonb, p_hash text, p_flag text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run word_soup.runs;
  v_score integer := (p_summary->>'score')::integer;
  v_previous integer;
  v_before bigint;
  v_after bigint;
  v_rank bigint;
  v_players bigint;
  v_award jsonb;
  v_result jsonb;
begin
  perform 1 from word_soup.players where id = p_player for update;
  select * into v_run from word_soup.runs where id = p_run and player_id = p_player for update;
  if not found then return null; end if;
  if v_run.status = 'verified' then return v_run.result; end if;
  if v_run.status <> 'issued' or v_run.claim_id is distinct from p_claim then return null; end if;
  select score into v_previous from word_soup.bests
    where period = 'all' and since = date '2000-01-01' and player_id = p_player;
  if v_previous is not null and v_score > v_previous then
    select 1 + count(*) into v_before from word_soup.bests
      where period = 'all' and since = date '2000-01-01' and score > v_previous;
    select 1 + count(*) into v_after from word_soup.bests
      where period = 'all' and since = date '2000-01-01' and score > v_score;
  end if;
  update word_soup.runs set status = 'verified', finished_at = now(), score = v_score,
    summary = p_summary, replay_hash = p_hash, flag = p_flag,
    duration_seconds = extract(epoch from (now() - issued_at))::integer where id = p_run;
  insert into word_soup.bests(period, since, player_id, score) values
    ('all', date '2000-01-01', p_player, v_score),
    ('weekly', date_trunc('week', v_run.day::timestamp)::date, p_player, v_score)
    on conflict (period, since, player_id) do update set score = greatest(word_soup.bests.score, excluded.score);
  select count(*) into v_players from word_soup.runs where day = v_run.day and status = 'verified';
  select 1 + count(*) into v_rank from word_soup.runs
    where day = v_run.day and status = 'verified' and score > v_score;
  v_award := word_soup.award(p_player, v_run.day, v_score);
  v_result := jsonb_build_object(
    'id', p_run, 'score', v_score, 'rank', v_rank, 'players', v_players,
    'newBest', v_score > coalesce(v_previous, 0), 'best', greatest(v_score, coalesce(v_previous, 0)),
    'climbed', coalesce(v_before - v_after, 0)
  ) || v_award;
  update word_soup.runs set result = v_result, points = (v_award->>'points')::integer where id = p_run;
  return v_result;
end
$$;

-- Issue an extra bowl if today's allowance for this kind remains.
create function public.ws_bonus_start(p_player uuid, p_registered boolean, p_day date, p_kind text,
  p_seed bigint, p_rules integer, p_source text, p_cap integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run word_soup.bonus_runs;
  v_used integer;
begin
  if p_kind not in ('practice','versus') then return null; end if;
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  perform 1 from word_soup.players where id = p_player for update;
  select count(*) into v_used from word_soup.bonus_runs where player_id = p_player and day = p_day and kind = p_kind;
  if v_used >= p_cap then return jsonb_build_object('status', 'cap', 'remaining', 0); end if;
  insert into word_soup.bonus_runs(player_id, kind, day, seed, rules)
    values (p_player, p_kind, p_day, p_seed, p_rules)
    on conflict (player_id, seed) do nothing returning * into v_run;
  if v_run.id is null then return jsonb_build_object('status', 'used', 'remaining', p_cap - v_used); end if;
  return jsonb_build_object('status', 'ok', 'id', v_run.id, 'seed', v_run.seed, 'remaining', p_cap - v_used - 1);
end
$$;

create function public.ws_bonus_claim(p_player uuid, p_run uuid, p_rules integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_run word_soup.bonus_runs;
begin
  select * into v_run from word_soup.bonus_runs where id = p_run and player_id = p_player for update;
  if not found then return jsonb_build_object('status', 'missing'); end if;
  if v_run.status = 'verified' then return jsonb_build_object('status', 'finished', 'result', v_run.result); end if;
  if v_run.status <> 'issued' then return jsonb_build_object('status', 'closed'); end if;
  if v_run.rules <> p_rules then return jsonb_build_object('status', 'version'); end if;
  if now() < v_run.issued_at + interval '90 seconds' then return jsonb_build_object('status', 'early'); end if;
  if now() > v_run.issued_at + interval '20 minutes' then return jsonb_build_object('status', 'expired'); end if;
  if v_run.claimed_at > now() - interval '15 seconds' then return jsonb_build_object('status', 'busy'); end if;
  update word_soup.bonus_runs set claim_id = gen_random_uuid(), claimed_at = now() where id = p_run returning * into v_run;
  return jsonb_build_object('status', 'claimed', 'claim', v_run.claim_id, 'seed', v_run.seed, 'day', v_run.day);
end
$$;

create function public.ws_bonus_reject(p_run uuid, p_claim uuid, p_flag text, p_hash text) returns boolean
language sql security definer set search_path = '' as $$
  update word_soup.bonus_runs set status = 'rejected', finished_at = now(), flag = p_flag, replay_hash = p_hash
    where id = p_run and claim_id = p_claim and status = 'issued' returning true;
$$;

create function public.ws_bonus_finish(p_player uuid, p_run uuid, p_claim uuid, p_summary jsonb, p_hash text, p_flag text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run word_soup.bonus_runs;
  v_score integer := (p_summary->>'score')::integer;
  v_award jsonb;
  v_result jsonb;
begin
  perform 1 from word_soup.players where id = p_player for update;
  select * into v_run from word_soup.bonus_runs where id = p_run and player_id = p_player for update;
  if not found then return null; end if;
  if v_run.status = 'verified' then return v_run.result; end if;
  if v_run.status <> 'issued' or v_run.claim_id is distinct from p_claim then return null; end if;
  v_award := word_soup.award(p_player, v_run.day, v_score);
  v_result := jsonb_build_object('id', p_run, 'kind', v_run.kind, 'score', v_score) || v_award;
  update word_soup.bonus_runs set status = 'verified', finished_at = now(), score = v_score, summary = p_summary,
    replay_hash = p_hash, flag = p_flag, points = (v_award->>'points')::integer, result = v_result
    where id = p_run;
  return v_result;
end
$$;

-- Boards gain 'points' (lifetime) and every row carries lifetime points for chef ranks.
create or replace function public.ws_leaderboard(p_period text, p_day date, p_offset integer, p_limit integer) returns jsonb
language sql stable security definer set search_path = '' as $$
  with candidates as (
    (select player_id, score::numeric as value from word_soup.runs
      where p_period = 'daily' and day = p_day and status = 'verified'
      order by score desc, player_id limit p_offset + p_limit + 1)
    union all
    (select player_id, score::numeric as value from word_soup.bests
      where p_period in ('weekly','all') and period = p_period
        and since = case when p_period = 'all' then date '2000-01-01' else date_trunc('week', p_day::timestamp)::date end
      order by score desc, player_id limit p_offset + p_limit + 1)
    union all
    (select player_id, rating as value from word_soup.skill where p_period = 'skill'
      order by rating desc, player_id limit p_offset + p_limit + 1)
    union all
    (select player_id, points::numeric as value from word_soup.lifetime where p_period = 'points' and points > 0
      order by points desc, player_id limit p_offset + p_limit + 1)
  ), ranked as (
    select player_id, value, rank() over (order by value desc) as place
    from candidates order by value desc, player_id offset p_offset limit p_limit
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
      'rank', r.place, 'username', p.username, 'value', r.value,
      'division', case when p_period = 'skill' then word_soup.division(r.value) end,
      'points', coalesce(l.points, 0)
    ) order by r.value desc, r.player_id) from ranked r join word_soup.players p on p.id = r.player_id
      left join word_soup.lifetime l on l.player_id = r.player_id), '[]'::jsonb),
    'more', (select count(*) > p_offset + p_limit from candidates)
  );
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
    'username', p.username, 'registered', p.registered, 'rating', s.rating, 'division', word_soup.division(s.rating),
    'best', coalesce(b.score, 0), 'admin', exists(select 1 from word_soup.admins a where a.player_id = p.id),
    'games', (select count(*) from word_soup.runs r where r.player_id = p.id and r.status = 'verified'),
    'words', (select coalesce(sum((r.summary->>'wordCount')::integer), 0) from word_soup.runs r where r.player_id = p.id and r.status = 'verified'),
    'points', coalesce(l.points, 0), 'pointGames', coalesce(l.games, 0),
    'streak', v_streak, 'multiplier', word_soup.streak_bonus(v_streak),
    'bonusToday', jsonb_build_object(
      'practice', (select count(*) from word_soup.bonus_runs x where x.player_id = p.id and x.day = p_day and x.kind = 'practice'),
      'versus', (select count(*) from word_soup.bonus_runs x where x.player_id = p.id and x.day = p_day and x.kind = 'versus')),
    'history', (select coalesce(jsonb_agg(h order by h.day desc), '[]'::jsonb)
      from (select day, score, summary, points from word_soup.runs r where r.player_id = p.id and r.status = 'verified'
        order by day desc limit 21 offset p_offset) h)
  ) into v_profile from word_soup.players p
    left join word_soup.skill s on s.player_id = p.id
    left join word_soup.bests b on b.player_id = p.id and b.period = 'all' and b.since = date '2000-01-01'
    left join word_soup.lifetime l on l.player_id = p.id
    where p.id = p_player;
  return v_profile;
end
$$;

-- A player's neighbourhood on the daily or lifetime board: the top three, the two places
-- above and below them, and their exact placing.
create function public.ws_around(p_player uuid, p_day date, p_period text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with board as (
    select player_id, score::numeric as value from word_soup.runs
      where p_period = 'daily' and day = p_day and status = 'verified'
    union all
    select player_id, points::numeric as value from word_soup.lifetime where p_period = 'points' and points > 0
  ), ranked as (
    select player_id, value, rank() over (order by value desc) as place,
      row_number() over (order by value desc, player_id) as pos
    from board
  ), me as (select * from ranked where player_id = p_player)
  select case when exists(select 1 from me) then jsonb_build_object(
    'place', (select place from me), 'players', (select count(*) from ranked), 'value', (select value from me),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
        'rank', r.place, 'pos', r.pos, 'username', p.username, 'value', r.value,
        'points', coalesce(l.points, 0), 'me', r.player_id = p_player
      ) order by r.pos), '[]'::jsonb)
      from ranked r join word_soup.players p on p.id = r.player_id
        left join word_soup.lifetime l on l.player_id = r.player_id, me
      where r.pos <= 3 or r.pos between me.pos - 2 and me.pos + 2)
  ) end
$$;

-- Removing a ranked result also takes back the lifetime points it earned.
create or replace function public.ws_moderate(p_actor uuid, p_target uuid, p_action text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_player uuid;
  v_day date;
  v_points integer;
begin
  if not exists(select 1 from word_soup.admins where player_id = p_actor) then return false; end if;
  select player_id, day, points into v_player, v_day, v_points from word_soup.runs where id = p_target;
  if not found then return false; end if;
  perform 1 from word_soup.players where id = v_player for update;
  if p_action = 'clear_flag' then
    update word_soup.runs set flag = null where id = p_target;
  elsif p_action = 'reset_name' then
    update word_soup.players set username = word_soup.guest_name(v_player), renamed_at = now() where id = v_player;
  elsif p_action = 'remove_result' then
    update word_soup.runs set status = 'removed', flag = coalesce(flag, 'moderated')
      where id = p_target and status = 'verified';
    if not found then return false; end if;
    update word_soup.lifetime set points = greatest(0, points - coalesce(v_points, 0)) where player_id = v_player;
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

create or replace function word_soup.maintenance() returns void
language plpgsql set search_path = '' as $$
declare today date := (now() at time zone 'America/New_York')::date;
begin
  perform word_soup.refresh_skill(today);
  delete from word_soup.rate_limits where window_start < now() - interval '2 days';
  delete from word_soup.activity where day < today - 90;
  delete from word_soup.errors where day < today - 90;
  delete from word_soup.bests where period = 'weekly' and since < today - 92;
  -- Extra bowls only matter for their points; keep a month for moderation.
  delete from word_soup.bonus_runs where day < today - 30;
end
$$;

revoke all on all functions in schema word_soup from public, anon, authenticated;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and left(p.proname, 3) = 'ws_' loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
