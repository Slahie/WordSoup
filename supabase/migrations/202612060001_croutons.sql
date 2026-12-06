-- Croutons and kitchen upgrades.
-- Every verified bowl (Daily, extra and 1v1) earns croutons: at least 2, one per 500 points above that,
-- plus 20% for each Bread Basket level. Croutons buy upgrade levels (prices in word_soup.upgrade_price,
-- mirrored in src/game/upgrades.ts). An extra bowl stores the player's levels when it is issued and is
-- replayed with exactly those; the Daily Bowl and 1v1 bowls never use upgrades.

create table word_soup.kitchen (
  player_id uuid primary key references word_soup.players on delete cascade,
  croutons bigint not null default 0 check (croutons >= 0),
  earned bigint not null default 0 check (earned >= 0),
  pot smallint not null default 0 check (pot between 0 and 5),
  simmer smallint not null default 0 check (simmer between 0 and 5),
  stove smallint not null default 0 check (stove between 0 and 5),
  basket smallint not null default 0 check (basket between 0 and 5)
);
alter table word_soup.kitchen enable row level security;
alter table word_soup.bonus_runs add column upgrades jsonb not null default '{}'::jsonb;

create function word_soup.upgrade_price(p_level integer) returns integer
language sql immutable set search_path = '' as $$
  select (array[2, 5, 10, 20, 40])[p_level + 1]
$$;

create function word_soup.kitchen_levels(p_player uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select jsonb_build_object('pot', pot, 'simmer', simmer, 'stove', stove, 'basket', basket)
    from word_soup.kitchen where player_id = p_player),
    '{"pot": 0, "simmer": 0, "stove": 0, "basket": 0}'::jsonb)
$$;

create function word_soup.kitchen_state(p_player uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'croutons', coalesce((select croutons from word_soup.kitchen where player_id = p_player), 0),
    'earned', coalesce((select earned from word_soup.kitchen where player_id = p_player), 0),
    'levels', word_soup.kitchen_levels(p_player))
$$;

-- Lifetime points as before, plus croutons. Callers hold the player's row lock.
create or replace function word_soup.award(p_player uuid, p_day date, p_score integer) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_streak integer := word_soup.streak(p_player, p_day);
  v_bonus numeric := word_soup.streak_bonus(v_streak);
  v_points integer := floor(greatest(p_score, 0) * v_bonus)::integer;
  v_total bigint;
  v_basket integer := coalesce((select basket from word_soup.kitchen where player_id = p_player), 0);
  v_croutons integer := floor(greatest(2, floor(greatest(p_score, 0) / 500.0)) * (1 + 0.2 * v_basket))::integer;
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

-- Extra bowls carry the levels they were issued with, even past the daily points allowance.
create or replace function public.ws_bonus_start(p_player uuid, p_registered boolean, p_day date, p_kind text,
  p_seed bigint, p_rules integer, p_source text, p_cap integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_run word_soup.bonus_runs;
  v_used integer;
  v_upgrades jsonb;
begin
  if p_kind not in ('practice','versus') then return null; end if;
  perform word_soup.touch_player(p_player, p_registered, p_day, p_source);
  perform 1 from word_soup.players where id = p_player for update;
  v_upgrades := case when p_kind = 'practice' then word_soup.kitchen_levels(p_player) else '{}'::jsonb end;
  select count(*) into v_used from word_soup.bonus_runs where player_id = p_player and day = p_day and kind = p_kind;
  if v_used >= p_cap then return jsonb_build_object('status', 'cap', 'remaining', 0, 'upgrades', v_upgrades); end if;
  insert into word_soup.bonus_runs(player_id, kind, day, seed, rules, upgrades)
    values (p_player, p_kind, p_day, p_seed, p_rules, v_upgrades)
    on conflict (player_id, seed) do nothing returning * into v_run;
  if v_run.id is null then
    return jsonb_build_object('status', 'used', 'remaining', p_cap - v_used, 'upgrades', v_upgrades);
  end if;
  return jsonb_build_object('status', 'ok', 'id', v_run.id, 'seed', v_run.seed, 'remaining', p_cap - v_used - 1,
    'upgrades', v_upgrades);
end
$$;

create or replace function public.ws_bonus_claim(p_player uuid, p_run uuid, p_rules integer) returns jsonb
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
  return jsonb_build_object('status', 'claimed', 'claim', v_run.claim_id, 'seed', v_run.seed, 'day', v_run.day,
    'upgrades', v_run.upgrades);
end
$$;

create function public.ws_kitchen(p_player uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select word_soup.kitchen_state(p_player)
$$;

-- Buy the next level of one upgrade. Statuses: ok, poor (not enough croutons), max, unknown.
create function public.ws_buy(p_player uuid, p_upgrade text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_kitchen word_soup.kitchen;
  v_level integer;
  v_price integer;
begin
  if p_upgrade not in ('pot', 'simmer', 'stove', 'basket') then return jsonb_build_object('status', 'unknown'); end if;
  select * into v_kitchen from word_soup.kitchen where player_id = p_player for update;
  if not found then return jsonb_build_object('status', 'poor') || word_soup.kitchen_state(p_player); end if;
  v_level := case p_upgrade when 'pot' then v_kitchen.pot when 'simmer' then v_kitchen.simmer
    when 'stove' then v_kitchen.stove else v_kitchen.basket end;
  if v_level >= 5 then return jsonb_build_object('status', 'max') || word_soup.kitchen_state(p_player); end if;
  v_price := word_soup.upgrade_price(v_level);
  if v_kitchen.croutons < v_price then return jsonb_build_object('status', 'poor') || word_soup.kitchen_state(p_player); end if;
  update word_soup.kitchen set croutons = croutons - v_price,
    pot = pot + (p_upgrade = 'pot')::integer, simmer = simmer + (p_upgrade = 'simmer')::integer,
    stove = stove + (p_upgrade = 'stove')::integer, basket = basket + (p_upgrade = 'basket')::integer
    where player_id = p_player;
  return jsonb_build_object('status', 'ok') || word_soup.kitchen_state(p_player);
end
$$;

-- create or replace keeps existing grants; the new functions get the same lockdown as the others.
revoke all on all functions in schema word_soup from public, anon, authenticated;
do $$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('ws_kitchen', 'ws_buy') loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$$;
