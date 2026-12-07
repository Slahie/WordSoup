-- Administration numbers count real players only. "Active" used to mean "an account's profile loaded",
-- so visits without a bowl and the owner's own testing counted. It now means a verified bowl, and
-- administrators plus the accounts listed here are left out of every player metric.
create table word_soup.internal_players (
  player_id uuid primary key references word_soup.players on delete cascade
);
alter table word_soup.internal_players enable row level security;

create view word_soup.counted_players as
  select p.* from word_soup.players p
  where not exists (select 1 from word_soup.admins a where a.player_id = p.id)
    and not exists (select 1 from word_soup.internal_players i where i.player_id = p.id);

-- Days on which a counted player finished a verified bowl of any kind. Extra bowls are kept for 30 days.
create view word_soup.counted_plays as
  select b.day, b.player_id from (
    select day, player_id from word_soup.runs where status = 'verified'
    union
    select day, player_id from word_soup.bonus_runs where status = 'verified'
  ) b join word_soup.counted_players p on p.id = b.player_id;

revoke all on word_soup.internal_players, word_soup.counted_players, word_soup.counted_plays from public, anon, authenticated;

-- As before, plus: a browser the administrator has used reports the source 'internal', which marks its account.
create or replace function word_soup.touch_player(p_player uuid, p_registered boolean, p_day date, p_source text) returns void
language plpgsql set search_path = '' as $$
begin
  insert into word_soup.players(id, username, registered)
    values (p_player, word_soup.guest_name(p_player), p_registered)
    on conflict (id) do update set registered = word_soup.players.registered or excluded.registered
    where excluded.registered and not word_soup.players.registered;
  insert into word_soup.activity(day, player_id, source)
    values (p_day, p_player, p_source) on conflict do nothing;
  if p_source = 'internal' then
    insert into word_soup.internal_players(player_id) values (p_player) on conflict do nothing;
  end if;
end
$$;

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
    'started', (select count(*) from word_soup.runs r join word_soup.counted_players p on p.id = r.player_id where r.day = p_day),
    'completed', (select count(*) from word_soup.runs r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.status = 'verified'),
    'averageDuration', (select round(avg(r.duration_seconds)) from word_soup.runs r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.status = 'verified'),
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
      select (r.score / 500) * 500 as floor, count(*) total from word_soup.runs r join word_soup.counted_players p on p.id = r.player_id
      where r.day = p_day and r.status = 'verified' group by 1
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
