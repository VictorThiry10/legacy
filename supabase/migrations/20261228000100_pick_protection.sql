-- Conditions on a traded rookie pick.
-- Protection: a pick traded "top-N protected" goes back to its original team if the lottery lands it in the top N.
-- Swap fallback: the trade can say that, when the protection keeps the pick home, the team that held it may instead
-- swap its own pick of a later draft with the original team's.
alter table draft_picks add column if not exists protect_top int check (protect_top > 0);  -- N of "top-N protected"
alter table draft_picks add column if not exists protect_swap int;                         -- that later draft's year

-- Swap rights that are live: team_id may take with_team's own pick of that draft and give its own in return.
-- Settled when that draft's lottery is drawn: the picks change hands only if with_team's landed earlier.
create table if not exists pick_swaps (
  year int not null,
  team_id uuid not null references teams(id) on delete cascade,
  with_team uuid not null references teams(id) on delete cascade,
  primary key (year, team_id, with_team),
  check (team_id <> with_team)
);
alter table pick_swaps enable row level security;

-- Save the lottery's result, then settle the year's conditions in the same step (so the draft order every GM
-- watches is the final one). p_order: the picks' original teams, #1 first. Only the first call for a year counts
-- (two GMs pressing Play together get the same draw); returns whether this call was the one.
create or replace function rookie_lottery_save(p_year int, p_order uuid[], p_odds jsonb) returns boolean
language plpgsql set search_path = public, pg_temp as $$
declare r draft_picks; s pick_swaps; a draft_picks; b draft_picks; g uuid;
begin
  insert into rookie_lotteries (year, odds) values (p_year, p_odds) on conflict (year) do nothing;
  if not found then return false; end if;
  update draft_picks d set slot = o.n from unnest(p_order) with ordinality as o(team, n)
    where d.year = p_year and d.original_team = o.team;
  if (select count(*) from draft_picks where year = p_year and slot is not null) <> coalesce(array_length(p_order, 1), 0) then
    raise exception 'Every team in the lottery needs a pick in the % draft.', p_year;
  end if;

  -- protected picks that landed inside their protection go home; the swap fallback becomes a live right
  for r in select * from draft_picks where year = p_year and protect_top is not null and team_id <> original_team and slot <= protect_top loop
    if r.protect_swap is not null then
      insert into pick_swaps (year, team_id, with_team) values (r.protect_swap, r.team_id, r.original_team) on conflict do nothing;
    end if;
    update draft_picks set team_id = original_team where id = r.id;
    insert into transactions (season, kind, team_id, other_team_id, pick_id, group_id, note)
      values (p_year, 'pick', r.original_team, r.team_id, r.id, gen_random_uuid(), 'Top-' || r.protect_top || ' protected: landed #' || r.slot);
  end loop;
  update draft_picks set protect_top = null, protect_swap = null where year = p_year and protect_top is not null;

  -- this year's swap rights: used when the other team's pick landed earlier, gone either way
  for s in select * from pick_swaps where year = p_year loop
    select * into a from draft_picks where year = p_year and original_team = s.team_id;
    select * into b from draft_picks where year = p_year and original_team = s.with_team;
    if a.team_id = s.team_id and b.team_id = s.with_team and b.slot < a.slot then
      g := gen_random_uuid();
      update draft_picks set team_id = s.team_id where id = b.id;
      update draft_picks set team_id = s.with_team where id = a.id;
      insert into transactions (season, kind, team_id, other_team_id, pick_id, group_id, note) values
        (p_year, 'pick', s.team_id, s.with_team, b.id, g, 'Pick swap: #' || b.slot || ' for #' || a.slot),
        (p_year, 'pick', s.with_team, s.team_id, a.id, g, 'Pick swap: #' || b.slot || ' for #' || a.slot);
    end if;
  end loop;
  delete from pick_swaps where year = p_year;
  return true;
end $$;
revoke execute on function rookie_lottery_save(int, uuid[], jsonb) from public, anon, authenticated;

-- Accept an offer: as before, and a pick tied to a swap right can't change hands (lib/pick-terms.ts has the same
-- rule for the screens): the right names the two teams' own picks.
create or replace function trade_offer_accept(p_offer uuid, p_season int) returns void
language plpgsql set search_path = public, pg_temp as $$
declare o trade_offers; g uuid; n int; r draft_picks;
begin
  select * into o from trade_offers where id = p_offer for update;
  if o.id is null or o.status <> 'pending' then raise exception 'This offer is no longer open.'; end if;
  select count(*) into n from draft_picks
    where (id = any(o.give_picks) and team_id = o.from_team) or (id = any(o.get_picks) and team_id = o.to_team);
  if n <> coalesce(array_length(o.give_picks, 1), 0) + coalesce(array_length(o.get_picks, 1), 0) then
    raise exception 'Some of those draft picks have changed hands.';
  end if;
  if exists (
    select 1 from draft_picks d where (d.id = any(o.give_picks) or d.id = any(o.get_picks)) and (
      (d.protect_swap is not null and d.team_id <> d.original_team)
      or exists (select 1 from draft_picks c where c.protect_swap = d.year and c.team_id <> c.original_team and d.original_team in (c.team_id, c.original_team))
      or exists (select 1 from pick_swaps w where w.year = d.year and d.original_team in (w.team_id, w.with_team)))
  ) then
    raise exception 'A pick tied to a swap right can''t be traded.';
  end if;
  g := roster_trade(o.from_team, o.to_team, o.give, o.get, p_season, 'Trade offer accepted');
  for r in update draft_picks set team_id = case when team_id = o.from_team then o.to_team else o.from_team end
      where id = any(o.give_picks) or id = any(o.get_picks) returning * loop
    insert into transactions (season, kind, team_id, other_team_id, pick_id, group_id, note)
      values (p_season, 'pick', r.team_id, case when r.team_id = o.from_team then o.to_team else o.from_team end, r.id, g, 'Trade offer accepted');
  end loop;
  update trade_offers set status = 'accepted', decided_at = now() where id = p_offer;
end $$;
revoke execute on function trade_offer_accept(uuid, int) from public, anon, authenticated;
