-- Upgrades without a top level (src/game/upgrades.ts holds the same numbers), and the Hot Pepper.
-- A game pays one crouton per 500 points, with no minimum.
-- The Salt Shaker (extra points for every word) replaces the Bread Basket, whose extra croutons rounded away on
-- a low score. Any Bread Basket levels carry over.

alter table word_soup.kitchen rename column basket to salt;
alter table word_soup.kitchen add column pepper integer not null default 0;

alter table word_soup.kitchen
  drop constraint kitchen_pot_check,
  drop constraint kitchen_simmer_check,
  drop constraint kitchen_stove_check,
  drop constraint kitchen_basket_check,
  alter column golden type integer,
  alter column simmer type integer,
  alter column stove type integer,
  alter column salt type integer,
  add constraint kitchen_levels_check check (least(golden, simmer, stove, salt, pepper) >= 0);

create or replace function word_soup.kitchen_levels(p_player uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select jsonb_build_object('golden', golden, 'simmer', simmer, 'stove', stove, 'salt', salt, 'pepper', pepper)
    from word_soup.kitchen where player_id = p_player),
    '{"golden": 0, "simmer": 0, "stove": 0, "salt": 0, "pepper": 0}'::jsonb)
$$;

drop function word_soup.upgrade_price(integer);
-- Croutons for the level after p_level: 2, 6, 12, 22, 36, 54 and on upward for good. Hot Pepper: 100, 300, 900, 2700.
create function word_soup.upgrade_price(p_upgrade text, p_level integer) returns bigint
language sql immutable set search_path = '' as $$
  select case when p_upgrade = 'pepper' then (100 * 3::numeric ^ p_level)::bigint
    else (p_level + 1)::bigint * (p_level + 2) + p_level::bigint * p_level * p_level / 10 end
$$;

-- As before, without the Bread Basket or the two-crouton minimum. Callers hold the player's row lock.
create or replace function word_soup.award(p_player uuid, p_day date, p_score integer) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_streak integer := word_soup.streak(p_player, p_day);
  v_bonus numeric := word_soup.streak_bonus(v_streak);
  v_points integer := floor(greatest(p_score, 0) * v_bonus)::integer;
  v_total bigint;
  v_croutons integer := p_score / 500;
  v_balance bigint;
begin
  insert into word_soup.lifetime(player_id, points, games) values (p_player, v_points, 1)
    on conflict (player_id) do update
      set points = word_soup.lifetime.points + excluded.points, games = word_soup.lifetime.games + 1
    returning points into v_total;
  insert into word_soup.kitchen(player_id, croutons, earned) values (p_player, v_croutons, v_croutons)
    on conflict (player_id) do update
      set croutons = word_soup.kitchen.croutons + excluded.croutons, earned = word_soup.kitchen.earned + excluded.earned
    returning croutons into v_balance;
  return jsonb_build_object('points', v_points, 'multiplier', v_bonus, 'streak', v_streak, 'lifetime', v_total,
    'croutons', v_croutons, 'balance', v_balance);
end
$$;

-- As before, without a top level. Statuses: ok, poor (not enough croutons), unknown.
create or replace function public.ws_buy(p_player uuid, p_upgrade text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_kitchen word_soup.kitchen;
  v_price bigint;
begin
  if p_upgrade not in ('golden', 'simmer', 'stove', 'salt', 'pepper') then return jsonb_build_object('status', 'unknown'); end if;
  select * into v_kitchen from word_soup.kitchen where player_id = p_player for update;
  if not found then return jsonb_build_object('status', 'poor') || word_soup.kitchen_state(p_player); end if;
  v_price := word_soup.upgrade_price(p_upgrade, case p_upgrade when 'golden' then v_kitchen.golden when 'simmer' then v_kitchen.simmer
    when 'stove' then v_kitchen.stove when 'salt' then v_kitchen.salt else v_kitchen.pepper end);
  if v_kitchen.croutons < v_price then return jsonb_build_object('status', 'poor') || word_soup.kitchen_state(p_player); end if;
  update word_soup.kitchen set croutons = croutons - v_price,
    golden = golden + (p_upgrade = 'golden')::integer, simmer = simmer + (p_upgrade = 'simmer')::integer,
    stove = stove + (p_upgrade = 'stove')::integer, salt = salt + (p_upgrade = 'salt')::integer,
    pepper = pepper + (p_upgrade = 'pepper')::integer
    where player_id = p_player;
  return jsonb_build_object('status', 'ok') || word_soup.kitchen_state(p_player);
end
$$;

revoke all on function word_soup.upgrade_price(text, integer) from public, anon, authenticated;
