// Money in, December 2026: two kinds instead of six, and ticking Owed items as a link for
// reference — the whole payment stays out of the budget, the amounts don't have to match, and a
// bill two housemates paid you back for can be ticked on both payments.
const { test } = require("node:test");
const assert = require("node:assert");
const { loadApp } = require("./harness.js");
const A = loadApp();

// December 2026: Fri 27 Nov – Wed 30 Dec. An energy bill split: £80 yours, £240 the housemates'.
function account() {
  const s = A.normalizeState(A.defaultState());
  Object.assign(s, { payYear: 2026, payMonth: 11, monthLabel: "Dec 2026", paydayKind: "last-working", monthHistory: [] });
  s.entries = [
    { id: "ctY", amount: 80, label: "Energy bill", method: "Lloyds", type: "personal", splitGroupId: "ct", weekIndex: 3, day: "2026-12-11", order: 1 },
    { id: "ctT", amount: 240, label: "Energy bill", method: "Lloyds", type: "excluded", splitGroupId: "ct", weekIndex: 3, day: "2026-12-11", order: 1 },
    { id: "pubT", amount: 18, label: "Pub", method: "Amex", type: "excluded", weekIndex: 1, day: "2026-11-28", order: 2 },
  ];
  s.pins = [];
  s.credits = [];
  return s;
}
const owed = (s) => A.owedItems(s);
const item = (s, id) => s.entries.find(e => e.id === id);
const apply = (s, ups) => { ups.forEach(u => { s.entries = s.entries.map(e => e.id === u.next.id ? u.next : e); }); return s; };

test("two kinds are offered; the old four are kept only to describe older credits", () => {
  assert.deepEqual(A.CREDIT_KINDS.map(k => k.id), ["refund", "gift"]);
  assert.deepEqual(A.CREDIT_KINDS.map(k => k.label), ["Refund / repaid", "Gift / windfall"]);
  assert.deepEqual(A.RETIRED_CREDIT_KINDS.map(k => k.id), ["income", "transfer", "interest", "other"]);
  assert.deepEqual(A.REPAYMENT_CREDIT_KINDS, ["refund"], "only a refund offers the Owed list");
});

test("older credits count exactly as before, so no past figure moves", () => {
  assert.equal(A.creditBudgetAmount({ amount: 50, kind: "income" }), 0);
  assert.equal(A.creditBudgetAmount({ amount: 50, kind: "transfer" }), 0);
  assert.equal(A.creditBudgetAmount({ amount: 4, kind: "interest" }), 4);
  assert.equal(A.creditBudgetAmount({ amount: 9, kind: "other" }), 9);
  assert.equal(A.creditBudgetAmount({ amount: 9 }), 9, "no kind at all");
  // A link made before stored the items' total, so a friend's rounding up still counts.
  assert.equal(A.creditBudgetAmount({ amount: 40, kind: "refund", repays: ["x"], repaysAmount: 35 }), 5);
});

test("a gift, or a refund with nothing ticked, adds to the budget", () => {
  assert.equal(A.creditBudgetAmount({ amount: 100, kind: "gift" }), 100);
  assert.equal(A.creditBudgetAmount({ amount: 20, kind: "refund", ...A.repayFieldsFor(20, []) }), 20);
  assert.equal(A.creditBadge({ amount: 100, kind: "gift" }), null);
});

test("ticking anything keeps the whole payment out of the budget, whatever the amounts", () => {
  assert.deepEqual(A.repayFieldsFor(125, ["ctT"]), { repays: ["ctT"], repaysAmount: 125 });
  // £125 against a £240 item, and £40 against an £18 one: neither adds anything.
  assert.equal(A.creditBudgetAmount({ amount: 125, kind: "refund", ...A.repayFieldsFor(125, ["ctT"]) }), 0);
  assert.equal(A.creditBudgetAmount({ amount: 40, kind: "refund", ...A.repayFieldsFor(40, ["pubT"]) }), 0);
  assert.equal(A.creditBadge({ amount: 40, kind: "refund", ...A.repayFieldsFor(40, ["pubT"]) }), "paid back");
  assert.deepEqual(A.repayFieldsFor(33.333, ["x"]).repaysAmount, 33.33, "rounded to the penny");
});

test("a shared bill: both housemates' payments tick the one item, and neither adds to the budget", () => {
  const s = account();
  // One pays first and ticks it: the item is marked paid by that payment.
  const first = { id: "first", amount: 125, kind: "refund", weekIndex: 2, day: "2026-12-05", ...A.repayFieldsFor(125, ["ctT"]) };
  apply(s, A.repaymentSyncUpdates(owed(s), first.id, first.repays, first.day, [first]));
  assert.equal(item(s, "ctT").settledBy, "first");
  s.credits = [first];
  // The second payment still offers it, marked as already paid back...
  const offered = A.repayOptionsFor(owed(s), null, "2026-12-05");
  assert.ok(offered.some(r => r.entry.id === "ctT"), "still offered to a second payment");
  // ...and ticking it there changes nothing on the item: it's already paid.
  const second = { id: "second", amount: 115, kind: "refund", weekIndex: 2, day: "2026-12-05", ...A.repayFieldsFor(115, ["ctT"]) };
  assert.deepEqual(A.repaymentSyncUpdates(owed(s), second.id, second.repays, second.day, [first, second]), []);
  s.credits = [first, second];
  assert.equal(A.budgetCreditTotal(s.credits), 0);
});

test("unticking it from the payment that marked it paid hands it to the other, rather than unticking it", () => {
  const s = account();
  const first = { id: "first", amount: 125, kind: "refund", day: "2026-12-05", repays: ["ctT"] };
  const second = { id: "second", amount: 115, kind: "refund", day: "2026-12-06", repays: ["ctT"] };
  s.entries = s.entries.map(e => e.id === "ctT" ? { ...e, settledOn: "2026-12-05", settledBy: "first" } : e);
  // The first payment deleted (or unticked): the second still pays it.
  const ups = A.repaymentSyncUpdates(owed(s), "first", [], null, [first, second]);
  assert.equal(ups.length, 1);
  assert.equal(ups[0].next.settledBy, "second");
  assert.equal(ups[0].next.settledOn, "2026-12-06");
  // With nobody else ticking it, it goes back to outstanding as before.
  const alone = A.repaymentSyncUpdates(owed(s), "first", [], null, [first]);
  assert.equal(alone[0].next.settledOn, undefined);
  assert.equal(alone[0].next.settledBy, undefined);
});

test("the list stays short: items paid back long ago, or ticked off by hand, aren't offered", () => {
  const s = account();
  s.entries = s.entries.map(e => e.id === "pubT" ? { ...e, settledOn: "2026-11-28", settledBy: "old" } : e);
  const ids = (day, credit) => A.repayOptionsFor(owed(s), credit || null, day).map(r => r.entry.id).sort();
  assert.deepEqual(ids("2026-12-05"), ["ctT", "pubT"], "paid back a week ago: offered");
  assert.deepEqual(ids("2027-02-01"), ["ctT"], "over a month later: not");
  // ...unless this payment is the one that ticks it.
  assert.deepEqual(ids("2027-02-01", { id: "late", repays: ["pubT"] }), ["ctT", "pubT"]);
  // Ticked off by hand (no payment named): never offered.
  s.entries = s.entries.map(e => e.id === "pubT" ? { ...e, settledOn: "2026-12-01", settledBy: undefined } : e);
  assert.deepEqual(ids("2026-12-05"), ["ctT"]);
});

test("every credit in the account is found, archived periods included", () => {
  const s = account();
  s.credits = [{ id: "now" }];
  s.monthHistory = [{ credits: [{ id: "then" }] }, {}];
  assert.deepEqual(A.allCredits(s).map(c => c.id), ["now", "then"]);
});

test("the Report and export still name older kinds", () => {
  const s = account();
  s.credits = [
    { id: "g", amount: 50, kind: "gift", label: "Mum", method: "Lloyds", weekIndex: 1, day: "2026-11-30" },
    { id: "i", amount: 3, kind: "interest", label: "Cashback", method: "Amex", weekIndex: 1, day: "2026-11-30" },
  ];
  const text = A.buildReportText(A.normalizeState(s), A.reconcilePeriods(s)[0].weeks, {}, s);
  assert.match(text, /In: Gift \/ windfall\s+£50\.00/);
  assert.match(text, /In: Interest\/cashback\s+£3\.00/);
  const rows = Object.fromEntries(A.buildLedgerRows(s, null, { today: "2026-12-31" }).map(r => [r.id, r]));
  assert.equal(rows.g.creditKind, "gift");
  assert.equal(rows.i.creditKind, "interest");
});
