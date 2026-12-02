-- Ranked runs verified before lifetime points existed earn their score once (no streak bonus).
-- Only runs without recorded points are touched, so this can never count a run twice.
with credited as (
  update word_soup.runs set points = score
    where status = 'verified' and points is null and score is not null
    returning player_id, score
), totals as (
  select player_id, sum(score)::bigint as points, count(*)::integer as games from credited group by player_id
)
insert into word_soup.lifetime(player_id, points, games)
  select player_id, points, games from totals
  on conflict (player_id) do update
    set points = word_soup.lifetime.points + excluded.points, games = word_soup.lifetime.games + excluded.games;
