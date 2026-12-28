import "server-only";
import { db } from "./supabase/server";
import { fail, rpc } from "./db";
import { getSettings } from "./league";
import { LOCKED, pickLocks, protection, type Swap, type TermsPick } from "./pick-terms";

// Rookie draft picks. Every team has one pick in each of the next DRAFTS drafts, starting with the draft held before
// the season in the league settings; a pick can be traded, so it has an original team and a holder.
export const DRAFTS = 5;

// A pick can carry conditions (lib/pick-terms.ts): a protection, and a swap right that keeps it from being traded.
export type Pick = TermsPick & { locked?: string }; // locked: why it can't be traded (picksOf sets it)

// "2027 pick", or "2027 pick (Spo's Spunkers)" when it began as another team's, with its protection. Pure.
export const pickName = (p: Pick) => `${p.year} pick${p.original.id !== p.team_id ? ` (${[p.original.name, protection(p)].filter(Boolean).join(", ")})` : ""}`;

const SELECT = "id, year, team_id, protect_top, protect_swap, original:teams!draft_picks_original_team_fkey(id, name)";
type Raw = { id: string; year: number; team_id: string; protect_top: number | null; protect_swap: number | null; original: { id: string; name: string } | null };
const clean = (rows: Raw[] | null): Pick[] =>
  (rows ?? []).map((r) => ({ id: r.id, year: r.year, team_id: r.team_id, original: r.original ?? { id: "", name: "?" }, protect: r.protect_top, swapYear: r.protect_swap }))
    .sort((a, b) => a.year - b.year || a.original.name.localeCompare(b.original.name));

// The swap rights that are live (a protection kept a pick home), earliest draft first.
export async function pickSwaps(): Promise<Swap[]> {
  const { data, error } = await db().from("pick_swaps").select("year, team_id, with_team").order("year");
  if (error) fail(error);
  return data ?? [];
}

// The tradeable picks these teams hold (every team's when left out), earliest draft first. Picks are created the
// first time they're asked for, and topped up when a team joins or the season moves on.
export async function picksOf(teamIds?: string[]): Promise<Pick[]> {
  const { season } = await getSettings();
  // `again` asks in a slightly different way (sorted). While a page is being drawn, an identical request gets the
  // first one's answer back, so the read after creating picks would still come back short.
  const read = async (again = false) => {
    const q = db().from("draft_picks").select(SELECT).gte("year", season).lt("year", season + DRAFTS);
    const { data, error } = await (again ? q.order("year") : q);
    if (error) fail(error);
    return clean(data as Raw[] | null);
  };
  const [first, { count: teams }, swaps] = await Promise.all([read(), db().from("teams").select("id", { count: "exact", head: true }), pickSwaps()]);
  let all = first;
  if (all.length < (teams ?? 0) * DRAFTS) {
    await rpc("draft_picks_fill", { p_first: season, p_years: DRAFTS });
    all = await read(true);
  }
  // a pick already used in the rookie draft (lib/draft.ts) is no longer something to trade
  const { data: used } = await db().from("draft_picks").select("id").not("player_id", "is", null);
  const spent = new Set((used ?? []).map((p) => p.id));
  const locks = pickLocks(all, swaps); // before the spent ones go: a swap right is worked out from every pick
  all = all.filter((p) => !spent.has(p.id)).map((p) => (locks.has(p.id) ? { ...p, locked: LOCKED } : p));
  return teamIds ? all.filter((p) => teamIds.includes(p.team_id)) : all;
}

// Picks by id, whoever holds them now (an accepted offer's picks have moved).
export async function picksById(ids: string[]): Promise<Pick[]> {
  if (!ids.length) return [];
  const { data, error } = await db().from("draft_picks").select(SELECT).in("id", ids);
  if (error) fail(error);
  return clean(data as Raw[] | null);
}
