-- The leaderboard is one screen with two detailed tables, ranked and speedrun. Every row now carries the player's other
-- numbers, and every board the record to beat and how much the mode has been played. Nothing is taken away, so the
-- previous release keeps working while this one is being deployed.

-- Verified speedruns per player. Old runs are cleared away, so they can't be counted later. lifetime.games includes them.
alter table word_soup.lifetime add column runs integer not null default 0;
update word_soup.lifetime l set runs = (select count(*) from word_soup.bonus_runs b
  where b.player_id = l.player_id and b.kind = 'speedrun' and b.status = 'verified');

create function word_soup.count_run() returns trigger
language plpgsql set search_path = '' as $$
begin
  update word_soup.lifetime set runs = greatest(0, runs + case when new.status = 'verified' then 1 else -1 end)
    where player_id = new.player_id;
  return null;
end
$$;
create trigger count_run after update of status on word_soup.bonus_runs for each row
  when (new.kind = 'speedrun' and (new.status = 'verified') <> (old.status = 'verified'))
  execute function word_soup.count_run();

-- Speedrun: the player's fastest run (time, day, words) and their fastest today. Ranked: their totals.
create function word_soup.board_detail(p_player uuid, p_period text, p_day date) returns jsonb
language sql stable set search_path = '' as $$
  select case when p_period in ('speed','speed-all') then (
    select jsonb_build_object('best', b.time_ms, 'day', b.day, 'words', (b.summary->>'wordCount')::integer, 'games', l.runs,
      'today', (select min(t.time_ms) from word_soup.bonus_runs t
        where t.player_id = p_player and t.kind = 'speedrun' and t.status = 'verified' and t.day = p_day))
    from word_soup.bonus_runs b join word_soup.lifetime l on l.player_id = b.player_id
    where b.player_id = p_player and b.kind = 'speedrun' and b.status = 'verified' order by b.time_ms, b.finished_at limit 1
  ) else (
    select jsonb_build_object('total', l.points, 'best', l.best, 'games', l.games - l.runs,
      'today', (select d.points from word_soup.daily_points d where d.day = p_day and d.player_id = p_player and d.points > 0))
    from word_soup.lifetime l where l.player_id = p_player
  ) end
$$;

-- The fastest run (whoever got there first keeps a tied record) or the highest single game.
create function word_soup.board_record(p_period text) returns jsonb
language sql stable set search_path = '' as $$
  select case when p_period in ('speed','speed-all') then (
    select jsonb_build_object('username', p.username, 'value', b.time_ms, 'day', b.day)
    from word_soup.bonus_runs b join word_soup.players p on p.id = b.player_id
    where b.kind = 'speedrun' and b.status = 'verified' order by b.time_ms, b.finished_at limit 1
  ) else (
    select jsonb_build_object('username', p.username, 'value', l.best)
    from word_soup.lifetime l join word_soup.players p on p.id = l.player_id
    where l.best > 0 order by l.best desc, l.player_id limit 1
  ) end
$$;

create or replace function public.ws_leaderboard(p_period text, p_day date, p_offset integer, p_limit integer) returns jsonb
language sql stable security definer set search_path = '' as $$
  with ranked as (
    select player_id, value, sort, rank() over (order by sort) as place, row_number() over (order by sort, player_id) as pos
    from word_soup.board(p_period, p_day) order by sort, player_id offset p_offset limit p_limit + 1
  ), played as (
    select case when p_period in ('speed','speed-all') then runs else games - runs end as games from word_soup.lifetime
  )
  select jsonb_build_object(
    'rows', coalesce((select jsonb_agg(jsonb_build_object('rank', r.place, 'username', p.username, 'value', r.value)
        || coalesce(word_soup.board_detail(r.player_id, p_period, p_day), '{}'::jsonb) order by r.pos)
      from ranked r join word_soup.players p on p.id = r.player_id where r.pos <= p_offset + p_limit), '[]'::jsonb),
    'more', (select count(*) > p_limit from ranked),
    'record', word_soup.board_record(p_period),
    'players', (select count(*) from played where games > 0),
    'games', (select coalesce(sum(games), 0) from played)
  );
$$;

revoke all on function word_soup.count_run(), word_soup.board_detail(uuid, text, date), word_soup.board_record(text)
  from public, anon, authenticated;
