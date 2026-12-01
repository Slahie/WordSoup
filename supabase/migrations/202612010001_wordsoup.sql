create schema if not exists word_soup;
revoke all on schema word_soup from public, anon, authenticated;

create table word_soup.players (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique,
  registered boolean not null,
  joined_at timestamptz not null default now(),
  renamed_at timestamptz,
  constraint username_format check (username ~ '^[a-z0-9_]{3,20}$')
);
create table word_soup.runs (
  id uuid primary key default gen_random_uuid(),
  player_id uuid not null references word_soup.players on delete cascade,
  day date not null,
  seed bigint not null check (seed between 0 and 4294967295),
  rules integer not null,
  issued_at timestamptz not null default now(),
  claimed_at timestamptz,
  claim_id uuid,
  finished_at timestamptz,
  status text not null default 'issued' check (status in ('issued','verified','rejected','removed')),
  score integer check (score >= 0),
  summary jsonb,
  result jsonb,
  flag text,
  replay_hash text,
  duration_seconds integer,
  unique (player_id, day)
);
create index runs_daily on word_soup.runs (day, score desc, player_id) where status = 'verified';
create index runs_flagged on word_soup.runs (finished_at desc) where flag is not null;
create table word_soup.bests (
  period text not null check (period in ('weekly','all')),
  since date not null,
  player_id uuid not null references word_soup.players on delete cascade,
  score integer not null,
  primary key (period, since, player_id)
);
create index bests_board on word_soup.bests (period, since, score desc, player_id);
create table word_soup.skill (
  player_id uuid primary key references word_soup.players on delete cascade,
  rating numeric(5,2) not null,
  samples integer not null
);
create index skill_board on word_soup.skill (rating desc, player_id);
create table word_soup.admins (
  player_id uuid primary key references auth.users on delete cascade
);
create table word_soup.moderation (
  id bigint generated always as identity primary key,
  actor uuid not null references auth.users on delete cascade,
  target uuid not null,
  action text not null,
  created_at timestamptz not null default now()
);
create table word_soup.rate_limits (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null,
  primary key (bucket, window_start)
);
create index limits_by_time on word_soup.rate_limits (window_start);
create table word_soup.activity (
  day date not null,
  player_id uuid not null references word_soup.players on delete cascade,
  source text not null,
  primary key (day, player_id)
);
create table word_soup.errors (
  day date not null,
  code text not null,
  hits bigint not null,
  primary key (day, code)
);

do $$
declare table_name text;
begin
  for table_name in select tablename from pg_tables where schemaname = 'word_soup' loop
    execute format('alter table word_soup.%I enable row level security', table_name);
  end loop;
end
$$;

create function word_soup.guest_name(player uuid) returns text
language sql immutable set search_path = '' as $$
  select 'guest_' || left(replace(player::text, '-', ''), 14)
$$;

create function word_soup.touch_player(p_player uuid, p_registered boolean, p_day date, p_source text) returns void
language plpgsql set search_path = '' as $$
begin
  insert into word_soup.players(id, username, registered)
    values (p_player, word_soup.guest_name(p_player), p_registered)
    on conflict (id) do update set registered = word_soup.players.registered or excluded.registered
    where excluded.registered and not word_soup.players.registered;
  insert into word_soup.activity(day, player_id, source)
    values (p_day, p_player, p_source) on conflict do nothing;
end
$$;

create function public.ws_rate(p_bucket text, p_window integer, p_max integer) returns boolean
language sql security definer set search_path = '' as $$
  insert into word_soup.rate_limits(bucket, window_start, hits)
    values (p_bucket, to_timestamp(floor(extract(epoch from now()) / p_window) * p_window), 1)
    on conflict (bucket, window_start) do update set hits = least(word_soup.rate_limits.hits + 1, p_max + 1)
    returning hits <= p_max;
$$;

create function public.ws_start(p_player uuid, p_registered boolean, p_day date, p_seed bigint, p_rules integer, p_source text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_run word_soup.runs;
begin
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  insert into word_soup.runs(player_id, day, seed, rules)
    values (p_player, p_day, p_seed, p_rules)
    on conflict (player_id, day) do nothing returning * into v_run;
  if v_run.id is null then return null; end if;
  return jsonb_build_object('id', v_run.id, 'seed', v_run.seed, 'day', v_run.day, 'rules', v_run.rules);
end
$$;

create function public.ws_claim(p_player uuid, p_run uuid, p_rules integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_run word_soup.runs;
begin
  select * into v_run from word_soup.runs where id = p_run and player_id = p_player for update;
  if not found then return jsonb_build_object('status', 'missing'); end if;
  if v_run.status = 'verified' then return jsonb_build_object('status', 'finished', 'result', v_run.result); end if;
  if v_run.status <> 'issued' then return jsonb_build_object('status', 'closed'); end if;
  if v_run.rules <> p_rules then return jsonb_build_object('status', 'version'); end if;
  if now() < v_run.issued_at + interval '90 seconds' then return jsonb_build_object('status', 'early'); end if;
  if now() > v_run.issued_at + interval '20 minutes' then return jsonb_build_object('status', 'expired'); end if;
  if v_run.claimed_at > now() - interval '15 seconds' then return jsonb_build_object('status', 'busy'); end if;
  update word_soup.runs set claim_id = gen_random_uuid(), claimed_at = now() where id = p_run returning * into v_run;
  return jsonb_build_object('status', 'claimed', 'claim', v_run.claim_id, 'seed', v_run.seed, 'day', v_run.day);
end
$$;

create function public.ws_reject(p_run uuid, p_claim uuid, p_flag text, p_hash text) returns boolean
language sql security definer set search_path = '' as $$
  update word_soup.runs set status = 'rejected', finished_at = now(), flag = p_flag, replay_hash = p_hash
    where id = p_run and claim_id = p_claim and status = 'issued' returning true;
$$;

create function public.ws_finish(p_player uuid, p_run uuid, p_claim uuid, p_summary jsonb, p_hash text, p_flag text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run word_soup.runs;
  v_score integer := (p_summary->>'score')::integer;
  v_previous integer;
  v_before bigint;
  v_after bigint;
  v_rank bigint;
  v_players bigint;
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
  v_result := jsonb_build_object(
    'id', p_run, 'score', v_score, 'rank', v_rank, 'players', v_players,
    'newBest', v_score > coalesce(v_previous, 0), 'best', greatest(v_score, coalesce(v_previous, 0)),
    'climbed', coalesce(v_before - v_after, 0)
  );
  update word_soup.runs set result = v_result where id = p_run;
  return v_result;
end
$$;

create function word_soup.division(rating numeric) returns text
language sql immutable set search_path = '' as $$
  select case when rating >= 95 then 'Diamond' when rating >= 80 then 'Platinum'
    when rating >= 60 then 'Gold' when rating >= 40 then 'Silver'
    when rating is not null then 'Bronze' else null end
$$;

create function public.ws_leaderboard(p_period text, p_day date, p_offset integer, p_limit integer) returns jsonb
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
  ), ranked as (
    select player_id, value, rank() over (order by value desc) as place
    from candidates order by value desc, player_id offset p_offset limit p_limit
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object(
      'rank', r.place, 'username', p.username, 'value', r.value,
      'division', case when p_period = 'skill' then word_soup.division(r.value) end
    ) order by r.value desc, r.player_id) from ranked r join word_soup.players p on p.id = r.player_id), '[]'::jsonb),
    'more', (select count(*) > p_offset + p_limit from candidates)
  );
$$;

create function public.ws_profile(p_player uuid, p_registered boolean, p_day date, p_source text, p_offset integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_profile jsonb;
begin
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  select jsonb_build_object(
    'username', p.username, 'registered', p.registered, 'rating', s.rating, 'division', word_soup.division(s.rating),
    'best', coalesce(b.score, 0), 'admin', exists(select 1 from word_soup.admins a where a.player_id = p.id),
    'games', (select count(*) from word_soup.runs r where r.player_id = p.id and r.status = 'verified'),
    'words', (select coalesce(sum((r.summary->>'wordCount')::integer), 0) from word_soup.runs r where r.player_id = p.id and r.status = 'verified'),
    'history', (select coalesce(jsonb_agg(h order by h.day desc), '[]'::jsonb)
      from (select day, score, summary from word_soup.runs r where r.player_id = p.id and r.status = 'verified'
        order by day desc limit 21 offset p_offset) h)
  ) into v_profile from word_soup.players p
    left join word_soup.skill s on s.player_id = p.id
    left join word_soup.bests b on b.player_id = p.id and b.period = 'all' and b.since = date '2000-01-01'
    where p.id = p_player;
  return v_profile;
end
$$;

create function public.ws_rename(p_player uuid, p_name text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_name !~ '^[a-z0-9_]{3,20}$' or left(p_name, 5) = 'guest' then return false; end if;
  update word_soup.players set username = p_name, renamed_at = now()
    where id = p_player and (renamed_at is null or renamed_at < now() - interval '1 day');
  return found;
exception when unique_violation then
  return false;
end
$$;

create function public.ws_error(p_day date, p_code text) returns void
language sql security definer set search_path = '' as $$
  insert into word_soup.errors values (p_day, p_code, 1)
    on conflict (day, code) do update set hits = word_soup.errors.hits + 1;
$$;

create function word_soup.refresh_skill(p_today date) returns void
language plpgsql set search_path = '' as $$
begin
  delete from word_soup.skill;
  insert into word_soup.skill(player_id, rating, samples)
  with performance as (
    select day, player_id, percent_rank() over (partition by day order by score) as percentile,
      count(*) over (partition by day) as cohort
    from word_soup.runs where status = 'verified' and day < p_today and day >= p_today - 90
  ), eligible as (
    select player_id, percentile, row_number() over (partition by player_id order by day desc) as recent
    from performance where cohort >= 20
  )
  select player_id, round((avg(percentile) * 100)::numeric, 2), count(*)::integer
  from eligible where recent <= 10 group by player_id having count(*) >= 3;
end
$$;

create function word_soup.maintenance() returns void
language plpgsql set search_path = '' as $$
declare today date := (now() at time zone 'America/New_York')::date;
begin
  perform word_soup.refresh_skill(today);
  delete from word_soup.rate_limits where window_start < now() - interval '2 days';
  delete from word_soup.activity where day < today - 90;
  delete from word_soup.errors where day < today - 90;
  delete from word_soup.bests where period = 'weekly' and since < today - 92;
end
$$;

create function public.ws_admin(p_actor uuid, p_day date) returns jsonb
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
    'flags', (select coalesce(jsonb_agg(f), '[]'::jsonb) from (
      select r.id, r.day, p.username, r.score, r.flag, r.status
      from word_soup.runs r join word_soup.players p on p.id = r.player_id
      where r.flag is not null order by r.finished_at desc limit 50
    ) f)
  );
end
$$;

create function public.ws_moderate(p_actor uuid, p_target uuid, p_action text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_player uuid;
  v_day date;
begin
  if not exists(select 1 from word_soup.admins where player_id = p_actor) then return false; end if;
  select player_id, day into v_player, v_day from word_soup.runs where id = p_target;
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
