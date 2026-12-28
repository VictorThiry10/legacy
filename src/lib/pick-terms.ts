// Conditions on a traded rookie pick, in words and as a rule. Pure (the database settles them when the lottery is
// drawn: supabase/migrations/20261228000100_pick_protection.sql).
//
// Protection: a pick traded "top-N protected" goes back to its original team if the lottery lands it in the top N.
// Swap fallback: when that happens, the team that held it may swap its own pick of a later draft with the original
// team's, wherever the two land. A swap right is used only when it gets its owner the earlier pick.

export type TermsPick = {
  id: string; year: number; team_id: string; original: { id: string; name: string };
  protect: number | null; // N of "top-N protected"; only means something while another team holds the pick
  swapYear: number | null; // the swap fallback's draft
};
export type Swap = { year: number; team_id: string; with_team: string }; // a live right: team_id may take with_team's pick

const away = (p: TermsPick) => p.team_id !== p.original.id;

// "top-2 protected", or "" for a pick with no protection in force.
export const protection = (p: TermsPick) => (p.protect && away(p) ? `top-${p.protect} protected` : "");

// The line under a pick on the trade screens: where it came from, and its protection.
export const pickSub = (p: TermsPick) => [p.original.name, protection(p)].filter(Boolean).join(" · ");

// The picks that can't be traded: a swap right names two teams' own picks, so those stay put, and so does the
// protected pick the right hangs on. (trade_offer_accept in the database checks the same.)
export const LOCKED = "Tied to a swap right";
export function pickLocks(picks: TermsPick[], swaps: Swap[]): Set<string> {
  const pending = picks.filter((p) => p.protect && p.swapYear && away(p));
  const tied = (p: TermsPick) =>
    pending.includes(p) ||
    pending.some((c) => c.swapYear === p.year && [c.team_id, c.original.id].includes(p.original.id)) ||
    swaps.some((s) => s.year === p.year && [s.team_id, s.with_team].includes(p.original.id));
  return new Set(picks.filter(tied).map((p) => p.id));
}

// What the Draft picks page says under a team: the conditions on the picks it holds, and its live swap rights.
export function teamTerms(team: { id: string; name: string }, picks: TermsPick[], swaps: Swap[], nameOf: (teamId: string) => string): string[] {
  const held = picks.filter((p) => p.team_id === team.id && protection(p)).map((p) => {
    const swap = p.swapYear ? ` If it lands top ${p.protect}, ${team.name} can swap ${p.swapYear} picks with ${p.original.name}.` : "";
    return `${p.year} ${p.original.name} pick: ${protection(p)}.${swap}`;
  });
  const rights = swaps.filter((s) => s.team_id === team.id).map((s) => `Can swap ${s.year} picks with ${nameOf(s.with_team)}.`);
  return [...held, ...rights];
}
