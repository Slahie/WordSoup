-- Golden Letters replace the Bigger Pot: each level puts one golden letter in the bowl, and a word that uses
-- one scores double (src/game/upgrades.ts). Any Bigger Pot levels carry over.

alter table word_soup.kitchen rename column pot to golden;

create or replace function word_soup.kitchen_levels(p_player uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce((select jsonb_build_object('golden', golden, 'simmer', simmer, 'stove', stove, 'basket', basket)
    from word_soup.kitchen where player_id = p_player),
    '{"golden": 0, "simmer": 0, "stove": 0, "basket": 0}'::jsonb)
$$;

-- As before, with golden in place of pot. create or replace keeps the existing grants.
create or replace function public.ws_buy(p_player uuid, p_upgrade text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_kitchen word_soup.kitchen;
  v_level integer;
  v_price integer;
begin
  if p_upgrade not in ('golden', 'simmer', 'stove', 'basket') then return jsonb_build_object('status', 'unknown'); end if;
  select * into v_kitchen from word_soup.kitchen where player_id = p_player for update;
  if not found then return jsonb_build_object('status', 'poor') || word_soup.kitchen_state(p_player); end if;
  v_level := case p_upgrade when 'golden' then v_kitchen.golden when 'simmer' then v_kitchen.simmer
    when 'stove' then v_kitchen.stove else v_kitchen.basket end;
  if v_level >= 5 then return jsonb_build_object('status', 'max') || word_soup.kitchen_state(p_player); end if;
  v_price := word_soup.upgrade_price(v_level);
  if v_kitchen.croutons < v_price then return jsonb_build_object('status', 'poor') || word_soup.kitchen_state(p_player); end if;
  update word_soup.kitchen set croutons = croutons - v_price,
    golden = golden + (p_upgrade = 'golden')::integer, simmer = simmer + (p_upgrade = 'simmer')::integer,
    stove = stove + (p_upgrade = 'stove')::integer, basket = basket + (p_upgrade = 'basket')::integer
    where player_id = p_player;
  return jsonb_build_object('status', 'ok') || word_soup.kitchen_state(p_player);
end
$$;
