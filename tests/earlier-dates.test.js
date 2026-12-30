const { test } = require("node:test");
const assert = require("node:assert");
const { loadApp } = require("./harness.js");
const R = require("../reconcile.js");
const A = loadApp();

// January 2027 under the last-working-day rule: Thu 31 Dec to Thu 28 Jan. The spend was bought on
// Sun 27 Dec, was still pending on payday, and so belongs to January's bill.
const janWeeks = () => { const { start, end } = A.periodBounds(2027, 0, "last-working"); return A.buildWeeks(start, end); };
const spend = (over) => ({ id: "p", amount: 20, label: "Shoes", method: "Amex", type: "personal", weekIndex: 1, day: "2026-12-27", order: 1, ...over });
function account(entries) {
  const s = A.normalizeState({ ...A.defaultState(), payYear: 2027, payMonth: 0, monthLabel: "Jan 2027", monthlyBudget: 900, weeklyBudget: 210 });
  s.entries = entries; s.credits = []; s.pins = [];
  s.monthHistory = [{ monthLabel: "Dec 2026", payYear: 2026, payMonth: 11, entries: [], pins: [], credits: [], monthlyBudget: 900, weeklyBudget: 210, paydayKind: "last-working" }];
  return s;
}

test("a day inside the period files in its own week, exactly as before", () => {
  const w = janWeeks();
  w.forEach(wk => wk.days.forEach(d => assert.equal(A.filingWeekFor(w, A.dayKey(d)), wk.index)));
});

test("the 14 days before the period file in week one; nothing earlier or later does", () => {
  const w = janWeeks();
  assert.equal(A.EARLIER_DAYS, 14);
  assert.equal(A.filingWeekFor(w, "2026-12-30"), 1);
  assert.equal(A.filingWeekFor(w, "2026-12-17"), 1, "14 days before 31 Dec");
  assert.equal(A.filingWeekFor(w, "2026-12-16"), null);
  assert.equal(A.filingWeekFor(w, "2027-01-29"), null, "the next period's payday");
  assert.equal(A.filingWeekFor(w, null), null);
  assert.equal(A.filingWeekFor([], "2026-12-30"), null);
});

test("the picker's earlier pages cover those 14 days and number straight into week one", () => {
  const pages = A.earlierWeeks(janWeeks());
  assert.deepEqual(pages.map(p => p.index), [-2, -1, 0]);
  const days = pages.flatMap(p => p.days.map(A.dayKey));
  assert.equal(days.length, 14);
  assert.equal(days[0], "2026-12-17");
  assert.equal(days[13], "2026-12-30");
  assert.ok(pages.every(p => p.earlier));
  // A period starting on a Monday, and one whose earlier days cross the clocks going back.
  for (const [y, m] of [[2026, 11], [2026, 10]]) {
    const { start, end } = A.periodBounds(y, m, "last-working");
    const ps = A.earlierWeeks(A.buildWeeks(start, end));
    assert.equal(ps.flatMap(p => p.days).length, 14);
    assert.equal(ps[ps.length - 1].index, 0);
  }
  assert.deepEqual(A.earlierWeeks([]), []);
});

test("close to a payday a day can count in either period; any other day has one home", () => {
  const ps = A.exportPeriods(account([]));
  const takes = (key) => ps.filter(p => A.filingWeekFor(p.weeks, key)).map(p => p.label);
  assert.deepEqual(takes("2026-12-27"), ["Dec 2026", "Jan 2027"], "the period it was bought in comes first");
  assert.deepEqual(takes("2026-12-10"), ["Dec 2026"]);
  assert.deepEqual(takes("2027-01-05"), ["Jan 2027"]);
});

test("it comes off the new period's budget, in week one, and off nothing in the old one", () => {
  const s = account([spend()]);
  const w = janWeeks();
  assert.equal(A.computeBudgetSummary({ ...s, pins: [] }, 29 / 7, 20).remaining, 880);
  const over = A.getRebalancedBudgets(w, [spend({ amount: 500 })], 210, []);
  assert.ok(over[2] < 210, "an overspend in week one still carries forward");
  assert.equal(A.periodLeftover(s.monthHistory[0]), 900);
});

test("on the statement it matches by its real date, where the old workaround did not", () => {
  const statement = [
    { id: "r1", date: "2026-12-27", amount: 20, direction: "debit", description: "SHOES", fingerprint: "a" },
    { id: "r2", date: "2027-01-05", amount: 9, direction: "debit", description: "LUNCH", fingerprint: "b" },
  ];
  const run = (entry) => {
    const ps = A.reconcilePeriods(account([entry]));
    return R.reconcile({ statement, candidates: ps.flatMap(p => A.reconcileCandidates(p, "Amex")),
      dayIndex: R.buildDayIndex(ps.map(p => ({ archiveIndex: p.archiveIndex, weeks: p.weekKeys }))) }).summary;
  };
  assert.equal(run(spend()).matched, 1);
  assert.equal(run(spend()).notOnStatement, 0);
  const wrong = run(spend({ day: "2026-12-31" }));
  assert.equal(wrong.matched, 0);
  assert.equal(wrong.notOnStatement, 1);
});

test("the spreadsheet keeps the real date beside the period it counts in", () => {
  const [row] = A.buildLedgerRows(account([spend()]), null, { today: "2027-01-10" });
  assert.equal(row.date, "2026-12-27");
  assert.equal(row.dateBasis, "exact");
  assert.equal(row.loggingPeriod, "Jan 2027");
  assert.equal(row.periodStart, "2026-12-31");
  assert.equal(row.week, 1);
});

test("exporting this period includes it; the same dates typed as a plain range go on date alone", () => {
  const s = account([spend(), spend({ id: "q", day: "2027-01-04", weekIndex: 2 })]);
  s.monthHistory[0].entries = [spend({ id: "old", day: "2026-12-28", weekIndex: 5 })];
  const range = { from: "2026-12-31", to: "2027-01-28" };
  const ids = (r) => A.buildLedgerRows(s, r, { today: "2027-01-10" }).map(x => x.id).sort();
  assert.deepEqual(ids({ ...range, period: "Jan 2027" }), ["p", "q"]);
  assert.deepEqual(ids(range), ["q"]);
  assert.deepEqual(ids(null), ["old", "p", "q"]);
});
