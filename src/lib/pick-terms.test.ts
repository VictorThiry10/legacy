import { test } from "node:test";
import assert from "node:assert/strict";
import { pickLocks, pickSub, protection, teamTerms, type TermsPick } from "./pick-terms";

const thiros = { id: "t", name: "Thiros" }, brunson = { id: "b", name: "Brunson Bhenchodes" }, other = { id: "o", name: "Cancunistan" };
const pick = (id: string, year: number, original: typeof thiros, holder = original, protect: number | null = null, swapYear: number | null = null): TermsPick =>
  ({ id, year, team_id: holder.id, original, protect, swapYear });

// Thiros' 2029 pick is Brunson's, top-2 protected, with a 2030 swap if it stays home
const league = [
  pick("t29", 2029, thiros, brunson, 2, 2030), pick("b29", 2029, brunson), pick("o29", 2029, other),
  pick("t30", 2030, thiros), pick("b30", 2030, brunson), pick("o30", 2030, other),
];

test("protection: only while another team holds the pick", () => {
  assert.equal(protection(league[0]), "top-2 protected");
  assert.equal(protection(pick("x", 2029, thiros, thiros, 2)), "");
  assert.equal(protection(league[1]), "");
  assert.equal(pickSub(league[0]), "Thiros · top-2 protected");
  assert.equal(pickSub(league[1]), "Brunson Bhenchodes");
});

test("locks: the protected pick and both teams' picks of the swap year, nobody else's", () => {
  const locks = pickLocks(league, []);
  assert.deepEqual([...locks].sort(), ["b30", "t29", "t30"]);
});

test("locks: a plain protected pick can still be traded", () => {
  assert.equal(pickLocks([pick("t29", 2029, thiros, brunson, 2), pick("t30", 2030, thiros)], []).size, 0);
});

test("locks: a live swap right holds both teams' picks of its year", () => {
  const after = [pick("t30", 2030, thiros), pick("b30", 2030, brunson), pick("o30", 2030, other), pick("t31", 2031, thiros)];
  assert.deepEqual([...pickLocks(after, [{ year: 2030, team_id: "b", with_team: "t" }])].sort(), ["b30", "t30"]);
});

test("teamTerms: the condition under its holder, a live right under its owner", () => {
  const name = (id: string) => [thiros, brunson, other].find((t) => t.id === id)!.name;
  assert.deepEqual(teamTerms(brunson, league, [], name), ["2029 Thiros pick: top-2 protected. If it lands top 2, Brunson Bhenchodes can swap 2030 picks with Thiros."]);
  assert.deepEqual(teamTerms(thiros, league, [], name), []);
  assert.deepEqual(teamTerms(brunson, [], [{ year: 2030, team_id: "b", with_team: "t" }], name), ["Can swap 2030 picks with Thiros."]);
});
