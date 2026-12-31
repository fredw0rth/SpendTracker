"use strict";
const { useState, useEffect, useLayoutEffect, useReducer, useRef } = React;
// ─── Constants ────────────────────────────────────────────────────────────────
// Payment types are user-editable (name + colour, add/remove) and live in state.methods.
// Each method's `id` is stable and is what entries/pins store in `.method`; the defaults use
// their old names AS ids so pre-existing data keeps resolving with zero migration.
const DEFAULT_METHODS = [
    { id: "Amex", name: "Amex", color: "#60a5fa" },
    { id: "Lloyds", name: "Lloyds", color: "#34d399" },
    { id: "HSBC", name: "HSBC", color: "#f87171" },
    { id: "Cash", name: "Cash", color: "#fbbf24" },
];
const MAX_METHODS = 12;
// Which real account a payment type is, for anything that reads the export outside the app (a
// net-worth review needs to know a credit card is a debt and a current account isn't). Both are
// OPTIONAL fields on the method, set once in Customisation: `account` is free text ("Club Lloyds
// current ·· 4821"), `kind` one of the ids below. The two built-ins whose kind is unambiguous get a
// default; anything else stays blank until chosen. Read through methodKindOf.
const ACCOUNT_KINDS = [
    { id: "credit-card", label: "Credit card" },
    { id: "current", label: "Current account" },
    { id: "savings", label: "Savings" },
    { id: "cash", label: "Cash" },
    { id: "other", label: "Other" },
];
const DEFAULT_METHOD_KIND = { Amex: "credit-card", Cash: "cash" };
const methodKindOf = (m) => !m ? "" : (m.kind !== undefined ? (m.kind || "") : (DEFAULT_METHOD_KIND[m.id] || ""));
const genId = () => Math.random().toString(36).slice(2);
// Spending categories: what a spend was *for* (Groceries, Transport, …). Like methods, these are
// a user-editable list of {id, name, emoji, color} living in state.categories. Entries store the
// chosen category's id in `.category`; an absent/null `.category` means uncategorised ("None"),
// which is never stored as a category row.
const DEFAULT_CATEGORIES = [
    { id: "groceries", name: "Groceries", icon: "cart", color: "#f59e0b" },
    { id: "eatingout", name: "Eating out", icon: "utensils", color: "#84cc16" },
    { id: "transport", name: "Transport", icon: "train", color: "#14b8a6" },
    { id: "shopping", name: "Shopping", icon: "bag", color: "#d946ef" },
    { id: "bills", name: "Bills", icon: "bulb", color: "#3b82f6" },
    { id: "entertain", name: "Entertainment", icon: "film", color: "#10b981" },
    { id: "personal", name: "Personal care", icon: "heart", color: "#ef4444" },
    { id: "general", name: "General", icon: "shapes", color: "#6b7280" },
];
// Map default ids → icons, used to upgrade accounts saved with the earlier emoji-based defaults.
const DEFAULT_CATEGORY_ICON = Object.fromEntries(DEFAULT_CATEGORIES.map(c => [c.id, c.icon]));
const MAX_CATEGORIES = 24;
// What a credit actually was. Asked only when logging a credit (rare next to spending), as one row
// of chips that always starts on Refund / repaid — the common case, so it costs no extra taps.
// Stored as `credit.kind`; credits logged before this have none and export as "unspecified"
// rather than being guessed at.
//
// Only two are offered. Refund / repaid covers both a refund of your own spending and someone
// paying you back; ticking Owed items is what tells those apart (see creditBudgetAmount). Gift /
// windfall is everything else that comes in: parents, winnings, cashback.
const CREDIT_KINDS = [
    { id: "refund", label: "Refund / repaid" },
    { id: "gift", label: "Gift / windfall" },
];
// Kinds no longer offered (December 2026). Money between your own accounts is a Move now, Trading
// 212 interest is in the balance you update, and salary was never logged as money in. Older credits
// keep their kind, its label and its budget effect, so no past period's figures move; opening one
// shows its old kind alongside the two above, and switching is up to you.
const RETIRED_CREDIT_KINDS = [
    { id: "income", label: "Income" },
    { id: "transfer", label: "Transfer in" },
    { id: "interest", label: "Interest/cashback" },
    { id: "other", label: "Other" },
];
// Whether a credit adds to the period's budget. Income and transfers in (both retired) were
// recorded for the review and the export but weren't spending money handed back, so they don't.
// Everything else — and every credit logged before kinds existed — counts.
// EVERY budget calculation must sum credits through budgetCreditTotal.
const NON_BUDGET_CREDIT_KINDS = ["income", "transfer"];
const creditCountsToBudget = (c) => !!c && !NON_BUDGET_CREDIT_KINDS.includes(c.kind);
// A credit can be linked to the Owed items it pays back (`repays`: entry ids). Those were never
// your money — the "not yours" half of a split, or a work expense — and never came off your budget,
// so a payment for them must not be added back on. `repaysAmount` is how much of the credit that
// covers: since December 2026 linking stores the WHOLE credit (repayFieldsFor), so a linked credit
// adds nothing to the budget, whatever the amounts. Links made before then stored the items' total,
// and keep counting any remainder (a friend rounding up) so no past figure moves.
const creditBudgetAmount = (c) => !creditCountsToBudget(c) ? 0
    : Math.max(0, (c.amount || 0) - Math.min(c.amount || 0, c.repaysAmount || 0));
const budgetCreditTotal = (credits) => (credits || []).reduce((s, c) => s + creditBudgetAmount(c), 0);
// Within the period, a gift works differently from every other credit. A refund undoes spending in
// the week it's logged, so it offsets that week. A gift is new money for the period, so it raises
// the weekly budgets instead: its own week and every one after it (see getRebalancedBudgets).
// Anything comparing ONE WEEK's spending with its budget must use weekCreditTotal, or the gift is
// counted twice — once in the week's budget and again as a credit against its spending.
const isGift = (c) => !!c && c.kind === "gift";
const weekCreditTotal = (credits) => budgetCreditTotal((credits || []).filter(c => !isGift(c)));
// What saving a credit stores about the Owed items ticked on it: the ids, for reference, and the
// whole amount as paid back once anything is ticked. Amounts aren't matched up on purpose: one
// housemate's payment might cover two bills, or two payments one bill.
const repayFieldsFor = (amount, ids) => {
    const repays = [...(ids || [])];
    return { repays, repaysAmount: repays.length ? Math.round((amount || 0) * 100) / 100 : 0 };
};
// The small grey tag on a credit's row: why some or all of it doesn't add to the budget.
const creditBadge = (c) => (c && c.repaysAmount > 0) ? "paid back" : (!creditCountsToBudget(c) ? "not in budget" : null);
// Kinds of money in that can be someone paying you back, so the editor offers the Owed list.
// (An older credit already ticked against Owed items keeps its list whatever its kind.)
const REPAYMENT_CREDIT_KINDS = ["refund"];
// How far apart two payments can be and still both tick the same Owed item, for a shared bill
// repaid by more than one person. Past this, an item already paid back stops being offered, so
// the list stays short.
const REPAY_SHARED_WINDOW_DAYS = 31;
// Money moved between your own accounts — Lloyds to T212, Lloyds to Amex to clear the bill. Never
// spending, never income, and never touches the budget. Stored per period in `moves`:
// { id, amount, from, to, purpose, comesOut?, label, day, weekIndex, date, order }. `from` and `to`
// are account ids: a payment type (state.methods) or an account for moves (state.moveAccounts).
// `purpose` says what the money is now set aside for. `comesOut` was a "coming back out later" tick
// on the logging sheet (November 2026); it's no longer offered, since rent and card-bill money mostly
// isn't moved through SpendTracker, but older moves keep it, and it still keeps them out of saving.
//
// Accounts for moves are where money sits rather than gets spent — Trading 212, a savings pot. They
// are kept apart from payment types on purpose, so they never appear when logging a spend, a credit
// or a split, never on a statement or the By card list, and only ever under Move. Each is
// { id, name, color, kind, balance?, balanceOn?, held }: `kind` as a payment type's (see
// ACCOUNT_KINDS); `balance` the cash in it as you last entered it and `balanceOn` that day's key;
// `held` the money in it that isn't yours to keep, each { id, label, amount, on } — `on` while it's
// still sitting there, off once it has gone out (and back on when it's back next month). See
// cashBuffer, and normalizeMoveAccount for how the older `startAside` / `startNote` carry over.
// New and existing accounts start with Trading 212; once the list exists it is left as the user
// keeps it, so deleting Trading 212 doesn't bring it back.
const DEFAULT_MOVE_ACCOUNTS = [
    { id: "trading212", name: "Trading 212", color: "#0ea5e9", kind: "savings", held: [] },
];
const MAX_MOVE_ACCOUNTS = 8;
// Every account a move can name: payment types and accounts for moves, for turning a move's ids
// into names and kinds. Payment types come last so that, were an id ever shared, the payment type
// wins — spending only ever names payment types.
const moveAccountList = (state) => [...((state && state.moveAccounts) || []),
    ...((state && state.methods && state.methods.length) ? state.methods : DEFAULT_METHODS)];
const MOVE_PURPOSES = [
    { id: "saving", label: "Saving" },
    { id: "rent", label: "Rent" },
    { id: "cardbill", label: "Card bill" },
    { id: "holiday", label: "Holiday" },
    { id: "bonus", label: "Bonus" },
    { id: "reserve", label: "Reserve" },
    { id: "other", label: "Other" },
];
const MOVE_PURPOSE_LABEL = Object.fromEntries(MOVE_PURPOSES.map(p => [p.id, p.label]));
// A period's moves in summary. "Saved" is money that went INTO an account whose kind is Savings (set
// in Customisation) less money that came back out of one; a move between two non-savings accounts
// (paying off a card) saves nothing. An older move ticked as coming back out (`comesOut`, no longer
// offered) isn't saving either way: parking rent in Trading 212 and taking it out again saves nothing.
// `byPurpose` totals every move by what it was for. `accounts` is every account a move can name
// (see moveAccountList); a plain list of payment types works too.
function moveTotals(moves, accounts) {
    const kind = (id) => methodKindOf((accounts || []).find(m => m.id === id));
    let intoSavings = 0, outOfSavings = 0;
    const byPurpose = {};
    (moves || []).forEach(m => {
        const amt = m.amount || 0;
        const toSav = kind(m.to) === "savings", fromSav = kind(m.from) === "savings";
        if (!m.comesOut && toSav && !fromSav)
            intoSavings += amt;
        if (!m.comesOut && fromSav && !toSav)
            outOfSavings += amt;
        const p = m.purpose || "other";
        byPurpose[p] = (byPurpose[p] || 0) + amt;
    });
    const r = (n) => Math.round(n * 100) / 100;
    return { intoSavings: r(intoSavings), outOfSavings: r(outOfSavings), netSaved: r(intoSavings - outOfSavings),
        byPurpose: Object.fromEntries(Object.entries(byPurpose).map(([k, v]) => [k, r(v)])), count: (moves || []).length };
}
// "£1,234.50", "1234.5" or "" → a number of pounds (0 for blank), or null when it isn't one.
const parsePounds = (v) => {
    const t = String(v == null ? "" : v).replace(/[£,\s]/g, "");
    if (t === "")
        return 0;
    const n = Number(t);
    return isFinite(n) ? Math.round(n * 100) / 100 : null;
};
// An account for moves as stored now. Before December 2026 an account carried `startAside` (money
// already there, to come out) and `startNote` (what for); that becomes its first held line, ticked,
// so the figure isn't lost. Accounts that already have a `held` list are left as they are.
function normalizeMoveAccount(a) {
    if (!a || typeof a !== "object")
        return a;
    const { startAside, startNote, ...rest } = a;
    const start = Number(startAside) || 0;
    const held = Array.isArray(a.held) ? a.held
        : start > 0 ? [{ id: "start", label: String(startNote || "").trim() || "Already there", amount: Math.round(start * 100) / 100, on: true }]
            : [];
    return { ...rest, held };
}
// An entered balance older than this is flagged on the Summary tab as due an update.
const BALANCE_STALE_DAYS = 14;
// An account for moves as a cash buffer: the balance you last entered, less the lines still ticked
// as held to come out (rent waiting to go, last month's card bill). Wholly manual — logged moves
// don't adjust it — because most of what changes the balance (interest, pie top-ups, rent going out)
// isn't logged in SpendTracker, and a figure half-adjusted by the few moves that are would mislead.
// `today` is a dayKey, for how old the balance is.
function cashBuffer(acc, today) {
    const r = (n) => Math.round(n * 100) / 100;
    const hasBalance = !!acc && typeof acc.balance === "number" && isFinite(acc.balance);
    const held = ((acc && acc.held) || []).filter(h => h && h.on).reduce((t, h) => t + (Number(h.amount) || 0), 0);
    const daysOld = hasBalance && acc.balanceOn && today
        ? Math.max(0, Math.round((dayKeyToDate(today) - dayKeyToDate(acc.balanceOn)) / 86400000)) : null;
    return {
        hasBalance, balance: hasBalance ? r(acc.balance) : null, held: r(held),
        buffer: hasBalance ? r(acc.balance - held) : null,
        daysOld, stale: daysOld !== null && daysOld > BALANCE_STALE_DAYS,
    };
}
// The few words an older ticked move (`comesOut`) gets wherever it's listed: going in, it's coming
// back out later; coming out, it's set-aside money leaving. Blank for everything else.
function comesOutNote(m, moveAccounts) {
    if (!m || !m.comesOut)
        return "";
    return (moveAccounts || []).some(a => a.id === m.to) ? " · coming back out later" : " · set-aside money out";
}
// Which bucket of a monthly review a category's spending belongs to. Set once per category in
// Customisation (`category.group`), never per spend, so logging is no slower. A category that has
// never been given one falls back to these defaults for the built-in ids; "" stored explicitly
// means "deliberately not set". Read through categoryGroupOf, never off the object directly.
const SPEND_GROUPS = [
    { id: "housing", label: "Housing" },
    { id: "essentials", label: "Essentials" },
    { id: "discretionary", label: "Discretionary" },
];
const DEFAULT_CATEGORY_GROUP = {
    groceries: "essentials", transport: "essentials", bills: "essentials",
    eatingout: "discretionary", shopping: "discretionary", entertain: "discretionary",
};
const categoryGroupOf = (cat) => !cat ? "" : (cat.group !== undefined ? (cat.group || "") : (DEFAULT_CATEGORY_GROUP[cat.id] || ""));
// Monochrome line icons (Lucide, ISC) inlined as SVG inner-markup, keyed by a short name.
// Rendered white on a category's coloured circle (Monzo-style) via <CategoryIcon>.
const ICONS = { "cart": "<circle cx=\"8\" cy=\"21\" r=\"1\" /><circle cx=\"19\" cy=\"21\" r=\"1\" /><path d=\"M2.05 2.05h2l2.66 12.42a2 2 0 0 0 2 1.58h9.78a2 2 0 0 0 1.95-1.57l1.65-7.43H5.12\" />", "utensils": "<path d=\"M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2\" /><path d=\"M7 2v20\" /><path d=\"M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7\" />", "train": "<path d=\"M8 3.1V7a4 4 0 0 0 8 0V3.1\" /><path d=\"m9 15-1-1\" /><path d=\"m15 15 1-1\" /><path d=\"M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z\" /><path d=\"m8 19-2 3\" /><path d=\"m16 19 2 3\" />", "bag": "<path d=\"M16 10a4 4 0 0 1-8 0\" /><path d=\"M3.103 6.034h17.794\" /><path d=\"M3.4 5.467a2 2 0 0 0-.4 1.2V20a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6.667a2 2 0 0 0-.4-1.2l-2-2.667A2 2 0 0 0 17 2H7a2 2 0 0 0-1.6.8z\" />", "bulb": "<path d=\"M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5\" /><path d=\"M9 18h6\" /><path d=\"M10 22h4\" />", "film": "<path d=\"m12.296 3.464 3.02 3.956\" /><path d=\"M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3z\" /><path d=\"M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\" /><path d=\"m6.18 5.276 3.1 3.899\" />", "heart": "<path d=\"M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5\" />", "shapes": "<path d=\"M8.3 10a.7.7 0 0 1-.626-1.079L11.4 3a.7.7 0 0 1 1.198-.043L16.3 8.9a.7.7 0 0 1-.572 1.1Z\" /><rect x=\"3\" y=\"14\" width=\"7\" height=\"7\" rx=\"1\" /><circle cx=\"17.5\" cy=\"17.5\" r=\"3.5\" />", "home": "<path d=\"M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8\" /><path d=\"M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z\" />", "dumbbell": "<path d=\"M17.596 12.768a2 2 0 1 0 2.829-2.829l-1.768-1.767a2 2 0 0 0 2.828-2.829l-2.828-2.828a2 2 0 0 0-2.829 2.828l-1.767-1.768a2 2 0 1 0-2.829 2.829z\" /><path d=\"m2.5 21.5 1.4-1.4\" /><path d=\"m20.1 3.9 1.4-1.4\" /><path d=\"M5.343 21.485a2 2 0 1 0 2.829-2.828l1.767 1.768a2 2 0 1 0 2.829-2.829l-6.364-6.364a2 2 0 1 0-2.829 2.829l1.768 1.767a2 2 0 0 0-2.828 2.829z\" /><path d=\"m9.6 14.4 4.8-4.8\" />", "coffee": "<path d=\"M10 2v2\" /><path d=\"M14 2v2\" /><path d=\"M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1\" /><path d=\"M6 2v2\" />", "car": "<path d=\"M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2\" /><circle cx=\"7\" cy=\"17\" r=\"2\" /><path d=\"M9 17h6\" /><circle cx=\"17\" cy=\"17\" r=\"2\" />", "gift": "<path d=\"M12 7v14\" /><path d=\"M20 11v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8\" /><path d=\"M7.5 7a1 1 0 0 1 0-5A4.8 8 0 0 1 12 7a4.8 8 0 0 1 4.5-5 1 1 0 0 1 0 5\" /><rect x=\"3\" y=\"7\" width=\"18\" height=\"4\" rx=\"1\" />", "plane": "<path d=\"M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z\" />", "health": "<path d=\"M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5\" /><path d=\"M3.22 13H9.5l.5-1 2 4.5 2-7 1.5 3.5h5.27\" />", "piggy": "<path d=\"M11 17h3v2a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1v-3a3.16 3.16 0 0 0 2-2h1a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1h-1a5 5 0 0 0-2-4V3a4 4 0 0 0-3.2 1.6l-.3.4H11a6 6 0 0 0-6 6v1a5 5 0 0 0 2 4v3a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1z\" /><path d=\"M16 10h.01\" /><path d=\"M2 8v1a2 2 0 0 0 2 2h1\" />", "sprout": "<path d=\"M14 9.536V7a4 4 0 0 1 4-4h1.5a.5.5 0 0 1 .5.5V5a4 4 0 0 1-4 4 4 4 0 0 0-4 4c0 2 1 3 1 5a5 5 0 0 1-1 3\" /><path d=\"M4 9a5 5 0 0 1 8 4 5 5 0 0 1-8-4\" /><path d=\"M5 21h14\" />", "phone": "<rect width=\"14\" height=\"20\" x=\"5\" y=\"2\" rx=\"2\" ry=\"2\" /><path d=\"M12 18h.01\" />", "book": "<path d=\"M12 7v14\" /><path d=\"M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z\" />", "pet": "<path d=\"M11.25 16.25h1.5L12 17z\" /><path d=\"M16 14v.5\" /><path d=\"M4.42 11.247A13.152 13.152 0 0 0 4 14.556C4 18.728 7.582 21 12 21s8-2.272 8-6.444a11.702 11.702 0 0 0-.493-3.309\" /><path d=\"M8 14v.5\" /><path d=\"M8.5 8.5c-.384 1.05-1.083 2.028-2.344 2.5-1.931.722-3.576-.297-3.656-1-.113-.994 1.177-6.53 4-7 1.923-.321 3.651.845 3.651 2.235A7.497 7.497 0 0 1 14 5.277c0-1.39 1.844-2.598 3.767-2.277 2.823.47 4.113 6.006 4 7-.08.703-1.725 1.722-3.656 1-1.261-.472-1.855-1.45-2.239-2.5\" />", "fuel": "<path d=\"M14 13h2a2 2 0 0 1 2 2v2a2 2 0 0 0 4 0v-6.998a2 2 0 0 0-.59-1.42L18 5\" /><path d=\"M14 21V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v16\" /><path d=\"M2 21h13\" /><path d=\"M3 9h11\" />", "work": "<path d=\"M16 20V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16\" /><rect width=\"20\" height=\"14\" x=\"2\" y=\"6\" rx=\"2\" />", "edu": "<path d=\"M21.42 10.922a1 1 0 0 0-.019-1.838L12.83 5.18a2 2 0 0 0-1.66 0L2.6 9.08a1 1 0 0 0 0 1.832l8.57 3.908a2 2 0 0 0 1.66 0z\" /><path d=\"M22 10v6\" /><path d=\"M6 12.5V16a6 3 0 0 0 12 0v-3.5\" />", "music": "<path d=\"M9 18V5l12-2v13\" /><circle cx=\"6\" cy=\"18\" r=\"3\" /><circle cx=\"18\" cy=\"16\" r=\"3\" />", "wine": "<path d=\"M8 22h8\" /><path d=\"M7 10h10\" /><path d=\"M12 15v7\" /><path d=\"M12 15a5 5 0 0 0 5-5c0-2-.5-4-2-8H9c-1.5 4-2 6-2 8a5 5 0 0 0 5 5Z\" />", "shirt": "<path d=\"M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10c0 1.1.9 2 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z\" />", "baby": "<path d=\"M10 16c.5.3 1.2.5 2 .5s1.5-.2 2-.5\" /><path d=\"M15 12h.01\" /><path d=\"M19.38 6.813A9 9 0 0 1 20.8 10.2a2 2 0 0 1 0 3.6 9 9 0 0 1-17.6 0 2 2 0 0 1 0-3.6A9 9 0 0 1 12 3c2 0 3.5 1.1 3.5 2.5s-.9 2.5-2 2.5c-.8 0-1.5-.4-1.5-1\" /><path d=\"M9 12h.01\" />", "tools": "<path d=\"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.106-3.105c.32-.322.863-.22.983.218a6 6 0 0 1-8.259 7.057l-7.91 7.91a1 1 0 0 1-2.999-3l7.91-7.91a6 6 0 0 1 7.057-8.259c.438.12.54.662.219.984z\" />", "card": "<rect width=\"20\" height=\"14\" x=\"2\" y=\"5\" rx=\"2\" /><line x1=\"2\" x2=\"22\" y1=\"10\" y2=\"10\" />", "cash": "<rect width=\"20\" height=\"12\" x=\"2\" y=\"6\" rx=\"2\" /><circle cx=\"12\" cy=\"12\" r=\"2\" /><path d=\"M6 12h.01M18 12h.01\" />", "ticket": "<path d=\"M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z\" /><path d=\"M13 5v2\" /><path d=\"M13 17v2\" /><path d=\"M13 11v2\" />", "game": "<line x1=\"6\" x2=\"10\" y1=\"11\" y2=\"11\" /><line x1=\"8\" x2=\"8\" y1=\"9\" y2=\"13\" /><line x1=\"15\" x2=\"15.01\" y1=\"12\" y2=\"12\" /><line x1=\"18\" x2=\"18.01\" y1=\"10\" y2=\"10\" /><path d=\"M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z\" />", "pizza": "<path d=\"m12 14-1 1\" /><path d=\"m13.75 18.25-1.25 1.42\" /><path d=\"M17.775 5.654a15.68 15.68 0 0 0-12.121 12.12\" /><path d=\"M18.8 9.3a1 1 0 0 0 2.1 7.7\" /><path d=\"M21.964 20.732a1 1 0 0 1-1.232 1.232l-18-5a1 1 0 0 1-.695-1.232A19.68 19.68 0 0 1 15.732 2.037a1 1 0 0 1 1.232.695z\" />", "bus": "<path d=\"M8 6v6\" /><path d=\"M15 6v6\" /><path d=\"M2 12h19.6\" /><path d=\"M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3\" /><circle cx=\"7\" cy=\"18\" r=\"2\" /><path d=\"M9 18h5\" /><circle cx=\"16\" cy=\"18\" r=\"2\" />", "bike": "<circle cx=\"18.5\" cy=\"17.5\" r=\"3.5\" /><circle cx=\"5.5\" cy=\"17.5\" r=\"3.5\" /><circle cx=\"15\" cy=\"5\" r=\"1\" /><path d=\"M12 17.5V14l-3-3 4-3 2 3h2\" />", "star": "<path d=\"M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z\" />", "tag": "<path d=\"M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z\" /><circle cx=\"7.5\" cy=\"7.5\" r=\".5\" fill=\"currentColor\" />" };
const ICON_KEYS = Object.keys(ICONS);
// These module-level views are refreshed from state.methods at the top of App() each render, so
// the ~30 existing `METHODS` / `METHOD_COLOR[id]` call-sites keep working without prop-threading.
// (Single synchronous root render, no StrictMode → children read the fresh values in the same pass.)
let METHODS = DEFAULT_METHODS; // [{id,name,color}]
let METHOD_COLOR = Object.fromEntries(DEFAULT_METHODS.map(m => [m.id, m.color])); // id -> colour
let METHOD_NAME = Object.fromEntries(DEFAULT_METHODS.map(m => [m.id, m.name])); // id -> display name
// Accounts for moves (state.moveAccounts), refreshed the same way. Kept OUT of METHODS / METHOD_NAME
// so nothing that picks or checks a payment type can ever land on one. ACCOUNT_NAME covers both
// lists and is what a move's from/to is named by.
let MOVE_ACCOUNTS = DEFAULT_MOVE_ACCOUNTS;
let ACCOUNT_NAME = Object.fromEntries([...DEFAULT_MOVE_ACCOUNTS, ...DEFAULT_METHODS].map(m => [m.id, m.name]));
// Category views, refreshed from state.categories in App() the same way (see App()).
let CATEGORIES = DEFAULT_CATEGORIES; // [{id,name,emoji,color}]
let CATEGORY_BY_ID = Object.fromEntries(DEFAULT_CATEGORIES.map(c => [c.id, c])); // id -> {name,emoji,color}
// ─── Colour contrast helpers ───────────────────────────────────────────────────
// Categories and payment methods let the user pick any colour via a bare <input type="color">,
// with nothing stopping them picking white/near-white (or black/near-black) — which then breaks
// wherever that colour is rendered as a hardcoded-white icon's background, or echoed raw as text.
// These helpers derive a *readable* variant of a user colour instead of trusting it outright.
function hexToRgb(hex) {
    const h = hex.replace("#", "");
    const full = h.length === 3 ? h.split("").map(c => c + c).join("") : h;
    const n = parseInt(full, 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function relativeLuminance(hex) {
    const { r, g, b } = hexToRgb(hex);
    const chan = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * chan(r) + 0.7152 * chan(g) + 0.0722 * chan(b);
}
// Black-or-white swap for an icon/glyph sat on a solid, arbitrary background colour — the
// standard "which text reads better on this swatch" contrast check.
function readableIconColor(bgHex) {
    return relativeLuminance(bgHex) > 0.55 ? "#111827" : "#fff";
}
function hexToHsl(hex) {
    let { r, g, b } = hexToRgb(hex);
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) {
        h = s = 0;
    }
    else {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r:
                h = (g - b) / d + (g < b ? 6 : 0);
                break;
            case g:
                h = (b - r) / d + 2;
                break;
            default: h = (r - g) / d + 4;
        }
        h /= 6;
    }
    return { h: h * 360, s: s * 100, l: l * 100 };
}
function hslToHex(h, s, l) {
    h /= 360;
    s /= 100;
    l /= 100;
    let r, g, b;
    if (s === 0) {
        r = g = b = l;
    }
    else {
        const hue2rgb = (p, q, t) => {
            if (t < 0)
                t += 1;
            if (t > 1)
                t -= 1;
            if (t < 1 / 6)
                return p + (q - p) * 6 * t;
            if (t < 1 / 2)
                return q;
            if (t < 2 / 3)
                return p + (q - p) * (2 / 3 - t) * 6;
            return p;
        };
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
        const p = 2 * l - q;
        r = hue2rgb(p, q, h + 1 / 3);
        g = hue2rgb(p, q, h);
        b = hue2rgb(p, q, h - 1 / 3);
    }
    const toHex = (v) => Math.round(v * 255).toString(16).padStart(2, "0");
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}
// Clamps a colour's lightness into a band that reads on both light and dark surfaces, keeping
// its hue/saturation intact — mirrors where the app's own hand-picked semantic colours
// (business amber, split purple, credit green, etc.) already naturally sit.
function readableChipColor(hex) {
    const { h, s, l } = hexToHsl(hex);
    return hslToHex(h, s, Math.min(65, Math.max(30, l)));
}
// Make an accent colour readable AS TEXT against the current theme's surface. readableChipColor
// above only rescues colours that are near-white or near-black; a mid-lightness accent like amber
// (#f59e0b, L≈50%) passes through it untouched and then renders at 2.1:1 on the light theme's
// cream — illegible. This walks the lightness down (light theme) or up (dark) until the colour
// clears 4.5:1 against the surface it sits on.
//
// Only TEXT goes through this. Fills, borders and tints keep the raw accent, so amber still looks
// amber; it's the same hue, darkened just enough to read. In dark mode the accents already clear
// 4.5:1, so this returns them unchanged and nothing shifts.
const SURFACE_LUM = { light: relativeLuminance("#fffcf3"), dark: relativeLuminance("#0f172a") };
function readableAccentText(hex) {
    const light = document.documentElement.dataset.theme === "light";
    const bg = light ? SURFACE_LUM.light : SURFACE_LUM.dark;
    const ratio = (a, b) => { const hi = Math.max(a, b), lo = Math.min(a, b); return (hi + 0.05) / (lo + 0.05); };
    const { h, s } = hexToHsl(hex);
    let l = hexToHsl(hex).l;
    const step = light ? -3 : 3;
    for (let i = 0; i < 40 && l >= 0 && l <= 100; i++) {
        const candidate = hslToHex(h, s, l);
        if (ratio(relativeLuminance(candidate), bg) >= 4.5)
            return candidate;
        l += step;
    }
    return hslToHex(h, s, Math.max(0, Math.min(100, l)));
}
// Derive a coherent chip palette (used by the selectors) from a single method colour. Reads the
// live theme at call time (not cached) so every caller — inline in a component's render, never
// baked into the static S style object below, which only evaluates once — stays correct across
// an in-app theme toggle. Light mode uses a lower alpha for a properly pastel tint; dark mode
// keeps the original strength. text/border are clamped to a readable lightness band so a
// near-white or near-black user colour can't collapse into invisible text (see readableChipColor).
const chipColors = (c) => {
    const light = document.documentElement.dataset.theme === "light";
    const safe = readableChipColor(c);
    return { bg: c + (light ? "14" : "22"), border: safe, text: safe };
};
const STORAGE_KEY = "spendtracker_v6";
// Persistence goes through the encrypted session in crypto.js (window.SpendVault),
// which holds the decrypted state in memory and writes only ciphertext to disk.
// App is never rendered until crypto.js's Root has unlocked, so getState() is set.
function load() { return (window.SpendVault && window.SpendVault.getState) ? window.SpendVault.getState() : null; }
function save(s) { if (window.SpendVault && window.SpendVault.save)
    window.SpendVault.save(s); }
// Money. fmt is sign-correct: a negative renders with a leading minus, because a figure that can
// go negative (the per-day allowance once you're over, a month's leftover on the Savings ledger)
// has to read as negative — printing its magnitude made overspending look like the budget growing.
// Testing n < 0 rather than formatting n keeps fmt(-0) rendering as "£0.00".
// fmtAbs is the magnitude, for the places that carry the sense in their own words or glyph instead:
// the reconcile rows, which pick +/− from the direction of the row, and the headline "left"/"over"
// figure, which says it in a word — see remainingDisplay.
const fmtAbs = (n) => "£" + Number(Math.abs(n)).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = (n) => (n < 0 ? "-" : "") + fmtAbs(n);
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayName = (d) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()];
const monthName = (d) => MONTH_NAMES[d.getMonth()];
const dateStr = (d) => `${dayName(d)} ${d.getDate()} ${monthName(d)}`;
const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;
// The spend day an entry is filed under: a zero-padded "YYYY-MM-DD" calendar date, absent when
// the day isn't known. Deliberately date-only and deliberately not `date`:
//   - `date` is when the entry was LOGGED, not when the money was spent, and a cross-week move
//     rewrites weekIndex while leaving it alone — so it can fall outside its own week.
//   - A full timestamp would drift: toISOString() at 23:00 on a device at UTC+13 yields tomorrow.
//   - Zero-padding is what makes the string sortable, which is the whole sort for day grouping.
// Absent means undated, so every pre-existing entry stays valid with no migration.
// Distinct from occKeyOf below, which is un-padded and only ever a map key for pin overrides.
const pad2 = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
// Column 0-6 for a day in the day picker's grid. buildWeeks closes a week on SUNDAY, so weeks run
// Mon→Sun and Monday is column 0 — not the Sun=0 that getDay() hands back. Partial weeks (the first
// week of a period starts on payday, mid-week) rely on this to sit under the right columns.
const weekCol = (d) => (d.getDay() + 6) % 7;
// Parsed back as LOCAL midnight — `new Date("2026-07-31")` would parse as UTC and can land on
// the previous day once rendered in a negative-offset timezone.
const dayKeyToDate = (key) => { const [y, m, d] = String(key).split("-").map(Number); return new Date(y, m - 1, d); };
// Long form for day headings: "Fri 31 Jul". Reuses dateStr so headings match the week ranges.
const dayKeyLabel = (key) => dateStr(dayKeyToDate(key));
// Unencrypted timestamp of the last successful account export (crypto.js writes it once
// exportBackup succeeds). Key name must stay in sync with crypto.js's LAST_BACKUP_KEY.
const LAST_BACKUP_KEY = "spendtracker_last_backup";
// Coarse "X ago" phrasing for the Settings backup-freshness line — deliberately imprecise
// (steps down in granularity) since only rough recency matters, not the exact minute.
function relativeTime(iso) {
    if (!iso)
        return null; // new Date(null) is epoch-zero, not Invalid Date, so guard explicitly
    const then = new Date(iso).getTime();
    if (isNaN(then))
        return null;
    const mins = Math.floor((Date.now() - then) / 60000);
    if (mins < 1)
        return "just now";
    if (mins < 60)
        return `${mins} minute${mins === 1 ? "" : "s"} ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24)
        return `${hours} hour${hours === 1 ? "" : "s"} ago`;
    const days = Math.floor(hours / 24);
    if (days < 7)
        return `${days} day${days === 1 ? "" : "s"} ago`;
    const weeks = Math.floor(days / 7);
    if (weeks < 5)
        return `${weeks} week${weeks === 1 ? "" : "s"} ago`;
    const months = Math.floor(days / 30);
    if (months < 12)
        return `${months} month${months === 1 ? "" : "s"} ago`;
    const years = Math.floor(days / 365);
    return `${years} year${years === 1 ? "" : "s"} ago`;
}
function londonNow() {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Europe/London",
        year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit", second: "2-digit",
        hour12: false,
    }).formatToParts(new Date());
    const p = {};
    parts.forEach(({ type, value }) => { p[type] = value; });
    const hour = p.hour === "24" ? "00" : p.hour;
    return new Date(`${p.year}-${p.month}-${p.day}T${hour}:${p.minute}:${p.second}`);
}
function lastWorkingDay(year, month) {
    let d = new Date(year, month + 1, 0);
    while (isWeekend(d))
        d = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
    return d;
}
// Payday for a given month under the user's configured rule. Defaults keep every existing
// caller (including crypto.js, which runs pre-unlock with no access to settings) on the
// original last-working-day behaviour, so vaults without the setting need no migration.
// "fixed" follows payroll convention: a payday landing on a weekend moves to the previous
// working day; a day past the month's end (e.g. 31st in February) clamps to the last day.
function paydayFor(year, month, kind = "last-working", day) {
    if (kind === "last-calendar")
        return new Date(year, month + 1, 0);
    if (kind === "last-friday") {
        let d = new Date(year, month + 1, 0);
        while (d.getDay() !== 5)
            d = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
        return d;
    }
    if (kind === "fixed") {
        const daysInMonth = new Date(year, month + 1, 0).getDate();
        let d = new Date(year, month, Math.min(Math.max(day || 1, 1), daysInMonth));
        while (isWeekend(d))
            d = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1);
        return d;
    }
    return lastWorkingDay(year, month);
}
function addDays(d, n) {
    const r = new Date(d);
    r.setDate(r.getDate() + n);
    return r;
}
// Given a date, find which period it falls into under the new model: a period labelled X
// starts on (X-1)'s payday and ends the day before X's own payday. Walks forward from the
// date's calendar month until it finds the first month whose payday hasn't happened yet —
// that month is the correct label. Needed because "today's calendar month" is not generally
// the same as "the period label today belongs to" (e.g. payday itself already belongs to
// next month's label, not the current one).
function periodLabelFor(date, kind, day) {
    let y = date.getFullYear(), m = date.getMonth();
    for (let i = 0; i < 3; i++) {
        const payday = paydayFor(y, m, kind, day);
        if (date < payday)
            return { year: y, month: m };
        m++;
        if (m > 11) {
            m = 0;
            y++;
        }
    }
    return { year: y, month: m };
}
function buildWeeks(payStart, payEnd) {
    // Weeks start from payStart (payday itself — the new period begins the day you're paid), run sun-sun
    const days = [];
    let cur = new Date(payStart);
    while (cur <= payEnd) {
        days.push(new Date(cur));
        cur = addDays(cur, 1);
    }
    const weeks = [];
    let weekDays = [];
    for (const d of days) {
        weekDays.push(d);
        if (d.getDay() === 0 || d.getTime() === payEnd.getTime()) {
            weeks.push([...weekDays]);
            weekDays = [];
        }
    }
    if (weekDays.length > 0)
        weeks.push(weekDays);
    return weeks.map((days, i) => ({
        index: i + 1,
        start: days[0],
        end: days[days.length - 1],
        days,
    }));
}
// Period bounds for a labelled period (payYear/payMonth). A period labelled X starts on
// (X-1)'s payday and ends the day before X's own payday. Extracted so archived months can
// rebuild their own weeks (savings) with the same logic the live view uses. kind/day select
// the payday rule; omitted they fall back to the original last-working-day behaviour.
function periodBounds(payYear, payMonth, kind, day) {
    const prevMonth = payMonth - 1 < 0 ? 11 : payMonth - 1;
    const prevMonthYear = payMonth - 1 < 0 ? payYear - 1 : payYear;
    const start = paydayFor(prevMonthYear, prevMonth, kind, day);
    const end = addDays(paydayFor(payYear, payMonth, kind, day), -1);
    return { start, end };
}
// A scheduled pin (freq monthly/weekly) is populated into the Week log as read-only "virtual"
// entries, one per occurrence in the period, so it counts against the week it lands in — instead
// of the flat whole-period pin total. `day` is the day-of-month (1-31) for monthly, or the
// day-of-week (0=Sun..6=Sat) for weekly. Pins with no freq (or "none") are left to the flat model.
function isScheduledPin(p) {
    return !!(p.freq && p.freq !== "none");
}
// A stable, week-independent key for one dated occurrence of a scheduled pin. Used to hang
// per-occurrence overrides (skip/move/reorder) off the pin so a move never changes the key.
const occKeyOf = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
function makePinEntry(pin, weekIndex, date) {
    const occKey = occKeyOf(date);
    // `amounts` is the fourth per-occurrence override map, alongside skips/moves/orders: it lets a
    // single occurrence differ from the pin's standing amount without rewriting the others. That's
    // what reconciliation needs when a statement shows one month's rent charged at a new price.
    const override = (pin.amounts || {})[occKey];
    return {
        id: "pin-" + pin.id + "-" + weekIndex + "-" + date.getDate() + "-" + date.getMonth(),
        amount: override != null ? override : (pin.amount || 0),
        label: pin.label,
        note: pin.note || "",
        method: pin.method,
        type: pin.type,
        category: pin.category,
        weekIndex,
        date: date.toISOString(),
        day: dayKey(date),
        order: date.getTime(),
        pinned: true,
        pinId: pin.id,
        occKey, // identity for this occurrence's skip/move/order/amount overrides
    };
}
// A pin's optional lifetime, as inclusive day keys: `startDay` is its FIRST occurrence and
// `endDay` its last possible one. Pins created before these existed have neither and are unbounded,
// exactly as they always were. Nothing is ever generated before startDay, so a pin added mid-period
// is never backfilled into the days already behind you.
const pinDayInWindow = (p, key) => (!p.startDay || key >= p.startDay) && (!p.endDay || key <= p.endDay);
// A flat (one-off) pin has no date of its own; it counts in any period its window overlaps.
function pinActiveInWeeks(p, weeks) {
    if (!weeks || !weeks.length || (!p.startDay && !p.endDay))
        return true;
    const first = dayKey(weeks[0].start), last = dayKey(weeks[weeks.length - 1].end);
    return (!p.startDay || p.startDay <= last) && (!p.endDay || p.endDay >= first);
}
// The flat pins that apply to a period. Every whole-period pin total goes through this.
const flatPinsForWeeks = (pins, weeks) => (pins || []).filter(p => !isScheduledPin(p) && pinActiveInWeeks(p, weeks));
function expandScheduledPins(pins, weeks) {
    const out = [];
    // Emit one occurrence, applying the pin's per-occurrence overrides: skip drops it entirely; a
    // move sends it to another week (its date is unchanged); a reorder replaces its sort order. None
    // of these touch the recurring schedule itself — they live keyed by occKey on the pin.
    const pushOcc = (p, naturalWeek, date) => {
        const k = occKeyOf(date);
        if (!pinDayInWindow(p, dayKey(date)))
            return;
        if ((p.skips || []).includes(k))
            return;
        const moved = !!(p.moves && p.moves[k] != null);
        const weekIndex = moved ? p.moves[k] : naturalWeek;
        const entry = makePinEntry(p, weekIndex, date);
        // A moved occurrence keeps its original date (that's its identity — occKey is derived from it)
        // but is now filed under a different week, so its day would sit outside that week. Drop the day
        // rather than show a heading the week doesn't contain; the same rule a cross-week move follows.
        if (moved)
            delete entry.day;
        if (p.orders && p.orders[k] != null)
            entry.order = p.orders[k];
        if (p.posted && p.posted[k])
            entry.postedOn = p.posted[k];
        out.push(entry);
    };
    for (const p of pins) {
        if (!isScheduledPin(p))
            continue;
        if (p.freq === "weekly") {
            // One occurrence per week that contains the chosen weekday (partial first/last weeks
            // that don't include it are simply skipped).
            for (const w of weeks) {
                const match = w.days.find(d => d.getDay() === p.day);
                if (match)
                    pushOcc(p, w.index, match);
            }
        }
        else if (p.freq === "monthly") {
            // First day in the period matching the chosen day-of-month (a pay period can span two
            // calendar months, so a boundary date can occur twice — first occurrence wins). If the
            // day never occurs (e.g. the 31st in a shorter window), clamp to the period's last day
            // so the charge isn't silently dropped.
            let target = null, targetWeek = null;
            for (const w of weeks) {
                const match = w.days.find(d => d.getDate() === p.day);
                if (match) {
                    target = match;
                    targetWeek = w.index;
                    break;
                }
            }
            if (!target) {
                const lastWeek = weeks[weeks.length - 1];
                if (lastWeek) {
                    target = lastWeek.days[lastWeek.days.length - 1];
                    targetWeek = lastWeek.index;
                }
            }
            if (target)
                pushOcc(p, targetWeek, target);
        }
        else if (p.freq === "daily") {
            // One occurrence per calendar day in the period, in every week.
            for (const w of weeks) {
                for (const d of w.days)
                    pushOcc(p, w.index, d);
            }
        }
    }
    return out;
}
// Effective ordering key: prefer the explicit `order`, falling back to the creation timestamp so
// items logged before `order` existed still sort chronologically without any migration. Shared by
// the week log and the Summary drill-downs so the two can never drift apart.
const effOrder = (item) => item.order != null ? item.order : (Date.parse(item.date) || 0);
// Group transactions by the week they're filed under, for the Summary drill-downs.
//
// Ordering reads like a card statement: most recent at the top, oldest at the bottom, so scrolling
// down always moves backwards in time and never doubles back. That means weeks run DESCENDING
// (latest week first) to match the descending effOrder sort within each week — pairing the two the
// other way round makes time run backwards inside a week but jump forwards at every header, which
// puts each week's newest row directly beneath the previous week's oldest.
//
// Grouping (rather than one flat sort) is what makes the within-week part correct: `order` values
// are only ever comparable against siblings from the SAME week. commitReorder redistributes a single
// week's own existing values, and a cross-week move rewrites `weekIndex` while leaving `order`
// untouched — so `order` is never compared across weeks here.
//
// Flat (unscheduled) pins are whole-period costs that never appear in the week log at all (WeekPanel
// is only passed entries and credits), so they have no week and no hand-arranged position to carry
// through. They collect in a trailing group, below the oldest week, keeping the dated run
// uninterrupted — in state.pins order, so the section matches the Pinned tab. Anything whose
// weekIndex matches no known week lands there too, rather than silently vanishing from the list.
// Scheduled-pin occurrences are unaffected: they carry a real weekIndex and order, so they sit
// inside their own week exactly where they were dragged.
function groupByWeek(items, weeks) {
    const buckets = new Map();
    const trailing = [];
    for (const it of items) {
        if (it.weekIndex == null || !weeks.some(w => w.index === it.weekIndex)) {
            trailing.push(it);
            continue;
        }
        if (!buckets.has(it.weekIndex))
            buckets.set(it.weekIndex, []);
        buckets.get(it.weekIndex).push(it);
    }
    const groups = [];
    for (let i = weeks.length - 1; i >= 0; i--) {
        const w = weeks[i];
        const rows = buckets.get(w.index);
        if (rows && rows.length)
            groups.push({ key: "w" + w.index, label: "Week " + w.index, items: rows.sort((a, b) => effOrder(b) - effOrder(a)) });
    }
    if (trailing.length)
        groups.push({ key: "fixed", label: "Fixed costs", items: trailing });
    return groups;
}
// Total row count across grouped output, for the "N transactions" counts in the drill-downs.
const groupCount = (groups) => groups.reduce((s, g) => s + g.items.length, 0);
function todayWeekIndex(weeks) {
    var _a, _b;
    const norm = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
    const today = norm(new Date());
    for (const w of weeks) {
        if (today >= norm(w.start) && today <= norm(w.end))
            return w.index;
    }
    if (today < norm((_a = weeks[0]) === null || _a === void 0 ? void 0 : _a.start))
        return 1;
    return ((_b = weeks[weeks.length - 1]) === null || _b === void 0 ? void 0 : _b.index) || 1;
}
// The week a given spend day is filed under. weeks already carries every day it contains
// (buildWeeks), so this is a lookup rather than fresh date maths — and it's the only thing that
// sets weekIndex for a dated entry, which is what keeps day and week from ever disagreeing.
// Returns null for a day outside the period, so callers can fall back rather than guess.
function weekIndexForDay(weeks, key) {
    if (!key)
        return null;
    const w = (weeks || []).find(w => w.days.some(d => dayKey(d) === key));
    return w ? w.index : null;
}
// ─── Spends dated before the period they count in ─────────────────────────────
// A card spend made just before payday can still be pending when the period turns over, so it lands
// on the NEXT bill. It belongs to the new period's budget, but its date is the day it was bought.
// So a day up to EARLIER_DAYS before a period starts can be filed in that period, in its first week,
// keeping its real date. Two weeks covers the slow ones (online orders, hotels, fuel) without
// offering days that could only be a slip. Everywhere else already reads the week and the day
// separately, so nothing downstream needs telling.
const EARLIER_DAYS = 14;
// The week a day would count in for this period: its own week, week one for a day just before the
// period starts, or null when the period can't take it.
function filingWeekFor(weeks, key) {
    const own = weekIndexForDay(weeks, key);
    if (own || !key || !weeks || !weeks.length)
        return own;
    const first = weeks[0].start;
    return key < dayKey(first) && key >= dayKey(addDays(first, -EARLIER_DAYS)) ? weeks[0].index : null;
}
// Those earlier days as week-shaped pages for the day picker, oldest first, numbered to run straight
// into week one (…, -1, 0) so stepping back a page is always "index - 1".
function earlierWeeks(weeks) {
    if (!weeks || !weeks.length)
        return [];
    const first = weeks[0].start;
    return buildWeeks(addDays(first, -EARLIER_DAYS), addDays(first, -1))
        .map((w, i, all) => ({ ...w, index: i - all.length + 1, earlier: true }));
}
// Today as a spend day, or null when today falls outside the period being viewed (an archived
// month, or a period being previewed). londonNow rather than new Date so "today" agrees with the
// rollover check and the current-week highlight instead of drifting on a travelling device.
function todayDayKey(weeks) {
    const key = dayKey(londonNow());
    return weekIndexForDay(weeks, key) ? key : null;
}
// ─── Default State ────────────────────────────────────────────────────────────
function defaultState() {
    const now = londonNow();
    now.setHours(0, 0, 0, 0);
    const { year: y, month: m } = periodLabelFor(now);
    return {
        monthLabel: `${MONTH_NAMES[m]} ${y}`,
        payYear: y,
        payMonth: m,
        monthlyBudget: 1069.65,
        weeklyBudget: 260,
        paydayKind: "last-working",
        paydayDay: 25,
        theme: "dark",
        lastMethod: "Amex",
        methods: DEFAULT_METHODS,
        categories: DEFAULT_CATEGORIES,
        categoryPrompt: true,
        descriptionPrompt: true,
        helpHintSeen: false,
        entries: [],
        pins: [],
        credits: [],
        moves: [],
        moveAccounts: DEFAULT_MOVE_ACCOUNTS,
        monthHistory: [],
        // One saved bank statement per payment method, so a card is uploaded once and re-reconciled
        // from a button rather than re-uploaded every time. See reconcile.js's packStatement.
        statements: [],
    };
}
// ─── State normalisation ──────────────────────────────────────────────────────
// Single source of truth for "a state object the render tree can safely consume". Two jobs:
//
//  1. Backfill fields for accounts created before those fields existed. Older accounts have no
//     `credits` key at all (not even an empty array), pre-icon accounts have categories without
//     an `icon`, and so on.
//  2. Act as a safety net against a reducer that forgets to carry a field forward. MONTH_ROLLOVER
//     did exactly that and dropped `categories`, which crashed the whole app on the first payday
//     after categories shipped — a render-phase throw with no error boundary takes down the tree.
//
// Applied on load AND to every reducer result, so a missing required field cannot survive a
// dispatch. Keep it cheap: it runs once per state-changing action.
function normalizeState(s) {
    const src = s || {};
    return {
        ...src,
        methods: (src.methods && src.methods.length) ? src.methods : DEFAULT_METHODS,
        // Ensure every category has an `icon` (accounts from the emoji-based build won't): reuse the
        // default id→icon map, else fall back to a generic tag.
        categories: (src.categories && src.categories.length)
            ? src.categories.map(c => c.icon ? c : { ...c, icon: DEFAULT_CATEGORY_ICON[c.id] || "tag" })
            : DEFAULT_CATEGORIES,
        categoryPrompt: src.categoryPrompt === undefined ? true : src.categoryPrompt,
        descriptionPrompt: src.descriptionPrompt === undefined ? true : src.descriptionPrompt,
        // `true` is the right default for a MISSING value here: defaultState() writes an explicit
        // `false` for genuinely new accounts, so undefined means an existing account — never re-show
        // the first-run tour to someone who has already dismissed it.
        helpHintSeen: src.helpHintSeen === undefined ? true : src.helpHintSeen,
        entries: src.entries || [],
        pins: src.pins || [],
        credits: src.credits || [],
        moves: src.moves || [],
        // A missing list means an account from before accounts for moves existed: it gets Trading 212.
        // An empty list is a choice (every one deleted) and is kept.
        moveAccounts: Array.isArray(src.moveAccounts) ? src.moveAccounts.map(normalizeMoveAccount) : DEFAULT_MOVE_ACCOUNTS,
        monthHistory: src.monthHistory || [],
        statements: src.statements || [],
    };
}
// ─── Reducer ──────────────────────────────────────────────────────────────────
// rawReducer holds the actual transitions; `reducer` wraps it so every result is normalised.
// The identity check matters: rawReducer's `default` returns the same object for an unknown
// action, and normalising it would mint a new one, re-rendering and re-firing the save effect.
function reducer(s, a) {
    const next = rawReducer(s, a);
    return next === s ? s : normalizeState(next);
}
// ─── Saved statements ─────────────────────────────────────────────────────────
// Keyed by payment method: a card has one current statement, and re-uploading updates it rather
// than accumulating copies. Stored packed (see reconcile.js) because the whole vault is
// re-encrypted on every state change.
const statementFor = (state, methodId) => (state.statements || []).find(st => st.method === methodId) || null;
// "26 Jul – 25 Aug" — what the statement covers, which is more use on a button than when it was
// uploaded. Falls back to the upload date for a statement with no readable rows.
function statementLabel(st) {
    if (!st)
        return "";
    const short = (key) => { const d = dayKeyToDate(key); return `${d.getDate()} ${MONTH_NAMES[d.getMonth()]}`; };
    if (st.from && st.to)
        return st.from === st.to ? short(st.to) : `${short(st.from)} – ${short(st.to)}`;
    return st.savedAt ? relativeTime(st.savedAt) : "";
}
// ─── Reconciliation: adapting app data to reconcile.js ────────────────────────
// reconcile.js is deliberately ignorant of the app's object shapes. These two helpers are the
// whole seam: one flattens what's logged into the small `candidate` shape the matcher compares
// against, the other turns a period into the plain day→week lookup it uses to place a date.
const REC = () => window.SpendReconcile;
// Every period the statement could touch: the live one first (so it wins any overlap), then each
// archived period, each rebuilt from its OWN payday rule and budget snapshot.
function reconcilePeriods(state) {
    const mk = (archiveIndex, d) => {
        const { start, end } = periodBounds(d.payYear, d.payMonth, d.paydayKind || "last-working", d.paydayDay);
        const weeks = buildWeeks(start, end);
        return {
            archiveIndex,
            label: d.monthLabel,
            data: d,
            weeks,
            // dayKeys mirrors exactly what weekIndexForDay reads (week.days), just serialised, so the
            // matcher and the app can never disagree about which week a day belongs to.
            weekKeys: weeks.map(w => ({ index: w.index, dayKeys: w.days.map(dayKey) })),
        };
    };
    const out = [mk(null, state)];
    (state.monthHistory || []).forEach((arc, i) => out.push(mk(i, arc)));
    return out;
}
// Flattens one period's logged items into candidates. Three shapes collapse here:
//   • a split becomes ONE candidate at the group total — it is one card transaction, and matching
//     either half against the statement would flag every split you have ever logged;
//   • a scheduled pin occurrence becomes a "pin" candidate carrying pinId + occKey, so its fixes
//     can route to the pin's override maps rather than to a row that doesn't exist in `entries`;
//   • a credit becomes a "credit" candidate, which only ever matches an incoming statement row.
function reconcileCandidates(period, methodId) {
    const d = period.data;
    const entries = d.entries || [];
    const pinEntries = expandScheduledPins(d.pins || [], period.weeks);
    const all = [...entries, ...pinEntries];
    const wanted = (m) => !methodId || m === methodId;
    const out = [];
    const seenSplit = new Set();
    const kp = "a" + (period.archiveIndex == null ? "live" : period.archiveIndex);
    for (const e of all) {
        if (!wanted(e.method))
            continue;
        if (e.pinned) {
            const recons = ((d.pins || []).find(p => p.id === e.pinId) || {}).recons || {};
            out.push({
                key: kp + ":pin:" + e.pinId + ":" + e.occKey, kind: "pin", direction: "debit",
                amount: e.amount, day: e.day || null, label: e.label || "", method: e.method,
                weekIndex: e.weekIndex, type: e.type, category: e.category,
                recon: recons[e.occKey] || null,
                ref: { archiveIndex: period.archiveIndex, pinId: e.pinId, occKey: e.occKey, entry: e },
            });
            continue;
        }
        if (e.splitGroupId) {
            if (seenSplit.has(e.splitGroupId))
                continue;
            seenSplit.add(e.splitGroupId);
            const group = all.filter(x => x.splitGroupId === e.splitGroupId);
            const your = group.find(x => x.type === "personal") || null;
            const their = group.find(x => x.type === "excluded") || null;
            out.push({
                key: kp + ":split:" + e.splitGroupId, kind: "split", direction: "debit",
                amount: Math.round(group.reduce((t, x) => t + (x.amount || 0), 0) * 100) / 100,
                // The fingerprint is kept on the personal half, which is the one every fix rewrites.
                day: e.day || null, label: e.label || "", method: e.method,
                weekIndex: e.weekIndex, type: "split", category: your ? your.category : undefined,
                recon: (your && your.recon) || (their && their.recon) || null,
                ref: { archiveIndex: period.archiveIndex, groupId: e.splitGroupId, your, their },
            });
            continue;
        }
        out.push({
            key: kp + ":entry:" + e.id, kind: "entry", direction: "debit",
            amount: e.amount, day: e.day || null, label: e.label || "", method: e.method,
            weekIndex: e.weekIndex, type: e.type, category: e.category,
            recon: e.recon || null, ref: { archiveIndex: period.archiveIndex, entry: e },
        });
    }
    for (const c of (d.credits || [])) {
        // Filtered by card exactly like a spend. A credit logged before credits carried a card has no
        // method, so it only appears under "All cards" — assigning it one from the editor brings it
        // back into that card's reconciliation.
        if (!wanted(c.method))
            continue;
        out.push({
            key: kp + ":credit:" + c.id, kind: "credit", direction: "credit",
            amount: c.amount, day: c.day || null, label: c.label || "", method: c.method || null,
            weekIndex: c.weekIndex, type: "credit",
            recon: c.recon || null, ref: { archiveIndex: period.archiveIndex, credit: c },
        });
    }
    return out;
}
// ─── Reconciliation ops ───────────────────────────────────────────────────────
// One reconciliation can produce dozens of fixes spread across the live period and several
// archived ones. These apply a single op to one collection; RECONCILE_APPLY below folds a whole
// batch of them into ONE state transition, because the save effect re-encrypts and rewrites the
// entire vault on every dispatch — thirty fixes applied one at a time is thirty encrypt cycles.
function applyReconEntryOp(list, op) {
    if (op.op === "add")
        return [op.entry, ...list];
    if (op.op === "del")
        return list.filter(e => e.id !== op.id);
    if (op.op === "upd")
        return list.map(e => e.id === op.entry.id ? op.entry : e);
    return list;
}
function applyReconCreditOp(list, op) {
    if (op.op === "add")
        return [op.credit, ...list];
    if (op.op === "del")
        return list.filter(c => c.id !== op.id);
    if (op.op === "upd")
        return list.map(c => c.id === op.credit.id ? op.credit : c);
    return list;
}
// Pin fixes never touch the recurring schedule — they write the same per-occurrence override maps
// the Week tab's skip/move already use, keyed by the week-independent occKey. "rate" is the one
// exception: it changes the pin's standing amount, which is what a genuine price rise means.
function applyReconPinOp(list, op) {
    return list.map(p => {
        if (p.id !== op.pinId)
            return p;
        if (op.op === "skip")
            return { ...p, skips: [...(p.skips || []), op.occKey] };
        if (op.op === "amount")
            return { ...p, amounts: { ...(p.amounts || {}), [op.occKey]: op.amount } };
        if (op.op === "rate")
            return { ...p, amount: op.amount };
        if (op.op === "recon")
            return { ...p, recons: { ...(p.recons || {}), [op.occKey]: op.recon } };
        if (op.op === "posted")
            return { ...p, posted: { ...(p.posted || {}), [op.occKey]: op.day } };
        return p;
    });
}
// ─── Posted dates ─────────────────────────────────────────────────────────────
// The day a spend actually reached the card, as the statement shows it — often a day or three
// after the day you logged it, because card payments sit as pending first. The logged day,
// and the period it was logged in, still decide where it counts; the posted day is kept alongside
// it (`postedOn` on an entry or credit, `posted[occKey]` on a pin) so the export can line spends up
// with statements exactly.
//
// Written when a statement is uploaded or reopened, and only for pairings the matcher is sure of:
// same amount to the penny, same day or within its few-day window. An "amounts don't match"
// pairing is a guess, and is left alone. It is inert — nothing in any total reads it — and it
// changes nothing you see, so recording it is not the app deciding anything about your money.
// Returns RECONCILE_APPLY ops, and none for an item already carrying that date.
function postedDateOps(matched) {
    const ops = [];
    (matched || []).forEach(m => {
        const day = m.row && m.row.date;
        const c = m.candidate;
        if (!day || !c || !c.ref)
            return;
        const ai = c.ref.archiveIndex;
        if (c.kind === "entry" && c.ref.entry && c.ref.entry.postedOn !== day) {
            ops.push({ archiveIndex: ai, kind: "entry", op: "upd", entry: { ...c.ref.entry, postedOn: day } });
        }
        else if (c.kind === "split") {
            [c.ref.your, c.ref.their].filter(e => e && e.postedOn !== day)
                .forEach(e => ops.push({ archiveIndex: ai, kind: "entry", op: "upd", entry: { ...e, postedOn: day } }));
        }
        else if (c.kind === "credit" && c.ref.credit && c.ref.credit.postedOn !== day) {
            ops.push({ archiveIndex: ai, kind: "credit", op: "upd", credit: { ...c.ref.credit, postedOn: day } });
        }
        else if (c.kind === "pin" && c.ref.entry && c.ref.entry.postedOn !== day) {
            ops.push({ archiveIndex: ai, kind: "pin", op: "posted", pinId: c.ref.pinId, occKey: c.ref.occKey, day });
        }
    });
    return ops;
}
// Did anything actually get recorded against this period? Decides whether a rollover archives it
// (see MONTH_ROLLOVER) — a period nobody touched is dropped rather than stored, so that returning
// after a long absence cannot bury real history under a run of empty months.
//
// Entries and credits are the obvious signal: they exist only because someone logged them.
//
// Pin overrides are the subtle one. A per-occurrence amount, skip, move, reorder or reconciliation
// stamp is just as much hand-entered fact as an entry — "rent was £950 that month" is exactly the
// kind of thing you would be furious to lose — so a period carrying one is worth keeping even with
// nothing else in it. They have to be matched BY DATE, though, not by mere presence: the override
// maps live on the pin, and pins ride forward through every rollover, so asking "does this pin have
// overrides at all" would answer yes forever after the first one and archive every empty month
// again. Only a key naming a day inside THIS period counts.
//
// The pin's own standing amount deliberately does not count. It is a setting, not a record: it
// carries forward untouched, is identical in every untracked period, and its cost stays fully
// reconstructible from the live pin afterwards.
function periodHasRecordedActivity(s) {
    if ((s.entries || []).length > 0)
        return true;
    if ((s.credits || []).length > 0)
        return true;
    if ((s.moves || []).length > 0)
        return true;
    const pins = s.pins || [];
    if (pins.length === 0)
        return false;
    const { start, end } = periodBounds(s.payYear, s.payMonth, s.paydayKind || "last-working", s.paydayDay);
    const daysInPeriod = new Set();
    for (let d = new Date(start); d <= end; d = addDays(d, 1))
        daysInPeriod.add(occKeyOf(d));
    return pins.some(p => [
        ...(p.skips || []),
        ...Object.keys(p.moves || {}),
        ...Object.keys(p.orders || {}),
        ...Object.keys(p.amounts || {}),
        ...Object.keys(p.recons || {}),
        ...Object.keys(p.posted || {}),
    ].some(k => daysInPeriod.has(k)));
}
function rawReducer(s, a) {
    switch (a.type) {
        case "ADD_ENTRY": return { ...s, entries: [a.entry, ...s.entries], lastMethod: (a.entry.type !== "credit" && a.entry.type !== "excluded" && a.entry.method) ? a.entry.method : s.lastMethod };
        case "DEL_ENTRY": return { ...s, entries: s.entries.filter(e => e.id !== a.id) };
        case "UPD_ENTRY": return { ...s, entries: s.entries.map(e => e.id === a.entry.id ? a.entry : e) };
        case "ADD_PIN": return { ...s, pins: [...s.pins, a.pin] };
        case "DEL_PIN": return { ...s, pins: s.pins.filter(p => p.id !== a.id) };
        case "UPD_PIN": return { ...s, pins: s.pins.map(p => p.id === a.pin.id ? a.pin : p) };
        case "ADD_CREDIT": return { ...s, credits: [a.credit, ...(s.credits || [])] };
        case "DEL_CREDIT": return { ...s, credits: (s.credits || []).filter(c => c.id !== a.id) };
        case "UPD_CREDIT": return { ...s, credits: (s.credits || []).map(c => c.id === a.credit.id ? a.credit : c) };
        case "SETTINGS": return { ...s, ...a.patch };
        case "MONTH_ROLLOVER": {
            // Snapshot budget figures as they stood this period, so looking back later
            // recalculates against what was actually true then, not today's settings.
            const archive = {
                monthLabel: s.monthLabel,
                payYear: s.payYear,
                payMonth: s.payMonth,
                entries: s.entries,
                pins: s.pins,
                credits: s.credits || [],
                moves: s.moves || [],
                monthlyBudget: s.monthlyBudget,
                weeklyBudget: s.weeklyBudget,
                paydayKind: s.paydayKind,
                paydayDay: s.paydayDay,
            };
            // A period nobody logged anything in is not archived at all. This matters because the
            // rollover effect catches up ONE month per dispatch: coming back after a long absence
            // rolls once per elapsed month, and each of those months would otherwise archive an
            // empty period. Twelve of them would push every real archive past the .slice(-12) and
            // silently destroy the history — a 13-month gap was enough to lose everything.
            //
            // periodHasRecordedActivity decides what counts as "touched" — see its own note for why a
            // standing pin does not, but a per-occurrence override on one does. A skipped period is
            // also correctly absent from the Savings total, which would otherwise credit
            // `budget − pins` as "saved" for a month nobody tracked.
            //
            // Nothing indexes monthHistory by calendar position — the period stepper, owedItems and
            // the EDIT_PAST_* cases all address it by array index — so a gap in the run of months is
            // safe. The 12-archive cap still trims genuinely old periods as it always did.
            const newHistory = periodHasRecordedActivity(s)
                ? [...(s.monthHistory || []), archive].slice(-12)
                : (s.monthHistory || []);
            // Spread `s` — do NOT hand-list the fields to carry over. This case previously built a
            // fresh object naming each passthrough, and silently dropped every field added to state
            // afterwards (categories, categoryPrompt, descriptionPrompt, helpHintSeen), which crashed
            // the app on the first payday after categories shipped. Anything not named below is meant
            // to survive a rollover untouched: budgets, payday rule, theme, methods, categories, the
            // prompt toggles, lastMethod, and pins (recurring by design). Entries and credits are
            // period-scoped, so the new period starts empty.
            return { ...s,
                payYear: a.newYear, payMonth: a.newMonth, monthLabel: a.newLabel,
                monthHistory: newHistory,
                entries: [], credits: [], moves: [] };
        }
        case "EDIT_PAST_ENTRY": {
            // Writes an entry change back into the archived period being viewed, not live state
            const newHistory = (s.monthHistory || []).map((arc, i) => {
                if (i !== a.archiveIndex)
                    return arc;
                if (a.op === "add")
                    return { ...arc, entries: [a.entry, ...arc.entries] };
                if (a.op === "del")
                    return { ...arc, entries: arc.entries.filter(e => e.id !== a.id) };
                if (a.op === "upd")
                    return { ...arc, entries: arc.entries.map(e => e.id === a.entry.id ? a.entry : e) };
                return arc;
            });
            return { ...s, monthHistory: newHistory };
        }
        case "MOVE": {
            // A move between your own accounts. archiveIndex null = the live period, a number = that
            // monthHistory slot. One case for all three ops: moves have no other writers.
            const apply = (list) => {
                const l = list || [];
                if (a.op === "add")
                    return [a.move, ...l];
                if (a.op === "del")
                    return l.filter(m => m.id !== a.id);
                if (a.op === "upd")
                    return l.map(m => m.id === a.move.id ? a.move : m);
                return l;
            };
            if (a.archiveIndex == null)
                return { ...s, moves: apply(s.moves) };
            return { ...s, monthHistory: (s.monthHistory || []).map((arc, i) => i === a.archiveIndex ? { ...arc, moves: apply(arc.moves) } : arc) };
        }
        case "EDIT_PAST_CREDIT": {
            const newHistory = (s.monthHistory || []).map((arc, i) => {
                if (i !== a.archiveIndex)
                    return arc;
                if (a.op === "add")
                    return { ...arc, credits: [a.credit, ...(arc.credits || [])] };
                if (a.op === "del")
                    return { ...arc, credits: (arc.credits || []).filter(c => c.id !== a.id) };
                if (a.op === "upd")
                    return { ...arc, credits: (arc.credits || []).map(c => c.id === a.credit.id ? a.credit : c) };
                return arc;
            });
            return { ...s, monthHistory: newHistory };
        }
        case "RECONCILE_APPLY": {
            // ops: [{ archiveIndex: null|number, kind: "entry"|"credit"|"pin", op, ...payload }]
            // archiveIndex null targets the live period; a number targets that monthHistory slot, the
            // same way EDIT_PAST_ENTRY does — the reconcile screen spans periods, so it can't rely on
            // App's viewingPast routers, which only ever know about one.
            const ops = a.ops || [];
            if (!ops.length)
                return s;
            let entries = s.entries, credits = s.credits || [], pins = s.pins || [];
            const history = s.monthHistory || [];
            const nextHistory = history.slice();
            let historyTouched = false;
            for (const op of ops) {
                if (op.archiveIndex == null) {
                    if (op.kind === "credit")
                        credits = applyReconCreditOp(credits, op);
                    else if (op.kind === "pin")
                        pins = applyReconPinOp(pins, op);
                    else
                        entries = applyReconEntryOp(entries, op);
                    continue;
                }
                const arc = nextHistory[op.archiveIndex];
                if (!arc)
                    continue; // history trimmed under us — drop the op rather than crash
                historyTouched = true;
                if (op.kind === "credit")
                    nextHistory[op.archiveIndex] = { ...arc, credits: applyReconCreditOp(arc.credits || [], op) };
                else if (op.kind === "pin")
                    nextHistory[op.archiveIndex] = { ...arc, pins: applyReconPinOp(arc.pins || [], op) };
                else
                    nextHistory[op.archiveIndex] = { ...arc, entries: applyReconEntryOp(arc.entries || [], op) };
            }
            return { ...s, entries, credits, pins, monthHistory: historyTouched ? nextHistory : history };
        }
        case "RESET": return { ...defaultState(), ...a.keep };
        // Wholesale replacement from an imported data export (see parseDataExport). Spreading
        // defaultState() first guarantees every key exists even for a hand-edited file, and `reducer`
        // normalises the result on the way out, so anything still missing is backfilled there.
        // `statements` are deliberately absent from the export — they're a bulky, re-uploadable,
        // device-local cache — so this device keeps its own rather than losing them to the import.
        case "REPLACE_STATE": return { ...defaultState(), ...a.state, statements: s.statements || [] };
        default: return s;
    }
}
// ─── Help content: plain-English explainers, shown in the Settings "How it works" card ──
// Ordered the way you meet the app: how the money is worked out, how you log it, how you review
// it, then what happens to your data. Keep this honest — it is the only documentation inside the
// app, and a topic describing a control that doesn't exist is worse than no topic at all.
const HELP_TOPICS = [
    ["The pay period", "SpendTracker follows your pay cycle, not the calendar month. A period runs from your last payday up to the day before your next one, and switches over automatically the moment payday arrives. Set your payday rule in Settings — last working day, last Friday, last calendar day, or a fixed date. The month label at the top names the period you're currently spending in. Bought something just before payday that was still pending, so it lands on the next bill? Log it in the new period with its real date: tap the day at the top of the ＋ sheet, then ‹ back past Week 1. You can go back two weeks, and it counts in Week 1."],
    ["Weekly budgets & rollover", "Your monthly budget is split into weekly allowances. If you go over in a week, the difference is spread across the days of every week you have left, so a single big week doesn't all land on the next one and a short week gives up proportionally less than a full one. Overspend in the final week has nowhere left to spread, so it just shows as over. Fixed costs come off the weekly rate first, which is what keeps the weeks adding up to the same pot your remaining figure is measured against. A gift works the other way: it's shared across the days from the week you log it to the end of the period, so every one of those weeks gets a bit more. Spend it all at once and that week shows as over, but the later weeks only go back to what they were."],
    ["The “per day” figures", "On the current week you'll see two per-day numbers: how much you can spend each remaining day to stay inside this week, and the same across the rest of the whole period. They turn red as they get tight."],
    ["Logging: cards & types", "Tap ＋ (or “Log spend”) to record spending. Pick the card, then a type — Personal counts against your budget, Work is reimbursable and kept separate, Credit is money coming in, and Split is for shared payments. A credit also asks what it was: Refund / repaid (the default) or Gift / windfall. Both add to your budget, except a payment you tick against your Owed list, which doesn't. A refund counts in the week you log it; a gift is shared across that week and the rest of the period. Money between your own accounts is a Move, not a credit. Amounts type in pence: the display fills from the right, so tapping 1-2-5-0 gives £12.50. You can log to any day of the period, not just today — the day picker sits above the keypad, and ‹ › step between weeks. Add a description if you want one, and you'll be asked for a category after saving. Tap any logged item to edit it. The ＋ button at the bottom-left logs to today from any tab."],
    ["Splitting a payment", "Choose Split, enter the full amount you paid, then enter just the part that isn't yours — a friend's share, or a work expense. Your share counts against your budget; the rest is set aside and doesn't. Both halves stay linked, so tapping either opens the whole split in one editor, and reconciliation treats it as the single card transaction it really was."],
    ["Spending categories", "Categories say what a spend was for — Groceries, Transport, and so on. Pick one when you log, or from the prompt straight after saving. Only personal spending carries a category, since that's what's being budgeted. In Edit mode on the week log you can categorise a run of spends at once. The Summary tab totals your spending by category, and you can tap into any of them. Make your own in Settings → Customisation: name, colour and icon, up to 24, drag to reorder. Each category also says whether it counts as Housing, Essentials or Discretionary — set once there, never asked when logging — and the spreadsheet export carries that on every row."],
    ["Pinned costs", "Pins are fixed, recurring costs — rent, subscriptions, a gym. They count against the period's budget automatically without logging them each time, and carry across periods. Give a pin a Daily, Weekly or Monthly frequency and it's dropped straight into the right day of the log, counting against that week; leave it as One-off and it's a flat cost for the whole period instead. Any single occurrence can be skipped, moved to another week, reordered, or given a different amount without disturbing the others — useful when one month's bill comes in higher. Mark a pin Work or Split to keep it out of your personal total. A new pin starts on a date you choose — that's its first payment, and it repeats on the same day after that — so it's never added to days already behind you. You can also give it an end date, after which it stops."],
    ["Editing and tidying a week", "Tap Edit on a week to select several items at once and delete them, move them to another week, or give them all a category. Outside Edit mode you can drag an item to reorder it, and dragging it across a day heading files it under that day. The card chips at the top filter the week down to one card. Deleted something by mistake? Undo appears straight after, and it puts back both halves of a split or a skipped pinned cost."],
    ["Owed", "Two kinds of spend leave your card without ever coming off your budget: the other half of a split, and work expenses. The Owed tab lists them so you can see what you are still owed, and tick each one off when you are paid back. Work expenses have a step in between: tap Claim (or Mark claimed… for a batch) when you submit the claim, so you can tell what is waiting on payroll from what you have not claimed yet. Ticking only records that it happened — your remaining figure will not move, because the money never came off it. If you'd rather log the payment as money in (say, to match a bank statement), tick what it pays back under “Is someone paying you back?” when you log it: those items are ticked off for you, and the payment doesn't add to your budget, since that money never came out of it. The amounts don't need to match, and a bill two people paid you back for can be ticked on both payments. Only the last 12 periods are kept, so anything outstanding for six or more is flagged."],
    ["Gross vs net", "Gross is what actually hit your cards — it's the figure your bank statement shows, because work expenses and the full amount of a split are charged in full and paid back separately. Net is the part that was genuinely yours, and that's what your budget measures. Work plus the not-yours half of splits makes up the reimbursable difference between them. Credits sit below that sum rather than inside it: money coming in isn't spending undone. The Summary tab shows all of it, and each line opens the transactions behind it."],
    ["Moving money between accounts", "Choose Move on the ＋ sheet to record money going between your own accounts — Lloyds to Trading 212, or Lloyds to Amex to clear the bill. Pick where it came from, where it went and what it's for (saving, rent, card bill, holiday, bonus, reserve). A move isn't spending and never touches your budget. Moves are listed on the Savings tab, where a move into an account set as Savings in Customisation counts as saved — next to the leftover budget, which is what you could have saved. They go into every export, so a month-end review can see what's set aside for what."],
    ["Trading 212 and other accounts for moves", "Some accounts hold money rather than pay for things — Trading 212, a savings pot. They live under Accounts for moves in Settings → Customisation, not with your payment types, so they only appear when you choose Move. Each gets a cash card on the Summary tab. Tap Update now and then to type in the cash balance (cash only, not investments): it's dated that day, and the date turns amber after two weeks. Under Held to come out, list money sitting there that isn't yours to keep, such as rent waiting to go out or last month's card bill. Untick a line once that money has gone out, and tick it again when it's back next month, so there's nothing to retype. The real cash buffer is the balance less everything still ticked. Logged moves don't change any of it: it's simply what you last entered."],
    ["Savings", "When a period ends, whatever budget you had left is banked on the Savings tab. The current period isn't counted until it finishes — so a brand-new month shows £0 saved until it rolls over — and the list shows each completed period's leftover, worked out against that period's own budget rather than today's."],
    ["The Summary tab", "The period at a glance: what's left, gross vs net, a per-card breakdown that matches each card's own statement, spending by category, a week-by-week breakdown you can tap to jump to, your largest spends (individually or added up by name), and how much of your spending came from pinned costs rather than logged ones. Almost everything on it opens the transactions behind it."],
    ["Checking against your statement", "The Summary tab has a ⇄ Reconcile button. Export the CSV from your bank or card provider, upload it there, and SpendTracker cross-references it with everything you've logged — across the current period and finished ones, since a card statement rarely lines up with a payday. When a spend matches the statement exactly, the date it reached your card is noted for the export — the day you logged it still decides which week and pay period it counts in. It separates what's on the statement but never logged, amounts that don't match, things you logged that aren't on the statement, and everything that lines up. Matching goes on date and amount, not on the name, because your note to yourself (“Lunch”) never matches what your bank writes. When you add a missing spend from the two weeks before a payday, you choose which of the two periods it counts in. Card payments, transfers and salary are recognised and skipped. Nothing is changed until you save it, the file never leaves your phone, and each card's statement is remembered so you don't re-upload it."],
    ["Going back to a past period", "The ◀ ▶ arrows beside the month name on the Week tab step back through finished periods, and Settings has a “Go back to…” button for the most recent one. Their figures reflect that period's own budget and payday rule, and any edits you make there apply only to it — your current period is left untouched."],
    ["Exporting your data", "Summary → ↗ Export gives you three things. The Report is the period written out in full — every spend by day, the gross/net split, categories, cards and what you're owed. The Spreadsheet is one row per transaction for Excel or Numbers — everything, or just the dates you choose (there are shortcuts for this period and the tax year) — with columns showing which pay period each one was logged in, the budget for that period and week, and the date it reached your card once a statement has matched it. The Report opens with this period's totals for a monthly review — housing, essentials, discretionary, card spend and money in — ready to copy across. The Data file is your whole account, and it's the one that imports back into SpendTracker (Settings → Import data) to rebuild everything: periods, pinned costs, categories, cards, budgets and settings. The data file is not encrypted, so anyone who opens it can read it — for a copy that's safe to store or send, use Export account instead."],
    ["Making it yours", "Settings → Customisation is where the app bends to you. Payment types are yours to name and colour — cards, cash, whatever you actually use, up to 12. Categories work the same way, with an icon each. And there's a light theme as well as the dark one. Anything currently in use is protected from deletion, so you can't strand a logged spend."],
    ["Your data & security", "Everything is encrypted on your device with your passphrase and never leaves your phone. Your recovery code is the only way back in if you forget the passphrase, so keep it somewhere safe. Face ID unlocks where supported, and the app locks itself again after a couple of minutes in the background."],
    ["Moving to another device", "Each browser keeps its own separate data — Safari, Chrome and the home-screen app each start fresh. There are two ways across. Export account gives you an encrypted backup: import it elsewhere and that device becomes the same account, unlocked with the same passphrase. The data file from Summary → Export carries the same information unencrypted, and Settings → Import data puts it into a device that already has its own passphrase set up. Either way, importing replaces what's on the receiving device."],
    ["Offline & updates", "Add SpendTracker to your home screen and it behaves like any other app, including with no signal — it keeps its own copy of itself to open from. Updates arrive on their own next time you open it with a connection. The build number at the very bottom of Settings tells you which version this device is actually running, which is the way to tell a stale copy from a current one."],
];
// Collapsible "How it works" card: an outer expand reveals a single-open topic accordion.
// `focus` flips true from the new-user hint's "Show me" → open the card + first topic and scroll to it.
function HelpCard({ focus }) {
    const [expanded, setExpanded] = useState(false);
    const [open, setOpen] = useState(null); // index of the open topic, or null
    const ref = useRef(null);
    useEffect(() => {
        if (focus) {
            setExpanded(true);
            setOpen(0);
            if (ref.current && ref.current.scrollIntoView)
                ref.current.scrollIntoView({ behavior: "smooth", block: "start" });
        }
    }, [focus]);
    return (React.createElement("div", { ref: ref, style: S.settingsCard },
        React.createElement("button", { style: { background: "none", border: "none", width: "100%", padding: 0, display: "flex", justifyContent: "space-between", alignItems: "center", cursor: "pointer" }, onClick: () => setExpanded(e => !e) },
            React.createElement("span", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.04em" } }, "How it works"),
            React.createElement("span", { style: { color: "var(--text-secondary)", fontSize: 12 } }, expanded ? "▾" : "▸")),
        expanded && (React.createElement("div", { style: { marginTop: 6 } }, HELP_TOPICS.map(([q, a], i) => (React.createElement("div", { key: i, style: { borderTop: i === 0 ? "none" : "1px solid var(--border)" } },
            React.createElement("button", { style: { background: "none", border: "none", width: "100%", padding: "10px 0", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, cursor: "pointer", textAlign: "left" }, onClick: () => setOpen(open === i ? null : i) },
                React.createElement("span", { style: { fontSize: 13, fontWeight: 600, color: "var(--text-body)" } }, q),
                React.createElement("span", { style: { color: "var(--text-muted)", fontSize: 12, flexShrink: 0 } }, open === i ? "▾" : "▸")),
            open === i && React.createElement("div", { style: { fontSize: 12, color: "var(--text-tertiary)", lineHeight: 1.6, padding: "0 0 12px" } }, a))))))));
}
// ─── App ──────────────────────────────────────────────────────────────────────
// Weekly budget rebalancing. weeklyBudget here is a per-7-day RATE for DISCRETIONARY spend — the
// monthly budget with flat fixed costs already taken off, divided by the weeks in the period (see
// computeBudgetSummary's spendableWeekly). Flat pins have no weekIndex, so they can never land in a
// week of their own; taking them off the rate first is what keeps the per-week budgets summing to
// the same pot "remaining" is measured against, instead of the two drifting apart by the whole
// fixed-cost total. Each week's base budget is that rate scaled by the week's own day count — the
// payday week and the final stub week are partial, and pro-rating this way avoids over-allocating
// the short weeks. A week's overspend — measured against its own (already-reduced) budget — is then
// spread across the DAYS of every week that comes after it, so every later week keeps the same
// reduced daily allowance (a short week gives up proportionally less than a full one) and going over
// isn't a cliff on the next week alone. This cascades: a later week's overspend spreads across the
// days still after it. The final week has nowhere left to spread to, so an overspend there just
// shows as "over" (the period's last absorber). Lapsed earlier weeks are never touched. Underspend
// does not roll forward (month-level "remaining" and the per-day-of-month figure already reflect it).
//
// A gift is the mirror image of an overspend: it raises its own week and every later one by the same
// amount per day. Spend the lot in the week it arrives and that week shows as over, but the overspend
// takes back exactly what the gift gave the later weeks, so they end up where they started.
function getRebalancedBudgets(weeks, entries, weeklyBudget, credits) {
    const N = weeks.length;
    const dailyRate = weeklyBudget / 7;
    const spend = weeks.map(w => {
        const gross = entries.filter(e => e.weekIndex === w.index && e.type === "personal").reduce((s, e) => s + e.amount, 0);
        const wCredits = weekCreditTotal((credits || []).filter(c => c.weekIndex === w.index));
        return gross - wCredits;
    });
    const daysFrom = (i) => weeks.slice(i).reduce((s, x) => s + x.days.length, 0);
    const raise = new Array(N).fill(0); // added to each week by gifts logged in it or earlier
    weeks.forEach((w, i) => {
        const gifts = budgetCreditTotal((credits || []).filter(c => isGift(c) && c.weekIndex === w.index));
        if (gifts > 0)
            for (let j = i; j < N; j++)
                raise[j] += gifts * (weeks[j].days.length / daysFrom(i));
    });
    const reduction = new Array(N).fill(0); // budget cut carried into each week from earlier overspends
    const budgets = {};
    weeks.forEach((w, i) => {
        const eff = Math.max(dailyRate * w.days.length + raise[i] - reduction[i], 0);
        budgets[w.index] = eff;
        const over = Math.max(spend[i] - eff, 0);
        const daysLeft = daysFrom(i + 1);
        if (over > 0 && daysLeft > 0) {
            for (let j = i + 1; j < N; j++)
                reduction[j] += over * (weeks[j].days.length / daysLeft);
        }
    });
    return budgets;
}
// ─── Savings: what one completed period had left over ─────────────────────────
// A period's leftover, computed exactly like the header's "remaining": its own monthlyBudget −
// personal spend (entries + pins) + credits. Scheduled pins are counted as their per-occurrence
// week entries (so a weekly pin counts once per week), matching how the live period and the week
// log count them, and the bounds use the payday rule the period was archived under rather than
// today's setting. Archives are never run through normalizeState — an older or imported one may
// omit a collection entirely — so all three are guarded.
//
// Top-level rather than inside the Savings tab because the export reports the same figure, and
// two copies of this arithmetic would drift.
function periodLeftover(m) {
    const { start, end } = periodBounds(m.payYear, m.payMonth, m.paydayKind || "last-working", m.paydayDay);
    const mWeeks = buildWeeks(start, end);
    const mEntries = m.entries || [];
    const mPins = m.pins || [];
    const pinEntries = expandScheduledPins(mPins, mWeeks);
    const spentEntries = [...mEntries, ...pinEntries].filter(e => e.type === "personal").reduce((s, e) => s + e.amount, 0);
    const spentPins = flatPinsForWeeks(mPins, mWeeks).filter(p => p.type !== "business" && p.type !== "excluded").reduce((s, p) => s + (p.amount || 0), 0);
    const credits = budgetCreditTotal(m.credits);
    return m.monthlyBudget - (spentEntries + spentPins) + credits;
}
// ─── Money owed back ──────────────────────────────────────────────────────────
// Two kinds of spend leave your card without ever reducing your budget: the "not yours" half of a
// split (`excluded`) and a work expense (`business`). That exclusion is correct — the money was
// never yours to spend — but it also meant the app forgot the debt existed. owedItems is the
// record: everything still owed to you, and everything already paid back.
//
// `settledOn` is a dayKey written on the entry when you tick it off, absent while outstanding. It
// is deliberately INERT: nothing in computeBudgetSummary, the rebalancer or the Savings tab reads
// it, so ticking an item off records a fact and moves no money. If it ever starts feeding a total,
// the split's own half would be double-counted and a work expense would invent budget from nothing.
//
// A claim outlives the period it was logged in, so this walks the live period AND every archive via
// reconcilePeriods. Scheduled pins are excluded by construction: reconcilePeriods reads raw
// `entries`, and pins live in their own collection until expandScheduledPins runs downstream.
function owedItems(state) {
    const periods = reconcilePeriods(state);
    // monthHistory runs oldest→newest and reconcilePeriods puts the live period first, so an
    // archive's own index already orders the past; the live period sorts after all of them.
    const archiveCount = (state.monthHistory || []).length;
    const rows = [];
    periods.forEach(p => {
        const live = p.archiveIndex === null;
        (p.data.entries || []).forEach(e => {
            if (e.type !== "business" && e.type !== "excluded")
                return;
            rows.push({
                entry: e,
                archiveIndex: p.archiveIndex,
                periodLabel: p.label,
                kind: e.type === "business" ? "work" : "split",
                settled: !!e.settledOn,
                // A work claim's middle stage: submitted to your employer, not yet paid. `claimedOn` is a
                // dayKey on the entry, inert like settledOn. Splits have no claim stage — a friend just pays.
                claimed: e.type === "business" && !!e.claimedOn,
                // How many periods back this was logged, for surfacing a claim going stale. Archives are
                // capped at 12 (see MONTH_ROLLOVER), so anything approaching that is close to being
                // trimmed away along with its period.
                periodsAgo: live ? 0 : archiveCount - p.archiveIndex,
                seq: live ? Number.MAX_SAFE_INTEGER : p.archiveIndex,
            });
        });
    });
    // Oldest first: the longest-outstanding item is the one most likely to have been forgotten.
    // Undated entries (logged before day-specific logging, or moved between weeks, which clears
    // `day`) sort to the end of their own period rather than being dropped.
    rows.sort((a, b) => a.seq - b.seq ||
        (a.entry.day || "9999-99-99").localeCompare(b.entry.day || "9999-99-99") ||
        (a.entry.order || 0) - (b.entry.order || 0));
    return rows;
}
// How stale an outstanding item is allowed to get before it is called out. Archives are trimmed at
// 12 periods, so flagging at 6 leaves half a year of warning before anything could be lost.
const OWED_STALE_PERIODS = 6;
// What linking credit `creditId` to the Owed entries in `repays` changes: each listed item not yet
// settled is ticked off on `day` and marked as settled by that credit; each item that credit had
// settled but is no longer listed is unticked — unless another credit in `others` still ticks it
// (a shared bill two people paid), in which case it stays paid and passes to that one. Items ticked
// by hand (no settledBy) or settled by a different credit are never touched. `others` is every
// credit in the account ({ id, day, repays }); this credit's own entry in it is ignored, since it
// may be the old version. Returns [{ row, next }] — the caller writes them.
function repaymentSyncUpdates(rows, creditId, repays, day, others) {
    const want = new Set(repays || []);
    const otherPayer = (itemId) => (others || []).find(c => c && c.id !== creditId && (c.repays || []).includes(itemId));
    const out = [];
    (rows || []).forEach(r => {
        const e = r.entry;
        if (want.has(e.id) && !e.settledOn)
            out.push({ row: r, next: { ...e, settledOn: day, settledBy: creditId } });
        else if (!want.has(e.id) && e.settledBy === creditId) {
            const o = otherPayer(e.id);
            if (o) {
                out.push({ row: r, next: { ...e, settledOn: o.day || e.settledOn, settledBy: o.id } });
                return;
            }
            const next = { ...e };
            delete next.settledOn;
            delete next.settledBy;
            out.push({ row: r, next });
        }
    });
    return out;
}
// Which Owed items the money-in sheet offers to tick, newest first: everything still outstanding,
// whatever this credit already ticks, and items another payment paid back within a month of `day`,
// so a bill two housemates paid you back for can be ticked on both payments.
function repayOptionsFor(rows, credit, day) {
    const mine = new Set((credit && credit.repays) || []);
    const near = (d) => !!(d && day) && Math.abs(dayKeyToDate(d) - dayKeyToDate(day)) <= REPAY_SHARED_WINDOW_DAYS * 86400000;
    return (rows || [])
        .filter(r => !r.settled || mine.has(r.entry.id) || (credit && r.entry.settledBy === credit.id) || (!!r.entry.settledBy && near(r.entry.settledOn)))
        .sort((a, b) => ((b.entry.day || "") < (a.entry.day || "") ? -1 : (b.entry.day || "") > (a.entry.day || "") ? 1 : 0));
}
// Every credit in the account, live period and archives, for working out who else paid an item.
const allCredits = (state) => [...((state && state.credits) || []),
    ...((state && state.monthHistory) || []).flatMap(m => m.credits || [])];
function owedTotals(rows) {
    const out = rows.filter(r => !r.settled);
    const sum = (k) => out.filter(r => r.kind === k).reduce((s, r) => s + (r.entry.amount || 0), 0);
    return { outstanding: out.length, split: sum("split"), work: sum("work"),
        claimed: out.filter(r => r.claimed).reduce((s, r) => s + (r.entry.amount || 0), 0),
        total: out.reduce((s, r) => s + (r.entry.amount || 0), 0),
        stale: out.filter(r => r.periodsAgo >= OWED_STALE_PERIODS).length };
}
// The month's headline figure — the magnitude, the word that gives it its sense, and its colour,
// returned together so the three can never disagree. "-£70.00 left" was true but read awkwardly;
// "£70.00 over" says the same thing in the way you'd say it out loud, and WeekPanel's budget bar
// already words an overspend exactly this way.
// The value is rounded to pence BEFORE the word and the colour are picked: a rounding crumb of
// -0.004 formats as "£0.00", and £0.00 has to read "left", never "over" in red.
function remainingDisplay(remaining, monthlyBudget) {
    const pence = Math.round(remaining * 100);
    const over = pence < 0;
    return {
        over,
        figure: fmtAbs(pence / 100),
        label: over ? "over" : "left",
        color: over ? "#ef4444" : remaining < monthlyBudget * 0.15 ? "#f97316" : "#22c55e",
    };
}
// The period's money figures, from effectiveData alone so they reflect whichever period is being
// viewed. Pure and at module scope deliberately: this is the arithmetic behind the header and both
// per-day cards, and it needs to be reachable from the tests rather than trapped in the component.
// `remaining` and `dailyFromMonth` are NOT clamped — once you're over budget they go negative, and
// they have to stay negative all the way to the screen. A daysLeftInMonth of 0 (a past period, which
// has no "days left") yields 0 rather than dividing by it.
function computeBudgetSummary(effectiveData, weeksInPeriod, daysLeftInMonth) {
    const personalEntries = effectiveData.entries.filter(e => e.type === "personal");
    const businessEntries = effectiveData.entries.filter(e => e.type === "business");
    const totalPinned = effectiveData.pins.filter(p => p.type !== "business" && p.type !== "excluded").reduce((s, p) => s + (p.amount || 0), 0);
    const totalEntries = personalEntries.reduce((s, e) => s + e.amount, 0);
    const totalSpent = totalPinned + totalEntries;
    const totalCredits = budgetCreditTotal(effectiveData.credits);
    const remaining = effectiveData.monthlyBudget - totalSpent + totalCredits;
    const spendableWeekly = effectiveData.weeklyBudget - (weeksInPeriod > 0 ? totalPinned / weeksInPeriod : 0);
    const dailyFromMonth = daysLeftInMonth > 0 ? remaining / daysLeftInMonth : 0;
    return { personalEntries, businessEntries, totalPinned, totalEntries, totalSpent, totalCredits,
        remaining, spendableWeekly, dailyFromMonth };
}
// The period's gross/net waterfall and its per-category split. Expects `data` with scheduled pins
// ALREADY expanded into entries (App's effectiveData), so a scheduled cost is counted once, as the
// entry it became. Lifted out of SummaryView so the Summary tab and the export build these figures
// from one place — a second copy would drift the moment either changed — and so the invariants
// below are reachable from the tests.
//
// The invariants, which nothing may add a term to:
//   Business + Split = Reimbursable, and Gross − Reimbursable = Net.
// Credits are money IN, not spending undone: they belong below the waterfall's total, not inside
// it. Putting a "+ credits" row above the Net rule makes the card read "170 − 0 + 40 = 170".
//
// methods/categories are the account-level lists; an archived period doesn't carry its own, so
// they're passed in (falling back to the module-level views for live-period callers).
function computeSummaryTotals(data, methods, categories) {
    const ms = (methods && methods.length) ? methods : METHODS;
    const cs = (categories && categories.length) ? categories : CATEGORIES;
    const catById = Object.fromEntries(cs.map(c => [c.id, c]));
    const entries = data.entries || [];
    const pins = data.pins || [];
    // Gross (as charged) per card = everything that hit each card — all entries + all pins. This
    // matches the card's own statement (Amex app etc.), since work and full split amounts are
    // charged in full and reimbursed separately. Credits live in their own array, so they're
    // naturally excluded.
    const grossByMethod = {};
    ms.forEach(m => {
        grossByMethod[m.id] = entries.filter(e => e.method === m.id).reduce((s, e) => s + e.amount, 0)
            + pins.filter(p => p.method === m.id).reduce((s, p) => s + (p.amount || 0), 0);
    });
    const grossSpend = ms.reduce((s, m) => s + grossByMethod[m.id], 0);
    // Net per card — the personal share of each card's charges, i.e. what actually came off the
    // budget. Same basis as the Summary's methodTotals; built here so the export doesn't need a
    // third copy of it.
    const netByMethod = {};
    ms.forEach(m => {
        netByMethod[m.id] = entries.filter(e => e.method === m.id && e.type === "personal").reduce((s, e) => s + e.amount, 0)
            + pins.filter(p => p.method === m.id && p.type !== "business" && p.type !== "excluded").reduce((s, p) => s + (p.amount || 0), 0);
    });
    const businessTotal = entries.filter(e => e.type === "business").reduce((s, e) => s + e.amount, 0)
        + pins.filter(p => p.type === "business").reduce((s, p) => s + (p.amount || 0), 0);
    // Net is personal spend; reimbursable is DEFINED as the remainder, which is what makes
    // grossSpend - reimbursableTotal === netTotal hold exactly rather than approximately.
    const netTotal = entries.filter(e => e.type === "personal").reduce((s, e) => s + e.amount, 0)
        + pins.filter(p => p.type !== "business" && p.type !== "excluded").reduce((s, p) => s + (p.amount || 0), 0);
    const reimbursableTotal = grossSpend - netTotal; // business + split (entries + pins)
    const splitTotal = reimbursableTotal - businessTotal; // excluded entries + any "split" pins
    // Net personal spend per category (entries + pins, mirroring grossByMethod's inclusion of pins).
    // Only personal items ever carry a category. A dangling id (category deleted after logging —
    // possible via pins, whose references don't lock a category in Settings) folds into
    // Uncategorised, matching how CATEGORY_BY_ID misses render everywhere else.
    const byCategory = {};
    let uncategorisedTotal = 0;
    const addCat = (id, amt) => {
        if (id && catById[id])
            byCategory[id] = (byCategory[id] || 0) + amt;
        else
            uncategorisedTotal += amt;
    };
    entries.filter(e => e.type === "personal").forEach(e => addCat(e.category, e.amount));
    pins.filter(p => p.type !== "business" && p.type !== "excluded").forEach(p => addCat(p.category, p.amount || 0));
    const categoryRows = [
        ...cs.map(c => ({ cat: c, total: byCategory[c.id] || 0 })),
        { cat: null, total: uncategorisedTotal }, // null = Uncategorised
    ].filter(r => r.total > 0).sort((a, b) => b.total - a.total);
    // totalCredits is what adds to the budget; otherMoneyIn is income/transfers, shown but not counted.
    const totalCredits = budgetCreditTotal(data.credits);
    // Everything that came in but doesn't add to the budget: income, transfers, and the part of a
    // credit that paid back an Owed item.
    const otherMoneyIn = (data.credits || []).reduce((s, c) => s + ((c.amount || 0) - creditBudgetAmount(c)), 0);
    return { grossByMethod, netByMethod, grossSpend, businessTotal, reimbursableTotal, splitTotal, netTotal,
        byCategory, uncategorisedTotal, categoryRows, totalCredits, otherMoneyIn };
}
function App() {
    var _a;
    const [state, dispatch] = useReducer(reducer, null, () => normalizeState(load() || defaultState()));
    // Refresh the module-level method views from state before any child renders (see Constants).
    // Fall back rather than dereference state directly: this block runs on every render before any
    // child, so a throw here unmounts the entire tree. normalizeState should already guarantee both
    // arrays, but this is the last line of defence for anything that bypasses the reducer — a
    // hand-patched vault, a malformed imported backup, or a future code path that sets state directly.
    METHODS = (state.methods && state.methods.length) ? state.methods : DEFAULT_METHODS;
    CATEGORIES = (state.categories && state.categories.length) ? state.categories : DEFAULT_CATEGORIES;
    METHOD_COLOR = Object.fromEntries(METHODS.map(m => [m.id, m.color]));
    METHOD_NAME = Object.fromEntries(METHODS.map(m => [m.id, m.name]));
    MOVE_ACCOUNTS = state.moveAccounts || [];
    ACCOUNT_NAME = Object.fromEntries(moveAccountList(state).map(m => [m.id, m.name]));
    CATEGORY_BY_ID = Object.fromEntries(CATEGORIES.map(c => [c.id, c]));
    const [tab, setTab] = useState("week");
    const [owedCutoff, setOwedCutoff] = useState(null); // dayKey while the "mark … up to" picker is open
    const [owedCutoffMode, setOwedCutoffMode] = useState("paid"); // which batch the picker applies: "paid" | "claimed"
    const [showSettledOwed, setShowSettledOwed] = useState(false);
    const [activeWeek, setActiveWeek] = useState(1);
    const [showEntryFor, setShowEntryFor] = useState(null);
    const [editTarget, setEditTarget] = useState(null); // { kind:"entry"|"credit", data, weekIndex } being edited, or null
    const [showAddPin, setShowAddPin] = useState(false);
    const [editPin, setEditPin] = useState(null);
    const [showExport, setShowExport] = useState(false);
    const [showBackup, setShowBackup] = useState(false); // export-account modal
    const [showImportAcct, setShowImportAcct] = useState(false); // import-account modal
    const [showImportData, setShowImportData] = useState(false); // import-data modal (the readable export, not the vault)
    // "Last backed up" readout for Settings — refreshed when the export modal closes, since
    // crypto.js has already written LAST_BACKUP_KEY by then (it happens as part of the export).
    const [lastBackup, setLastBackup] = useState(() => { try {
        return localStorage.getItem(LAST_BACKUP_KEY);
    }
    catch {
        return null;
    } });
    const [confirmWipe, setConfirmWipe] = useState(false); // two-step guard on the "erase all data" button
    const [showCustomise, setShowCustomise] = useState(false); // appearance / payment types / categories modal
    const [showReconcile, setShowReconcile] = useState(false); // bank-statement reconciliation modal
    const [reconcileWith, setReconcileWith] = useState(null); // a saved statement's method id, to open straight into it
    // When the spend sheet is opened FROM reconciliation it may be editing something in a finished
    // period, which the viewingPast routers below can't express — they only know about the one
    // period being viewed. This carries that period explicitly; undefined means "not from there".
    const [reconTarget, setReconTarget] = useState(undefined);
    const [entryPrefill, setEntryPrefill] = useState(null);
    // The most recently deleted entry/credit (or split pair), kept verbatim so Undo can restore it
    // exactly. Global (not per-week/tab) and not persisted — survives navigation, clears on reload.
    const [lastDeleted, setLastDeleted] = useState(null); // {kind:"entry",entry} | {kind:"credit",credit} | {kind:"split",your,their} | {kind:"pin",pin} | {kind:"pinSkip",pinId,occKey}
    const [helpNonce, setHelpNonce] = useState(0); // bumped by the help button / new-user hint; each bump re-opens & scrolls to Settings' "How it works" card
    const [viewingPastIndex, setViewingPastIndex] = useState(null); // index into state.monthHistory, or null for live
    // If history trims (caps at 12 months) while a past period is being viewed, the index
    // it pointed at could now be stale — fall back to live rather than show the wrong period.
    useEffect(() => {
        if (viewingPastIndex !== null && (!state.monthHistory || viewingPastIndex >= state.monthHistory.length)) {
            setViewingPastIndex(null);
        }
    }, [state.monthHistory]);
    // When viewing a past period, every figure in the app should reflect that period's
    // own data and budget settings — not today's live state. effectiveData stands in for
    // state everywhere below, so none of the existing derivation logic needs to know
    // whether it's looking at the live month or an archived one.
    const viewingPast = viewingPastIndex !== null && state.monthHistory && state.monthHistory[viewingPastIndex];
    const periodData = viewingPast || state;
    // Auto-switch month — a period labelled X starts on (X-1)'s payday and runs up to (not
    // including) X's own payday, since X's payday is what pays you for the work X represents
    // and is the moment you clear last period's card debt. So the switch to X+1 fires the
    // instant today reaches X's payday — payday itself is day one of the next period, not
    // the last day of the current one.
    useEffect(() => {
        const checkMonth = () => {
            const now = londonNow();
            now.setHours(0, 0, 0, 0);
            const thisLabelPayday = paydayFor(state.payYear, state.payMonth, state.paydayKind || "last-working", state.paydayDay);
            if (now >= thisLabelPayday) {
                const nextMonth = state.payMonth + 1 > 11 ? 0 : state.payMonth + 1;
                const nextYear = state.payMonth + 1 > 11 ? state.payYear + 1 : state.payYear;
                const label = MONTH_NAMES[nextMonth] + " " + nextYear;
                dispatch({ type: "MONTH_ROLLOVER", newYear: nextYear, newMonth: nextMonth, newLabel: label });
            }
        };
        checkMonth();
        const interval = setInterval(checkMonth, 60000);
        return () => clearInterval(interval);
    }, [state.payYear, state.payMonth, state.paydayKind, state.paydayDay]);
    useEffect(() => { save(state); }, [state]);
    // Applies the chosen theme to the whole document (the CSS variables driving every neutral
    // colour live on :root, so this is the only DOM touch light mode needs) and tints the
    // browser chrome to match. Runs post-unlock only — the lock screen and onboarding, which
    // can't read encrypted state, stay on the dark theme they've always used.
    useEffect(() => {
        const theme = state.theme === "light" ? "light" : "dark";
        document.documentElement.dataset.theme = theme;
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta)
            meta.content = theme === "light" ? "#f5efdf" : "#030712";
    }, [state.theme]);
    // Build calendar from payday — uses the viewed period's own pay dates and payday rule
    // when looking at the past, not today's live settings.
    //
    // Period labelling: a period is named for the month its payday is paying you for. Since
    // you get paid near the end of a month for that month's work (per the payday rule), and that payday
    // is when last month's card debt gets cleared and a fresh accounting period begins, the
    // period labelled "July" starts on JUNE's payday and runs up to (not including) JULY's
    // payday. payYear/payMonth store the label (X); periodStart/periodEnd are derived from it.
    const { payYear: y, payMonth: m } = periodData;
    const { start: periodStart, end: periodEnd } = periodBounds(y, m, periodData.paydayKind || "last-working", periodData.paydayDay);
    // Fractional weeks in this pay period, so Settings can convert monthly <-> weekly
    // the same way first-run setup does (crypto.js uses the identical days/7 basis).
    const periodDays = Math.round((periodEnd - periodStart) / 86400000) + 1;
    const weeksInPeriod = periodDays / 7;
    const weeks = buildWeeks(periodStart, periodEnd);
    // Scheduled pins are expanded into read-only virtual entries and folded into the derived data
    // layer, so every downstream figure (week panels, totals, summary, export) treats them as
    // entries — counting against the week they land in — while they're dropped from the flat pin
    // total to avoid double-counting. Non-scheduled pins keep the flat whole-period behaviour.
    // effectiveData keeps its name so all derivations below read the augmented data unchanged.
    // periodData is either live state (normalised) or an archived month, which stores a smaller
    // shape and never gets normalizeState applied. Guard all three collections here so every
    // downstream consumer of effectiveData — including SummaryView, which is handed it wholesale —
    // can treat them as always present regardless of how old the archive is.
    const periodEntries = periodData.entries || [];
    const periodPins = periodData.pins || [];
    const pinEntries = expandScheduledPins(periodPins, weeks);
    const effectiveData = {
        ...periodData,
        entries: [...periodEntries, ...pinEntries],
        pins: flatPinsForWeeks(periodPins, weeks),
        credits: periodData.credits || [],
    };
    useEffect(() => {
        const idx = todayWeekIndex(weeks);
        setActiveWeek(idx);
    }, [state.payMonth, state.payYear, viewingPastIndex]);
    // Daily budgets — only meaningful for the live period; a past period has no "days left".
    // currentWeekObj is explicitly null while viewing the past so every figure below that
    // depends on it (already all guarded by `currentWeekObj ? ... : ...`) automatically and
    // correctly goes inert, rather than comparing today's real date against an archived
    // period's date range (which would rarely match and would be meaningless if it did).
    const todayDate = (() => { const d = londonNow(); d.setHours(0, 0, 0, 0); return d; })();
    const normDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
    const currentWeekObj = viewingPast ? null : (weeks.find(w => todayDate >= normDay(w.start) && todayDate <= normDay(w.end)) || weeks[0]);
    const daysLeftInWeek = currentWeekObj ? currentWeekObj.days.filter(d => normDay(d) >= todayDate).length : 1;
    const daysLeftInMonth = viewingPast ? 0 : (() => { let c = new Date(todayDate), count = 0; while (normDay(c) <= normDay(periodEnd)) {
        count++;
        c = addDays(c, 1);
    } return Math.max(count, 1); })();
    // Derived figures — all from effectiveData, so these reflect whichever period is being viewed
    const { personalEntries, totalPinned, totalEntries, totalSpent, totalCredits, remaining, spendableWeekly, dailyFromMonth } = computeBudgetSummary(effectiveData, weeksInPeriod, daysLeftInMonth);
    const byMethod = (entries, pins) => {
        const res = {};
        METHODS.forEach(m => {
            res[m.id] = entries.filter(e => e.method === m.id).reduce((s, e) => s + e.amount, 0) +
                pins.filter(p => p.method === m.id).reduce((s, p) => s + (p.amount || 0), 0);
        });
        return res;
    };
    const methodTotals = byMethod(personalEntries, effectiveData.pins.filter(p => p.type !== "business" && p.type !== "excluded"));
    const rebalancedBudgets = getRebalancedBudgets(weeks, effectiveData.entries, spendableWeekly, effectiveData.credits);
    const currentWeekBudget = currentWeekObj ? ((_a = rebalancedBudgets[currentWeekObj.index]) !== null && _a !== void 0 ? _a : spendableWeekly) : spendableWeekly;
    const currentWeekSpent = currentWeekObj ? effectiveData.entries.filter(e => e.weekIndex === currentWeekObj.index && e.type === "personal").reduce((s, e) => s + e.amount, 0) : 0;
    const currentWeekCredits = currentWeekObj ? weekCreditTotal((effectiveData.credits || []).filter(c => c.weekIndex === currentWeekObj.index)) : 0;
    // Deliberately unclamped, to match the month figure: once you're over, both per-day cards go
    // negative together. Flooring one at zero while the other ran negative made the pair disagree
    // exactly when the overspend mattered most.
    const weekRemaining = currentWeekBudget - currentWeekSpent + currentWeekCredits;
    const dailyFromWeek = daysLeftInWeek > 0 ? weekRemaining / daysLeftInWeek : 0;
    const remainDisplay = remainingDisplay(remaining, effectiveData.monthlyBudget);
    // Index of the archive currently being viewed (last entry in history is the most recent past period)
    const mostRecentArchiveIndex = (state.monthHistory && state.monthHistory.length > 0) ? state.monthHistory.length - 1 : null;
    // Mutation routers: while viewing a past period, edits write back into that archive slot
    // rather than live state. Everything else in the app calls these instead of dispatch directly,
    // so WeekPanel, PinCard, etc. don't need to know which mode they're in.
    // The period a spend sheet opened from the statement screen writes to, whose weeks it has to use:
    // that screen reaches every period, and the one on show behind it is often a different one.
    const reconPeriod = reconTarget !== undefined ? reconcilePeriods(state).find(p => p.archiveIndex === reconTarget) : null;
    const reconOp = (kind, op, payload) => dispatch({ type: "RECONCILE_APPLY", ops: [{ archiveIndex: reconTarget, kind, op, ...payload }] });
    // Money owed back. Deliberately NOT routed through addEntry/delEntry below: those decide where
    // to write from `viewingPast`, i.e. the period currently on screen, whereas the Owed tab lists
    // every period at once while viewingPast is false. Routing a settlement through them would write
    // it into the live period no matter which period the item actually belongs to.
    const owedRows = owedItems(state);
    const owed = owedTotals(owedRows);
    function writeOwedEntry(row, next) {
        if (row.archiveIndex === null)
            dispatch({ type: "UPD_ENTRY", entry: next });
        else
            dispatch({ type: "EDIT_PAST_ENTRY", op: "upd", archiveIndex: row.archiveIndex, entry: next });
    }
    function setOwedSettled(row, on) {
        const next = { ...row.entry };
        // Ticking by hand breaks any link to the credit that paid it: the tick is now the record.
        delete next.settledBy;
        if (on)
            next.settledOn = dayKey(londonNow());
        else
            delete next.settledOn;
        writeOwedEntry(row, next);
    }
    // A credit linked to Owed items (see creditBudgetAmount) ticks them off as paid back on the
    // credit's own day, and unticks them again if the link is removed or the credit deleted.
    function syncRepayments(creditId, repays, day) {
        repaymentSyncUpdates(owedRows, creditId, repays, day || dayKey(londonNow()), allCredits(state)).forEach(u => writeOwedEntry(u.row, u.next));
    }
    // Claims are repaid in batches — a friend clearing a run of dinners, a work claim paid in one
    // go — so settling one row at a time is the tedious path, not the main one.
    function settleOwedUpTo(cutoff) {
        owedRows.filter(r => !r.settled && r.entry.day && r.entry.day <= cutoff)
            .forEach(r => setOwedSettled(r, true));
    }
    // Same routing as setOwedSettled, for the claim stage. Work expenses only.
    function setOwedClaimed(row, on) {
        if (row.kind !== "work")
            return;
        const next = { ...row.entry };
        if (on)
            next.claimedOn = dayKey(londonNow());
        else
            delete next.claimedOn;
        if (row.archiveIndex === null)
            dispatch({ type: "UPD_ENTRY", entry: next });
        else
            dispatch({ type: "EDIT_PAST_ENTRY", op: "upd", archiveIndex: row.archiveIndex, entry: next });
    }
    // A real expense claim covers everything up to a date, so this is the usual path.
    function claimOwedUpTo(cutoff) {
        owedRows.filter(r => r.kind === "work" && !r.settled && !r.claimed && r.entry.day && r.entry.day <= cutoff)
            .forEach(r => setOwedClaimed(r, true));
    }
    // Install a parsed data export over this device's data (see ImportDataModal). Deliberately NOT
    // a page reload the way importing an *account* is: that swaps the vault record on disk, whereas
    // this is an ordinary dispatch, and the save effect below re-encrypts it like any other change.
    // Reloading would race that queued write. Resetting the view state instead is enough — every
    // derived figure rebuilds from the new state on the next render — and it also gets us off a past
    // period, which the imported account may well not have.
    function importData(data) {
        dispatch({ type: "REPLACE_STATE", state: data });
        setViewingPastIndex(null);
        setActiveWeek(1);
        setTab("week");
        setShowImportData(false);
    }
    function addEntry(entry) {
        if (reconTarget !== undefined)
            return reconOp("entry", "add", { entry });
        if (viewingPast)
            dispatch({ type: "EDIT_PAST_ENTRY", op: "add", archiveIndex: viewingPastIndex, entry });
        else
            dispatch({ type: "ADD_ENTRY", entry });
    }
    function delEntry(id) {
        if (reconTarget !== undefined)
            return reconOp("entry", "del", { id });
        if (viewingPast)
            dispatch({ type: "EDIT_PAST_ENTRY", op: "del", archiveIndex: viewingPastIndex, id });
        else
            dispatch({ type: "DEL_ENTRY", id });
    }
    // Moves write to the period on screen (or the one the reconcile sheet targets), like a spend.
    const movePeriod = () => reconTarget !== undefined ? reconTarget : (viewingPast ? viewingPastIndex : null);
    function addMove(move) { dispatch({ type: "MOVE", op: "add", archiveIndex: movePeriod(), move }); }
    function delMove(id) { dispatch({ type: "MOVE", op: "del", archiveIndex: viewingPast ? viewingPastIndex : null, id }); }
    function addCredit(credit) {
        if (credit.repays && credit.repays.length)
            syncRepayments(credit.id, credit.repays, credit.day);
        if (reconTarget !== undefined)
            return reconOp("credit", "add", { credit });
        if (viewingPast)
            dispatch({ type: "EDIT_PAST_CREDIT", op: "add", archiveIndex: viewingPastIndex, credit });
        else
            dispatch({ type: "ADD_CREDIT", credit });
    }
    function delCredit(id) {
        syncRepayments(id, [], null);
        if (reconTarget !== undefined)
            return reconOp("credit", "del", { id });
        if (viewingPast)
            dispatch({ type: "EDIT_PAST_CREDIT", op: "del", archiveIndex: viewingPastIndex, id });
        else
            dispatch({ type: "DEL_CREDIT", id });
    }
    function updEntry(entry) {
        if (reconTarget !== undefined)
            return reconOp("entry", "upd", { entry });
        if (viewingPast)
            dispatch({ type: "EDIT_PAST_ENTRY", op: "upd", archiveIndex: viewingPastIndex, entry });
        else
            dispatch({ type: "UPD_ENTRY", entry });
    }
    function updCredit(credit) {
        syncRepayments(credit.id, credit.repays || [], credit.day);
        if (reconTarget !== undefined)
            return reconOp("credit", "upd", { credit });
        if (viewingPast)
            dispatch({ type: "EDIT_PAST_CREDIT", op: "upd", archiveIndex: viewingPastIndex, credit });
        else
            dispatch({ type: "UPD_CREDIT", credit });
    }
    // Opens the edit sheet for a tapped entry. A split (any half) opens the *whole* group in one
    // unified editor — collecting both halves by splitGroupId — so its description, category, payment
    // type and amounts are edited in a single place. Non-split entries edit as themselves. Used by
    // both the week list and the Summary → By Category drill-down.
    function openEditEntry(entry) {
        if (entry.splitGroupId) {
            const group = effectiveData.entries.filter(e => e.splitGroupId === entry.splitGroupId);
            setEditTarget({ kind: "split", weekIndex: entry.weekIndex, data: {
                    groupId: entry.splitGroupId,
                    your: group.find(e => e.type === "personal") || null,
                    their: group.find(e => e.type === "excluded") || null,
                } });
        }
        else {
            setEditTarget({ kind: "entry", data: entry, weekIndex: entry.weekIndex });
        }
    }
    // Opens the edit sheet for a tapped credit. Used by both the week list and the Summary →
    // Gross vs net → Credits drill-down.
    function openEditCredit(credit) {
        setEditTarget({ kind: "credit", data: credit, weekIndex: credit.weekIndex });
    }
    // Per-occurrence overrides for a scheduled pin, stored on the pin itself so the recurring pattern
    // is untouched: `skips` (occurrences to omit), `moves` (occKey → week), `orders` (occKey → order).
    // Keyed by a week-independent occKey (see occKeyOf/expandScheduledPins), so a move/skip only ever
    // affects this cycle's dated occurrence. Live period only — pins are read-only while viewing past.
    const patchPin = (pinId, fn) => {
        const p = state.pins.find(x => x.id === pinId);
        if (p)
            dispatch({ type: "UPD_PIN", pin: fn(p) });
    };
    const skipPinOccurrence = (pinId, occKey) => patchPin(pinId, p => ({ ...p, skips: [...(p.skips || []), occKey] }));
    const unskipPinOccurrence = (pinId, occKey) => patchPin(pinId, p => ({ ...p, skips: (p.skips || []).filter(k => k !== occKey) }));
    const movePinOccurrence = (pinId, occKey, weekIndex) => patchPin(pinId, p => ({ ...p, moves: { ...(p.moves || {}), [occKey]: weekIndex } }));
    const reorderPinOccurrence = (pinId, occKey, order) => patchPin(pinId, p => ({ ...p, orders: { ...(p.orders || {}), [occKey]: order } }));
    // Restores the most recently deleted entry/credit/pin (or split pair, or a skipped pin occurrence)
    // verbatim — same id/order/weekIndex, so it reappears where it was. Global, not per-week, so it
    // survives switching tabs/weeks; plain useState (not persisted `state`) so it clears on reload.
    function undoLastDeleted() {
        if (!lastDeleted)
            return;
        if (lastDeleted.kind === "entry")
            addEntry(lastDeleted.entry);
        else if (lastDeleted.kind === "credit")
            addCredit(lastDeleted.credit);
        else if (lastDeleted.kind === "pin")
            dispatch({ type: "ADD_PIN", pin: lastDeleted.pin });
        else if (lastDeleted.kind === "pinSkip")
            unskipPinOccurrence(lastDeleted.pinId, lastDeleted.occKey);
        else {
            if (lastDeleted.your)
                addEntry(lastDeleted.your);
            if (lastDeleted.their)
                addEntry(lastDeleted.their);
        }
        setLastDeleted(null);
    }
    // Pins are shared across periods (they're recurring fixed costs), so pin edits always
    // apply live regardless of which period is being viewed.
    return (React.createElement("div", { style: S.root },
        React.createElement("div", { style: S.header },
            React.createElement("div", { style: S.headerLeft },
                React.createElement("div", { style: S.appTitle }, "SpendTracker"),
                React.createElement("div", { style: S.appSub },
                    effectiveData.monthLabel,
                    viewingPast ? " · past period" : "")),
            React.createElement("div", { style: S.headerRightGroup },
                React.createElement("div", { style: S.headerRight },
                    React.createElement("div", { style: { ...S.remaining, color: remainDisplay.color } }, remainDisplay.figure),
                    React.createElement("div", { style: S.remainLabel }, remainDisplay.label)),
                React.createElement("button", { style: S.headerGearBtn, "aria-label": "Settings", onClick: () => { setTab("settings"); setHelpNonce(0); } }, "\u2699"))),
        React.createElement("button", { style: S.helpFab, "aria-label": "Help", onClick: () => { setTab("settings"); setHelpNonce(n => n + 1); } }, "?"),
        viewingPast && (React.createElement("div", { style: S.pastBanner },
            React.createElement("span", null,
                "Viewing ",
                effectiveData.monthLabel,
                " \u2014 changes here apply to that period only"),
            React.createElement("button", { style: S.pastBannerBtn, onClick: () => setViewingPastIndex(null) }, "Return to current"))),
        !viewingPast && state.helpHintSeen === false && (React.createElement("div", { style: S.hintBanner },
            React.createElement("span", null, "\uD83D\uDC4B New here? Take a quick tour of how it all works."),
            React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 6, flexShrink: 0 } },
                React.createElement("button", { style: S.hintBtn, onClick: () => { dispatch({ type: "SETTINGS", patch: { helpHintSeen: true } }); setTab("settings"); setHelpNonce(n => n + 1); } }, "Show me"),
                React.createElement("button", { style: S.hintDismiss, "aria-label": "Dismiss", onClick: () => dispatch({ type: "SETTINGS", patch: { helpHintSeen: true } }) }, "\u2715")))),
        React.createElement("div", { style: S.tabs }, [["week", "Week"], ["pins", "Pinned"], ["owed", "Owed"], ["savings", "Savings"], ["summary", "Summary"]].map(([k, l]) => (React.createElement("button", { key: k, style: { ...S.tab, ...(tab === k ? S.tabActive : {}) }, onClick: () => setTab(k) },
            l,
            k === "owed" && owed.outstanding > 0 && React.createElement("span", { style: S.tabCount }, owed.outstanding))))),
        tab === "week" && (React.createElement("div", { style: { padding: "12px 16px 80px" } },
            (state.monthHistory || []).length > 0 && (() => {
                const n = state.monthHistory.length;
                const canOlder = viewingPastIndex === null ? n > 0 : viewingPastIndex > 0;
                const canNewer = viewingPastIndex !== null;
                const goOlder = () => setViewingPastIndex(viewingPastIndex === null ? n - 1 : viewingPastIndex - 1);
                const goNewer = () => setViewingPastIndex(viewingPastIndex === n - 1 ? null : viewingPastIndex + 1);
                return (React.createElement("div", { style: S.periodNav },
                    React.createElement("button", { style: { ...S.periodNavBtn, ...(canOlder ? {} : S.periodNavBtnOff) }, disabled: !canOlder, "aria-label": "Earlier period", onClick: goOlder }, "\u25C0"),
                    React.createElement("div", { style: { textAlign: "center", lineHeight: 1.2 } },
                        React.createElement("div", { style: { fontSize: 13, fontWeight: 700, color: "var(--text-heading)" } }, periodData.monthLabel),
                        React.createElement("div", { style: { fontSize: 10, color: "var(--text-muted)" } }, viewingPast ? "finished period" : "current period")),
                    React.createElement("button", { style: { ...S.periodNavBtn, ...(canNewer ? {} : S.periodNavBtnOff) }, disabled: !canNewer, "aria-label": "Later period", onClick: goNewer }, "\u25B6")));
            })(),
            React.createElement("div", { style: S.weekNav }, weeks.map(w => (React.createElement("button", { key: w.index, style: { ...S.weekPill, ...(currentWeekObj && w.index === currentWeekObj.index ? S.weekPillCurrent : {}), ...(activeWeek === w.index ? S.weekPillActive : {}) }, onClick: () => setActiveWeek(w.index) },
                "W",
                w.index)))),
            !viewingPast && currentWeekObj && activeWeek === currentWeekObj.index && !isNaN(dailyFromWeek) && (React.createElement("div", { style: { display: "flex", gap: 10, marginBottom: 14 } },
                React.createElement("div", { style: S.dailyCard },
                    React.createElement("div", { style: S.dailyLabel }, "Per day \u00B7 week"),
                    React.createElement("div", { style: { fontSize: 20, fontWeight: 700, color: dailyFromWeek < 20 ? "#ef4444" : "#22c55e" } }, fmt(dailyFromWeek)),
                    React.createElement("div", { style: S.dailySub },
                        daysLeftInWeek,
                        "d left")),
                React.createElement("div", { style: S.dailyCard },
                    React.createElement("div", { style: S.dailyLabel }, "Per day \u00B7 month"),
                    React.createElement("div", { style: { fontSize: 20, fontWeight: 700, color: dailyFromMonth < 20 ? "#ef4444" : "var(--text-tertiary)" } }, fmt(dailyFromMonth)),
                    React.createElement("div", { style: S.dailySub },
                        daysLeftInMonth,
                        "d left")))),
            weeks.filter(w => w.index === activeWeek).map(week => {
                var _a;
                return (React.createElement(WeekPanel, { key: week.index, week: week, weeks: weeks, entries: effectiveData.entries.filter(e => e.weekIndex === week.index), credits: (effectiveData.credits || []).filter(c => c.weekIndex === week.index), weeklyBudget: (_a = rebalancedBudgets[week.index]) !== null && _a !== void 0 ? _a : spendableWeekly, isLastWeek: week.index === weeks.length, categories: state.categories, onAddCategory: cat => dispatch({ type: "SETTINGS", patch: { categories: [...state.categories, cat] } }), onAddEntry: () => setShowEntryFor(week.index), onDelEntry: delEntry, onDelCredit: delCredit, onEditEntry: openEditEntry, onEditCredit: openEditCredit, onUpdEntry: updEntry, onUpdCredit: updCredit, onCapture: setLastDeleted, lastDeleted: lastDeleted, onUndo: undoLastDeleted, onSkipPin: viewingPast ? null : skipPinOccurrence, onMovePin: viewingPast ? null : movePinOccurrence, onReorderPin: viewingPast ? null : reorderPinOccurrence }));
            }))),
        tab === "pins" && (React.createElement("div", { style: { padding: "12px 16px" } },
            React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 } },
                React.createElement("div", { style: S.sectionTitle }, "Fixed costs"),
                React.createElement("div", { style: { display: "flex", gap: 6 } },
                    lastDeleted && lastDeleted.kind === "pin" && React.createElement("button", { style: S.editToggle, onClick: undoLastDeleted }, "Undo"),
                    React.createElement("button", { style: S.addBtn, onClick: () => setShowAddPin(true) }, "+ Pin"))),
            React.createElement("div", { style: S.pinGrid }, state.pins.length === 0 ? React.createElement("div", { style: S.empty }, "No pinned costs") : state.pins.map(p => React.createElement(PinCard, { key: p.id, pin: p, onEdit: () => setEditPin(p), onDelete: () => { setLastDeleted({ kind: "pin", pin: p }); dispatch({ type: "DEL_PIN", id: p.id }); } }))))),
        tab === "owed" && (() => {
            const outstanding = owedRows.filter(r => !r.settled);
            const settled = owedRows.filter(r => r.settled).reverse(); // most recently logged first
            const label = (r) => r.entry.label || (r.kind === "work" ? "Work expense" : "Split");
            const tint = (r) => r.kind === "work" ? "#f59e0b" : "#a855f7";
            // The claim chip sits beside the row rather than inside it (a button can't hold a button),
            // and only on outstanding work expenses: tapping the row itself still means "paid".
            const Row = ({ r, onTap }) => (React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid var(--border)" } },
                React.createElement("button", { onClick: onTap, style: { flex: 1, minWidth: 0, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "10px 0", background: "none", border: "none", cursor: "pointer", textAlign: "left" } },
                    React.createElement("span", { style: { minWidth: 0 } },
                        React.createElement("span", { style: { display: "block", fontSize: 14, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                            label(r),
                            React.createElement("span", { style: { ...S.badge, background: chipColors(tint(r)).bg, color: tint(r) } }, r.kind === "work" ? "work" : "split")),
                        React.createElement("span", { style: { display: "block", fontSize: 11, color: "var(--text-secondary)", marginTop: 2 } },
                            r.entry.day ? dayKeyLabel(r.entry.day) : "Undated",
                            " \u00B7 ",
                            r.periodLabel,
                            r.claimed && r.entry.claimedOn ? ` · claimed ${dayKeyLabel(r.entry.claimedOn)}` : "",
                            r.settled && r.entry.settledOn ? ` · paid ${dayKeyLabel(r.entry.settledOn)}` : "",
                            !r.settled && r.periodsAgo >= OWED_STALE_PERIODS
                                ? React.createElement("span", { style: { color: "#f97316" } },
                                    " \u00B7 ",
                                    r.periodsAgo,
                                    " periods ago") : null)),
                    React.createElement("span", { style: { display: "inline-flex", alignItems: "center", gap: 8, flexShrink: 0 } },
                        React.createElement("span", { style: { fontSize: 14, fontWeight: 700, color: r.settled ? "var(--text-muted)" : tint(r), textDecoration: r.settled ? "line-through" : "none" } }, fmt(r.entry.amount)),
                        React.createElement("span", { style: { fontSize: 15, color: r.settled ? "#22c55e" : "var(--text-tertiary)" } }, r.settled ? "✓" : "○"))),
                r.kind === "work" && !r.settled && (React.createElement("button", { "aria-pressed": r.claimed, "aria-label": r.claimed ? `Undo claimed for ${label(r)}` : `Mark ${label(r)} as claimed`, onClick: () => setOwedClaimed(r, !r.claimed), style: { flexShrink: 0, background: r.claimed ? chipColors("#f59e0b").bg : "transparent", border: `1px solid ${r.claimed ? "#f59e0b" : "var(--border)"}`, borderRadius: 6, color: r.claimed ? readableAccentText("#f59e0b") : "var(--text-muted)", padding: "4px 7px", fontSize: 11, fontWeight: r.claimed ? 600 : 400, cursor: "pointer" } }, r.claimed ? "Claimed" : "Claim"))));
            return (React.createElement("div", { style: { padding: "12px 16px" } },
                React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "18px", marginBottom: 12 } },
                    React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginBottom: 6, textTransform: "uppercase" } }, "Owed back to you"),
                    React.createElement("div", { style: { fontSize: 32, fontWeight: 800, color: owed.total > 0 ? "#a855f7" : "var(--text-muted)", lineHeight: 1 } }, fmt(owed.total)),
                    React.createElement("div", { style: { fontSize: 12, color: "var(--text-body)", marginTop: 10 } },
                        owed.split > 0 && React.createElement("span", null,
                            fmt(owed.split),
                            " from splits"),
                        owed.split > 0 && owed.work > 0 && React.createElement("span", { style: { color: "var(--text-muted)" } }, " \u00B7 "),
                        owed.work > 0 && React.createElement("span", null,
                            fmt(owed.work),
                            " from work"),
                        owed.total === 0 && React.createElement("span", { style: { color: "var(--text-muted)" } }, "Nothing outstanding."),
                        owed.claimed > 0 && React.createElement("div", { style: { marginTop: 4, color: "var(--text-secondary)" } },
                            fmt(owed.claimed),
                            " of the work total is claimed and awaiting payment.")),
                    React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 10, lineHeight: 1.45 } }, "None of this was ever taken off your budget, so ticking an item off just records that you were paid back \u2014 your remaining figure will not move. If you log their payment as money in, tick the item there under \u201CIs someone paying you back?\u201D instead \u2014 it is marked paid here and isn\u2019t counted twice.")),
                owed.stale > 0 && (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid #f97316", borderRadius: 10, padding: "11px 13px", marginBottom: 12, fontSize: 12, color: "var(--text-body)", lineHeight: 1.45 } },
                    React.createElement("strong", { style: { color: "#f97316" } },
                        owed.stale,
                        " still outstanding after ",
                        OWED_STALE_PERIODS,
                        "+ periods."),
                    " ",
                    "Only the last 12 periods are kept, so chase these up or tick them off before they age out with their period.")),
                React.createElement("div", { style: S.settingsCard },
                    React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 } },
                        React.createElement("div", { style: S.sectionTitle }, "Outstanding"),
                        React.createElement("span", { style: { display: "inline-flex", gap: 6 } },
                            outstanding.some(r => r.kind === "work" && !r.claimed) && (React.createElement("button", { style: { ...S.editToggle, padding: "5px 10px", fontSize: 12 }, onClick: () => { setOwedCutoffMode("claimed"); setOwedCutoff(dayKey(londonNow())); } }, "Mark claimed\u2026")),
                            outstanding.length > 1 && (React.createElement("button", { style: { ...S.editToggle, padding: "5px 10px", fontSize: 12 }, onClick: () => { setOwedCutoffMode("paid"); setOwedCutoff(dayKey(londonNow())); } }, "Mark paid\u2026")))),
                    owedCutoff !== null && (React.createElement("div", { style: { background: "var(--surface-2)", borderRadius: 8, padding: "10px 12px", marginBottom: 10 } },
                        React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 } }, owedCutoffMode === "claimed" ? "Mark every unclaimed work expense spent on or before this as claimed:" : "Tick off everything spent on or before:"),
                        React.createElement("input", { style: { ...S.input, marginBottom: 8 }, type: "date", value: owedCutoff, onChange: e => setOwedCutoff(e.target.value) }),
                        React.createElement("div", { style: { display: "flex", gap: 8 } },
                            React.createElement("button", { style: { ...S.editToggle, flex: 1 }, onClick: () => setOwedCutoff(null) }, "Cancel"),
                            React.createElement("button", { style: { ...S.btn, background: "#0369a1", flex: 1 }, onClick: () => { if (owedCutoffMode === "claimed")
                                    claimOwedUpTo(owedCutoff);
                                else
                                    settleOwedUpTo(owedCutoff); setOwedCutoff(null); } }, owedCutoffMode === "claimed" ? "Mark claimed" : "Mark paid")))),
                    outstanding.length === 0
                        ? React.createElement("div", { style: S.empty }, "Nothing outstanding. Splits and work expenses appear here until you tick them off.")
                        : outstanding.map(r => React.createElement(Row, { key: r.entry.id, r: r, onTap: () => setOwedSettled(r, true) }))),
                settled.length > 0 && (React.createElement("div", { style: S.settingsCard },
                    React.createElement("button", { onClick: () => setShowSettledOwed(v => !v), style: { width: "100%", display: "flex", justifyContent: "space-between", alignItems: "center", background: "none", border: "none", padding: 0, cursor: "pointer" } },
                        React.createElement("span", { style: S.sectionTitle },
                            "Paid back (",
                            settled.length,
                            ")"),
                        React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 16, fontWeight: 700 } }, showSettledOwed ? "▾" : "▸")),
                    showSettledOwed && (React.createElement("div", { style: { marginTop: 6 } },
                        React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginBottom: 4 } }, "Tap to put one back on the outstanding list."),
                        settled.map(r => React.createElement(Row, { key: r.entry.id, r: r, onTap: () => setOwedSettled(r, false) }))))))));
        })(),
        tab === "savings" && (() => {
            // Savings = accumulated leftover budget from COMPLETED months only (i.e. the
            // months archived into monthHistory). The current live month is not counted
            // until it rolls over, which is why a brand-new user sees £0 all through their
            // first month. A month's leftover is computed exactly like the header's
            // "remaining": its own monthlyBudget − personal spend (entries + pins) + credits.
            const rows = (state.monthHistory || [])
                .map(m => { const saved = periodLeftover(m); return { label: m.monthLabel, saved, budget: m.monthlyBudget, spent: m.monthlyBudget - saved, moved: moveTotals(m.moves, moveAccountList(state)) }; })
                .reverse(); // most recent completed month first
            const totalSaved = rows.reduce((s, r) => s + r.saved, 0);
            const signed = (n) => (n < 0 ? "" : "+") + fmt(n);
            return (React.createElement("div", { style: { padding: "12px 16px" } },
                React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "20px", marginBottom: 12 } },
                    React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginBottom: 4, textTransform: "uppercase" } }, "Total saved"),
                    React.createElement("div", { style: { fontSize: 36, fontWeight: 800, color: totalSaved >= 0 ? "#22c55e" : "#f87171", marginBottom: 8 } }, fmt(totalSaved)),
                    React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5 } },
                        "Leftover budget carried over from completed months. ",
                        state.monthLabel,
                        "'s leftover is added to this once the month ends.")),
                !viewingPast && (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 12, padding: "12px 14px", marginBottom: 12, display: "flex", justifyContent: "space-between", alignItems: "center" } },
                    React.createElement("div", null,
                        React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", fontWeight: 600 } },
                            state.monthLabel,
                            " ",
                            React.createElement("span", { style: { color: "var(--text-secondary)", fontWeight: 400 } }, "\u00B7 in progress")),
                        React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 2 } },
                            "Adds to savings when ",
                            state.monthLabel,
                            " ends")),
                    React.createElement("div", { style: { fontSize: 18, fontWeight: 700, color: remaining >= 0 ? "var(--text-tertiary)" : "#f87171" } }, signed(remaining)))),
                (() => {
                    const moves = (effectiveData.moves || []).slice().sort((a, b) => ((b.day || "") < (a.day || "") ? -1 : (b.day || "") > (a.day || "") ? 1 : 0));
                    const mt = moveTotals(moves, moveAccountList(state));
                    const hasSavingsAccount = moveAccountList(state).some(m => methodKindOf(m) === "savings");
                    return (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
                        React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6 } },
                            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase" } },
                                "Moves \u00B7 ",
                                effectiveData.monthLabel),
                            mt.count > 0 && React.createElement("div", { style: { fontSize: 13, fontWeight: 700, color: mt.netSaved >= 0 ? "#22c55e" : "#f87171" } },
                                signed(mt.netSaved),
                                " saved")),
                        React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 8 } },
                            "Money you actually moved between your own accounts \u2014 log one with Move on the \uFF0B sheet. Moves into an account set as Savings count as saved, unless you ticked them as coming back out; the leftover budget above is what you could have saved.",
                            !hasSavingsAccount && React.createElement(React.Fragment, null, " No account is set as Savings yet: set your savings account's type in Settings \u2192 Customisation.")),
                        moves.length === 0
                            ? React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 13 } }, "No moves logged this period.")
                            : moves.map(m => (React.createElement("div", { key: m.id, style: { display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderTop: "1px solid var(--border)" } },
                                React.createElement("div", { style: { flex: 1, minWidth: 0 } },
                                    React.createElement("div", { style: { fontSize: 13, color: "var(--text-primary)" } },
                                        ACCOUNT_NAME[m.from] || m.from,
                                        " \u2192 ",
                                        ACCOUNT_NAME[m.to] || m.to),
                                    React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 1 } },
                                        MOVE_PURPOSE_LABEL[m.purpose] || "Other",
                                        comesOutNote(m, MOVE_ACCOUNTS),
                                        m.day ? " · " + dayKeyLabel(m.day) : "",
                                        m.label ? " · " + m.label : "")),
                                React.createElement("div", { style: { fontSize: 13, fontWeight: 600, color: "var(--text-heading)" } }, fmt(m.amount)),
                                React.createElement(ConfirmDeleteButton, { onConfirm: () => delMove(m.id), style: S.delBtn }))))));
                })(),
                React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px" } },
                    React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Month by month"),
                    rows.length === 0 ? (React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 13, padding: "4px 0", lineHeight: 1.5 } },
                        "No completed months yet. Your first month's leftover shows up here once ",
                        state.monthLabel,
                        " ends.")) : rows.map((r, i) => (React.createElement("div", { key: r.label, style: { display: "flex", alignItems: "center", justifyContent: "space-between", padding: "9px 0", borderBottom: i < rows.length - 1 ? "1px solid var(--border)" : "none" } },
                        React.createElement("div", null,
                            React.createElement("div", { style: { fontSize: 13, color: "var(--text-primary)", fontWeight: 600 } }, r.label),
                            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 1 } },
                                fmt(r.spent),
                                " spent of ",
                                fmt(r.budget)),
                            r.moved.count > 0 && React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 1 } },
                                signed(r.moved.netSaved),
                                " moved into savings")),
                        React.createElement("div", { style: { fontSize: 15, fontWeight: 700, color: r.saved >= 0 ? "#22c55e" : "#f87171" } }, signed(r.saved))))))));
        })(),
        tab === "summary" && (React.createElement(SummaryView, { state: effectiveData, weeks: weeks, rebalancedBudgets: rebalancedBudgets, totalSpent: totalSpent, totalEntries: totalEntries, totalPinned: totalPinned, totalCredits: totalCredits, remaining: remaining, methodTotals: methodTotals, moveAccounts: state.moveAccounts || [], onSaveMoveAccounts: (as) => dispatch({ type: "SETTINGS", patch: { moveAccounts: as } }), onExport: () => setShowExport(true), onReconcile: (methodId) => { setReconcileWith(methodId || null); setShowReconcile(true); }, statements: state.statements || [], onEditEntry: openEditEntry, onEditCredit: openEditCredit, onGoToWeek: (idx) => { setActiveWeek(idx); setTab("week"); } })),
        tab === "settings" && (React.createElement("div", { style: { padding: "12px 16px" } },
            React.createElement(HelpCard, { focus: helpNonce }),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 2, textTransform: "uppercase" } }, "Customisation"),
                React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)", marginBottom: 10 } }, "Appearance, payment types & spending categories"),
                React.createElement("button", { onClick: () => setShowCustomise(true), style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%" } }, "\uD83C\uDFA8 Open customisation")),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Budget"),
                React.createElement("div", { style: { marginBottom: 10 } },
                    React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 4 } }, "Monthly budget (\u00A3)"),
                    React.createElement("input", { key: `monthlyBudget-${state.monthlyBudget}`, style: S.input, type: "number", defaultValue: state.monthlyBudget, onBlur: e => { const v = parseFloat(e.target.value); if (!isNaN(v))
                            dispatch({ type: "SETTINGS", patch: { monthlyBudget: v, weeklyBudget: Math.round((v / weeksInPeriod) * 100) / 100 } }); } })),
                React.createElement("div", { style: { marginBottom: 10 } },
                    React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 4 } }, "Weekly budget (\u00A3)"),
                    React.createElement("input", { key: `weeklyBudget-${state.weeklyBudget}`, style: S.input, type: "number", defaultValue: state.weeklyBudget, onBlur: e => { const v = parseFloat(e.target.value); if (!isNaN(v))
                            dispatch({ type: "SETTINGS", patch: { weeklyBudget: v, monthlyBudget: Math.round((v * weeksInPeriod) * 100) / 100 } }); } })),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)" } },
                    "Monthly and weekly are linked across this ",
                    periodDays,
                    "-day period \u2014 changing one recalculates the other.")),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Pay period"),
                React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", marginBottom: 10 } },
                    "Currently tracking ",
                    React.createElement("strong", { style: { color: "var(--text-heading)" } }, state.monthLabel),
                    ". A period starts on the previous month's payday and runs until this period's own payday \u2014 the tracker switches automatically the moment that payday arrives."),
                (() => {
                    const kind = state.paydayKind || "last-working";
                    const kindBtn = (on) => ({ background: on ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8, color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "9px 4px", fontSize: 12, fontWeight: 600, cursor: "pointer" });
                    return (React.createElement("div", { style: { marginBottom: 12 } },
                        React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 6 } }, "Payday"),
                        React.createElement("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6, marginBottom: 8 } }, [["last-working", "Last working day"], ["last-friday", "Last Friday"], ["last-calendar", "Last calendar day"], ["fixed", "Fixed date"]].map(([v, l]) => (React.createElement("button", { key: v, style: kindBtn(kind === v), onClick: () => dispatch({ type: "SETTINGS", patch: { paydayKind: v } }) }, l)))),
                        kind === "fixed" && (React.createElement("div", { style: { marginBottom: 8 } },
                            React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 4 } }, "Day of the month"),
                            React.createElement("input", { key: `payday-${state.paydayDay}`, style: { ...S.input, marginBottom: 0 }, type: "number", inputMode: "numeric", min: 1, max: 31, defaultValue: state.paydayDay || 25, onBlur: e => { const v = parseInt(e.target.value); if (!isNaN(v) && v >= 1 && v <= 31)
                                    dispatch({ type: "SETTINGS", patch: { paydayDay: v } }); } }))),
                        React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", lineHeight: 1.5 } }, "Payday defines when a period starts and ends. Fixed dates falling on a weekend move to the working day before. Changing this redraws the current period's weeks \u2014 and if it moves the payday into the past, the tracker rolls into the next period, as it would on any payday.")));
                })(),
                mostRecentArchiveIndex !== null ? (viewingPast ? (React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%" }, onClick: () => setViewingPastIndex(null) },
                    "\u2190 Return to current period (",
                    state.monthLabel,
                    ")")) : (React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%" }, onClick: () => setViewingPastIndex(mostRecentArchiveIndex) },
                    "\u2190 Go back to ",
                    state.monthHistory[mostRecentArchiveIndex].monthLabel))) : (React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)" } }, "No previous period to go back to yet."))),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Move to another device"),
                React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", marginBottom: 10, lineHeight: 1.5 } }, "Each browser keeps its own separate data \u2014 so Safari, Chrome and the home-screen app each start fresh. Export your account here, then import it in the other browser or on a new phone to carry everything across."),
                React.createElement("div", { style: { display: "flex", gap: 8 } },
                    React.createElement("button", { style: { ...S.btn, background: "#0369a1", flex: 1 }, onClick: () => setShowBackup(true) }, "Export account"),
                    React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setShowImportAcct(true) }, "Import account")),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 8 } }, lastBackup ? `Last backed up: ${relativeTime(lastBackup)}` : "Never backed up")),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Import a data file"),
                React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", marginBottom: 10, lineHeight: 1.5 } },
                    "Takes the ",
                    React.createElement("strong", null, "data file"),
                    " from Summary \u2192 Export and puts it back \u2014 every period, pinned cost, category, card and setting. Unlike Import account above, this swaps the data only: this device keeps its own passphrase, recovery code and Face ID."),
                React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%" }, onClick: () => setShowImportData(true) }, "Import data"),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 8 } }, "Replaces everything logged here. You'll see what's in the file before anything is written.")),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "#f87171", marginBottom: 10, textTransform: "uppercase" } }, "Reset"),
                React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", marginBottom: 10, lineHeight: 1.5 } }, "Erase everything on this device \u2014 budget, transactions, history and your passphrase \u2014 and start over from setup. This can't be undone."),
                !confirmWipe ? (React.createElement("button", { style: { ...S.btn, background: "var(--danger-soft-bg)", border: "1px solid var(--danger-soft-border)", color: "var(--danger-soft-text)", width: "100%" }, onClick: () => setConfirmWipe(true) }, "Reset app & erase all data")) : (React.createElement("div", { style: { display: "flex", gap: 8 } },
                    React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setConfirmWipe(false) }, "Cancel"),
                    React.createElement("button", { style: { ...S.btn, background: "#dc2626", flex: 1 }, onClick: () => { if (window.SpendVault && window.SpendVault.wipe)
                            window.SpendVault.wipe(); } }, "Erase everything")))),
            React.createElement("div", { style: { textAlign: "center", fontSize: 11, color: "var(--text-muted)", padding: "4px 0 8px" } },
                "SpendTracker build ",
                (window.SpendVault && window.SpendVault.build) || "unknown"))),
        !viewingPast && (React.createElement("button", { "aria-label": "Quick add spend", onClick: () => setShowEntryFor(todayWeekIndex(weeks)), style: S.quickAdd }, "+")),
        showReconcile && React.createElement(ReconcileModal, { state: state, periods: reconcilePeriods(state), openWith: reconcileWith, onEditItem: (c) => {
                const ref = c.ref;
                if (c.kind === "pin") {
                    const pin = state.pins.find(x => x.id === ref.pinId);
                    if (pin)
                        setEditPin(pin);
                    return;
                }
                setReconTarget(ref.archiveIndex);
                if (c.kind === "split")
                    setEditTarget({ kind: "split", weekIndex: c.weekIndex, data: { groupId: ref.groupId, your: ref.your, their: ref.their } });
                else if (c.kind === "credit")
                    setEditTarget({ kind: "credit", data: ref.credit, weekIndex: ref.credit.weekIndex });
                else
                    setEditTarget({ kind: "entry", data: ref.entry, weekIndex: ref.entry.weekIndex });
            }, onDeleteItem: (c) => {
                // The op carries its own period, so this needs no reconTarget. Captured for Undo first,
                // exactly as a delete from the week log is.
                const ref = c.ref, ai = ref.archiveIndex;
                if (c.kind === "pin") {
                    // Skips this month's charge and leaves the recurring cost alone — the same action,
                    // and the same undo, as skipping it from the week log.
                    setLastDeleted({ kind: "pinSkip", pinId: ref.pinId, occKey: ref.occKey });
                    dispatch({ type: "RECONCILE_APPLY", ops: [{ archiveIndex: ai, kind: "pin", op: "skip", pinId: ref.pinId, occKey: ref.occKey }] });
                    return;
                }
                if (c.kind === "split") {
                    setLastDeleted({ kind: "split", your: ref.your, their: ref.their });
                    dispatch({ type: "RECONCILE_APPLY", ops: [ref.your, ref.their].filter(Boolean).map(e => ({ archiveIndex: ai, kind: "entry", op: "del", id: e.id })) });
                }
                else if (c.kind === "credit") {
                    setLastDeleted({ kind: "credit", credit: ref.credit });
                    syncRepayments(ref.credit.id, [], null);
                    dispatch({ type: "RECONCILE_APPLY", ops: [{ archiveIndex: ai, kind: "credit", op: "del", id: ref.credit.id }] });
                }
                else {
                    setLastDeleted({ kind: "entry", entry: ref.entry });
                    dispatch({ type: "RECONCILE_APPLY", ops: [{ archiveIndex: ai, kind: "entry", op: "del", id: ref.entry.id }] });
                }
            }, onAddFromRow: (row, at, methodId) => {
                setReconTarget(at.archiveIndex);
                setEntryPrefill({ amount: row.amount, label: row.description, day: row.date, method: methodId,
                    type: row.direction === "credit" ? "credit" : "personal" });
                setShowEntryFor(at.weekIndex);
            }, onSaveStatement: st => dispatch({ type: "SETTINGS", patch: { statements: [
                        // One statement per card: uploading again updates that card's rather than stacking copies.
                        ...(state.statements || []).filter(x => x.method !== st.method),
                        { method: st.method, rows: st.rows, from: st.span ? st.span.from : null, to: st.span ? st.span.to : null, savedAt: new Date().toISOString() },
                    ] } }), onForgetStatement: methodId => dispatch({ type: "SETTINGS", patch: { statements: (state.statements || []).filter(x => x.method !== methodId) } }), onStampPosted: ops => dispatch({ type: "RECONCILE_APPLY", ops }), onClose: () => { setShowReconcile(false); setReconcileWith(null); setReconTarget(undefined); } }),
        (showEntryFor !== null || editTarget) && React.createElement(EntryModal, { weekIndex: editTarget ? editTarget.weekIndex : showEntryFor, weeks: reconPeriod ? reconPeriod.weeks : weeks, periodLabel: reconPeriod ? reconPeriod.label : periodData.monthLabel, countIn: reconPeriod && !editTarget ? { periods: exportPeriods(state), value: reconTarget, onChange: setReconTarget } : null, edit: editTarget, defaultMethod: state.lastMethod || state.methods[0].id, categories: state.categories, categoryPrompt: state.categoryPrompt, descriptionPrompt: state.descriptionPrompt, owedRows: owedRows, onSaveMove: addMove, onAddCategory: cat => dispatch({ type: "SETTINGS", patch: { categories: [...state.categories, cat] } }), prefill: entryPrefill, onSave: addEntry, onSaveCredit: addCredit, onUpdate: updEntry, onUpdateCredit: updCredit, onDeleteEntry: delEntry, onClose: () => { setShowEntryFor(null); setEditTarget(null); setEntryPrefill(null); setReconTarget(undefined); } }),
        (showAddPin || editPin) && React.createElement(PinModal, { pin: editPin, categories: state.categories, onAddCategory: cat => dispatch({ type: "SETTINGS", patch: { categories: [...state.categories, cat] } }), onSave: pin => { if (editPin)
                dispatch({ type: "UPD_PIN", pin });
            else
                dispatch({ type: "ADD_PIN", pin }); setShowAddPin(false); setEditPin(null); }, onClose: () => { setShowAddPin(false); setEditPin(null); } }),
        showExport && React.createElement(ExportModal, { data: effectiveData, account: state, weeks: weeks, rebalancedBudgets: rebalancedBudgets, onClose: () => setShowExport(false) }),
        showBackup && React.createElement(BackupModal, { onClose: () => { setShowBackup(false); try {
                setLastBackup(localStorage.getItem(LAST_BACKUP_KEY));
            }
            catch (e) { /* ignore */ } } }),
        showImportAcct && React.createElement(ImportBackupModal, { onClose: () => setShowImportAcct(false) }),
        showImportData && React.createElement(ImportDataModal, { onImport: importData, onClose: () => setShowImportData(false) }),
        showCustomise && React.createElement(CustomiseModal, { state: state, dispatch: dispatch, onClose: () => setShowCustomise(false) })));
}
// ─── Week Panel ───────────────────────────────────────────────────────────────
function WeekPanel({ week, weeks, entries, credits, weeklyBudget, isLastWeek, categories, onAddCategory, onAddEntry, onDelEntry, onDelCredit, onEditEntry, onEditCredit, onUpdEntry, onUpdCredit, onCapture, lastDeleted, onUndo, onSkipPin, onMovePin, onReorderPin }) {
    // Scheduled-pin occurrences can be skipped/moved/reordered per-occurrence only in the live period
    // (these handlers are null while viewing a past period, keeping archived pins read-only).
    const pinEditable = !!onSkipPin;
    const personal = entries.filter(e => e.type === "personal");
    const spent = personal.reduce((s, e) => s + e.amount, 0);
    const creditsTotal = weekCreditTotal(credits); // gifts are already in weeklyBudget
    const netSpent = spent - creditsTotal;
    const over = netSpent - weeklyBudget;
    const pct = weeklyBudget > 0 ? Math.min((netSpent / weeklyBudget) * 100, 100) : 0;
    const [editMode, setEditMode] = useState(false);
    const [methodFilter, setMethodFilter] = useState(null); // payment-type id to show only, or null for all
    const [selected, setSelected] = useState(() => new Set());
    const [confirmBulk, setConfirmBulk] = useState(false);
    const [showMove, setShowMove] = useState(false);
    const [showCategorize, setShowCategorize] = useState(false);
    const [dragId, setDragId] = useState(null); // id of the unit being dragged, or null
    const [dragList, setDragList] = useState(null); // working unit order during a drag, else null
    const dragIdRef = useRef(null);
    const dragListRef = useRef(null);
    const rowRefs = useRef({}); // unit.id -> row DOM node, for hit-testing during drag
    // One "unit" per rendered row: a solo entry, a whole split pair, or a credit. Entries and credits
    // are merged into a single list, so credits interleave with spend chronologically instead of being
    // pinned to the bottom. A split's two halves share one order value (and one day), so the pair
    // sorts as a unit.
    const units = [];
    const seenSplits = new Set();
    for (const e of entries) {
        if (e.splitGroupId) {
            if (seenSplits.has(e.splitGroupId))
                continue;
            seenSplits.add(e.splitGroupId);
            units.push({ kind: "split", id: e.splitGroupId, order: effOrder(e), day: e.day || null, group: entries.filter(x => x.splitGroupId === e.splitGroupId) });
        }
        else {
            units.push({ kind: "single", id: e.id, order: effOrder(e), day: e.day || null, entry: e, pinned: !!e.pinned });
        }
    }
    for (const c of credits)
        units.push({ kind: "credit", id: c.id, order: effOrder(c), day: c.day || null, credit: c });
    // Newest first, as before — but the spend day is now the primary key, so the list reads as a run
    // of days rather than one undifferentiated column. Undated rows (everything logged before days
    // existed, and anything whose day was dropped by a cross-week move) sink to a trailing block:
    // they can't be slotted between two dated rows without inventing a day they never had.
    // Within a day, `order` still decides, so hand-arranged positions survive untouched.
    units.sort((a, b) => {
        if (a.day && b.day) {
            if (a.day !== b.day)
                return a.day < b.day ? 1 : -1;
        }
        else if (a.day || b.day)
            return a.day ? -1 : 1;
        return b.order - a.order;
    });
    // Payment types actually used by this week's entries (any classification). The filter is only
    // worth offering when there's more than one — otherwise it's noise. Kept in state.methods order.
    const usedMethods = METHODS.filter(m => entries.some(e => e.method === m.id));
    // If the active filter's payment type is no longer present this week (e.g. its last txn was
    // moved/deleted, or the week was switched), drop back to showing everything.
    useEffect(() => {
        if (methodFilter && !usedMethods.some(m => m.id === methodFilter))
            setMethodFilter(null);
    }, [methodFilter, usedMethods.map(m => m.id).join(",")]);
    // A filter keeps every charge on the chosen card — personal, work and both halves of a split
    // (all of which hit the statement) — and hides credits (income, not a card charge). This mirrors
    // the Summary's "gross · as charged" view, so the running total below reconciles with a statement.
    const matchesFilter = (u) => {
        if (u.kind === "credit")
            return false;
        if (u.kind === "split")
            return u.group.some(e => e.method === methodFilter);
        return u.entry.method === methodFilter;
    };
    const filteredUnits = methodFilter ? units.filter(matchesFilter) : units;
    // Gross total of the visible charges (both split halves count, as both appear on the statement).
    const filterTotal = methodFilter
        ? filteredUnits.reduce((s, u) => s + (u.kind === "split" ? u.group.reduce((g, e) => g + e.amount, 0) : u.entry.amount), 0)
        : 0;
    // Credits (and any non-personal entry) can't carry a category — matches bulkCategorize's own
    // skip rule below — so the Categorise button should only appear when the selection actually has
    // something categorisable, otherwise picking a category silently does nothing.
    const categorisableSelectedCount = units.filter(u => selected.has(u.id) && ((u.kind === "single" && !u.pinned && u.entry.type === "personal") || u.kind === "split")).length;
    // During a drag, render the live working order; otherwise the (optionally filtered) sorted order.
    // Dragging only happens in edit mode, which clears any filter, so the two never overlap.
    const renderUnits = dragList || filteredUnits;
    // Deleting one half of a split removes both halves, since a lone remainder is meaningless.
    // Captures the full object(s) via onCapture before deleting, so Undo can restore them —
    // DEL_ENTRY/DEL_CREDIT only take an id and the object is gone from state once deleted.
    function handleDelete(entry) {
        if (entry.splitGroupId) {
            const group = entries.filter(e => e.splitGroupId === entry.splitGroupId);
            onCapture({ kind: "split", your: group.find(e => e.type === "personal") || null, their: group.find(e => e.type === "excluded") || null });
            group.forEach(e => onDelEntry(e.id));
        }
        else {
            onCapture({ kind: "entry", entry });
            onDelEntry(entry.id);
        }
    }
    function toggleSelect(id) {
        setConfirmBulk(false);
        setSelected(prev => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; });
    }
    function exitEdit() { setEditMode(false); setSelected(new Set()); setConfirmBulk(false); setShowMove(false); setShowCategorize(false); }
    // Entering edit mode clears any active filter — reorder redistributes order values across the
    // rendered rows, which a partial (filtered) list would corrupt, so the two are kept exclusive.
    function enterEdit() { setMethodFilter(null); setEditMode(true); }
    // Bulk delete every selected unit, expanding split groups to both halves (like handleDelete).
    // Only captures for Undo when exactly one unit was selected — a bulk delete of many has no
    // single sensible "last deleted" for one Undo button to restore.
    function bulkDelete() {
        const toDelete = units.filter(u => selected.has(u.id));
        if (toDelete.length === 1) {
            const u = toDelete[0];
            if (u.pinned)
                onCapture({ kind: "pinSkip", pinId: u.entry.pinId, occKey: u.entry.occKey });
            else if (u.kind === "credit")
                onCapture({ kind: "credit", credit: u.credit });
            else if (u.kind === "single")
                onCapture({ kind: "entry", entry: u.entry });
            else
                onCapture({ kind: "split", your: u.group.find(e => e.type === "personal") || null, their: u.group.find(e => e.type === "excluded") || null });
        }
        toDelete.forEach(u => {
            // A pinned occurrence isn't a real entry — "deleting" it skips just this occurrence.
            if (u.pinned)
                onSkipPin(u.entry.pinId, u.entry.occKey);
            else if (u.kind === "credit")
                onDelCredit(u.credit.id);
            else if (u.kind === "single")
                onDelEntry(u.entry.id);
            else
                u.group.forEach(half => onDelEntry(half.id));
        });
        exitEdit();
    }
    // Bulk move every selected unit to a different week (reusing UPD_ENTRY/UPD_CREDIT, same as drag reorder).
    // The day is DROPPED on the way: a row's day has to sit inside the week it's filed under, and a
    // day from the old week never does. Moving a spend to another week is a statement that you no
    // longer know which day it happened, so it lands undated rather than under a fabricated heading.
    // (This is exactly the drift that makes the older `date` field useless as a spend date — it was
    // left alone by moves, so it can point outside its own week. Clearing is what stops it recurring.)
    function bulkMove(newWeek) {
        units.forEach(u => {
            if (!selected.has(u.id))
                return;
            // A pinned occurrence moves via a per-occurrence week override, not by mutating a real entry.
            if (u.pinned)
                onMovePin(u.entry.pinId, u.entry.occKey, newWeek);
            else if (u.kind === "credit")
                onUpdCredit({ ...u.credit, weekIndex: newWeek, day: undefined });
            else if (u.kind === "single")
                onUpdEntry({ ...u.entry, weekIndex: newWeek, day: undefined });
            else
                u.group.forEach(half => onUpdEntry({ ...half, weekIndex: newWeek, day: undefined }));
        });
        setShowMove(false);
        exitEdit();
    }
    // Bulk-assign a category to every selected personal entry (and a split's personal half).
    // Credits and non-personal entries are silently skipped, matching EntryModal's own rule that
    // only personal spends can carry a category.
    function bulkCategorize(catId) {
        units.forEach(u => {
            if (!selected.has(u.id))
                return;
            // Pins keep their category on the Pinned tab — not editable via the week-log bulk action.
            if (u.kind === "single" && !u.pinned && u.entry.type === "personal")
                onUpdEntry({ ...u.entry, category: catId || undefined });
            else if (u.kind === "split") {
                const your = u.group.find(e => e.type === "personal");
                if (your)
                    onUpdEntry({ ...your, category: catId || undefined });
            }
        });
        setShowCategorize(false);
        exitEdit();
    }
    // Persist a hand-reordered list: redistribute the units' existing order values to their new
    // positions (highest value = top). Reusing the existing value set keeps future-logged items —
    // which get a fresh, larger Date.now() — naturally on top. Split halves both take the group's value.
    function commitReorder(finalUnits, draggedId) {
        if (!finalUnits)
            return;
        // A row dropped into another day's block has to ADOPT that day, or the day-first sort simply
        // snaps it back where it came from the moment we re-render and the drag looks like it failed.
        // The day comes from the row above (you dropped it beneath that heading); at the very top there
        // is no row above, so the row below decides. Landing in the undated block clears the day.
        // Only the dragged row changes — every other row keeps the day it already had.
        const di = draggedId != null ? finalUnits.findIndex(u => u.id === draggedId) : -1;
        const dragged = di >= 0 ? finalUnits[di] : null;
        const adoptedDay = dragged ? (di > 0 ? finalUnits[di - 1].day : (finalUnits[1] ? finalUnits[1].day : dragged.day)) : null;
        const dayChanged = dragged && !dragged.pinned && (adoptedDay || null) !== (dragged.day || null);
        // Pinned occurrences reorder too (live period only) via a per-occurrence order override; they
        // share the same redistribution pool as entries/credits so positions interleave correctly.
        const movable = pinEditable ? finalUnits : finalUnits.filter(u => !u.pinned);
        const values = movable.map(u => u.order).sort((a, b) => b - a);
        movable.forEach((u, i) => {
            const newOrder = values[i];
            const isDragged = dayChanged && u.id === draggedId;
            if (u.order === newOrder && !isDragged)
                return;
            // A pin occurrence has no editable day (it's derived from the schedule), so only its order moves.
            if (u.pinned)
                onReorderPin(u.entry.pinId, u.entry.occKey, newOrder);
            else {
                const dayPatch = isDragged ? { day: adoptedDay || undefined } : {};
                if (u.kind === "credit")
                    onUpdCredit({ ...u.credit, order: newOrder, ...dayPatch });
                else if (u.kind === "single")
                    onUpdEntry({ ...u.entry, order: newOrder, ...dayPatch });
                else
                    u.group.forEach(half => onUpdEntry({ ...half, order: newOrder, ...dayPatch }));
            }
        });
    }
    // Hand-rolled drag reorder (no DnD library available). Works for touch and mouse; on each move we
    // hit-test the pointer against the other rows' midpoints to find the drop index.
    function beginDrag(clientY, unit, isTouch) {
        dragIdRef.current = unit.id;
        dragListRef.current = units;
        setDragId(unit.id);
        setDragList(units);
        const move = (y) => {
            const prev = dragListRef.current;
            const id = dragIdRef.current;
            const without = prev.filter(u => u.id !== id);
            let to = without.length;
            for (let i = 0; i < without.length; i++) {
                const el = rowRefs.current[without[i].id];
                if (!el)
                    continue;
                const r = el.getBoundingClientRect();
                if (y < r.top + r.height / 2) {
                    to = i;
                    break;
                }
            }
            const moved = prev.find(u => u.id === id);
            const next = without.slice();
            next.splice(to, 0, moved);
            if (next.some((u, i) => u.id !== prev[i].id)) {
                dragListRef.current = next;
                setDragList(next);
            }
        };
        const onTouchMove = (e) => { e.preventDefault(); move(e.touches[0].clientY); };
        const onMouseMove = (e) => move(e.clientY);
        const end = () => {
            window.removeEventListener("touchmove", onTouchMove);
            window.removeEventListener("touchend", end);
            window.removeEventListener("mousemove", onMouseMove);
            window.removeEventListener("mouseup", end);
            commitReorder(dragListRef.current, dragIdRef.current);
            dragIdRef.current = null;
            dragListRef.current = null;
            setDragId(null);
            setDragList(null);
        };
        if (isTouch) {
            window.addEventListener("touchmove", onTouchMove, { passive: false });
            window.addEventListener("touchend", end);
        }
        else {
            window.addEventListener("mousemove", onMouseMove);
            window.addEventListener("mouseup", end);
        }
    }
    // True when the unit at `i` opens a new day block — i.e. it's the first row, or its day differs
    // from the row above. Comparing against the rendered list (not the sorted one) means the headings
    // follow the live working order mid-drag, so a row dragged into another day shows the change as
    // it happens rather than only after the drop.
    function dayHeadingFor(list, i) {
        if (i === 0)
            return true;
        return (list[i].day || null) !== (list[i - 1].day || null);
    }
    // A day's spend: personal only, matching the gross figure the week header shows (work is
    // reimbursed, the "not yours" half of a split isn't yours, and credits are money in). Deliberately
    // NOT netted against credits — a day heading is a "what went out today" figure, and a refund
    // landing on the same day shouldn't quietly cancel the spend it sits beside; the credit rows are
    // listed under the heading anyway. Days with no personal spend total zero and the heading simply
    // omits the figure rather than showing £0.00 against a lone credit row.
    function dayTotal(list, day) {
        return list.filter(u => (u.day || null) === (day || null)).reduce((s, u) => {
            if (u.kind === "credit")
                return s;
            if (u.kind === "split")
                return s + u.group.filter(e => e.type === "personal").reduce((g, e) => g + e.amount, 0);
            return s + (u.entry.type === "personal" ? u.entry.amount : 0);
        }, 0);
    }
    function renderUnitContent(unit) {
        if (unit.kind === "split")
            return (React.createElement(SplitLine, { group: unit.group, onEdit: () => onEditEntry(unit.group[0]), onDel: () => handleDelete(unit.group[0]), hideDelete: editMode }));
        if (unit.kind === "credit")
            return React.createElement(CreditLine, { credit: unit.credit, onDel: () => onDelCredit(unit.credit.id), onEdit: () => onEditCredit(unit.credit), hideDelete: editMode });
        // Scheduled-pin rows are read-only here (managed from the Pinned tab): no edit tap, no delete.
        if (unit.pinned)
            return React.createElement(EntryLine, { entry: unit.entry, hideDelete: true });
        return React.createElement(EntryLine, { entry: unit.entry, onDel: () => handleDelete(unit.entry), onEdit: () => onEditEntry(unit.entry), hideDelete: editMode });
    }
    return (React.createElement("div", null,
        React.createElement("div", { style: S.weekHeader },
            React.createElement("span", { style: { fontWeight: 600, color: "var(--text-heading)", fontSize: 14 } },
                dateStr(week.start),
                " \u2014 ",
                dateStr(week.end)),
            (units.length > 0 || lastDeleted) && (React.createElement("div", { style: { display: "flex", gap: 6 } },
                lastDeleted && React.createElement("button", { style: { ...S.editToggle, padding: "5px 10px", fontSize: 12 }, onClick: onUndo }, "Undo"),
                units.length > 0 && React.createElement("button", { style: { ...S.editToggle, padding: "5px 10px", fontSize: 12 }, onClick: () => editMode ? exitEdit() : enterEdit() }, editMode ? "Done" : "Edit")))),
        React.createElement("div", { style: S.budgetCard },
            React.createElement("div", { style: S.bar },
                React.createElement("div", { style: { ...S.barFill, width: pct + "%", background: over > 0 ? "#ef4444" : "#06b6d4" } })),
            React.createElement("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 12, marginTop: 6, color: "var(--text-tertiary)" } },
                React.createElement("span", null, fmt(spent)),
                React.createElement("span", null,
                    fmt(Math.max(weeklyBudget - netSpent, 0)),
                    " left of ",
                    fmt(weeklyBudget),
                    isLastWeek ? " (final)" : "")),
            over > 0 && React.createElement("div", { style: { color: "#ef4444", fontSize: 11, marginTop: 4, fontWeight: 500 } },
                "\u2193 ",
                fmt(over),
                " over")),
        !editMode && usedMethods.length >= 2 && (React.createElement("div", { style: { marginTop: 12 } },
            React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 6 } },
                React.createElement("button", { style: { ...S.weekPill, ...(methodFilter === null ? S.weekPillActive : {}) }, onClick: () => setMethodFilter(null) }, "All"),
                usedMethods.map(m => (React.createElement("button", { key: m.id, style: { ...S.weekPill, display: "inline-flex", alignItems: "center", gap: 6, ...(methodFilter === m.id ? S.weekPillActive : {}) }, onClick: () => setMethodFilter(m.id) },
                    React.createElement("span", { style: { ...S.dot, background: m.color } }),
                    m.name)))),
            methodFilter && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 8 } },
                filteredUnits.length,
                " transaction",
                filteredUnits.length === 1 ? "" : "s",
                " \u00B7 ",
                fmt(filterTotal),
                " ",
                React.createElement("span", { style: { color: "var(--text-muted)" } }, "as charged"))))),
        React.createElement("div", { style: { marginTop: 12 } },
            renderUnits.map((unit, i) => (React.createElement(React.Fragment, { key: unit.id },
                dayHeadingFor(renderUnits, i) && (React.createElement("div", { style: S.dayHead },
                    React.createElement("span", { style: S.dayHeadLabel },
                        unit.day ? dayKeyLabel(unit.day) : "Undated",
                        unit.day && weeks.length && unit.day < dayKey(weeks[0].start) ? " · before this period" : ""),
                    dayTotal(renderUnits, unit.day) > 0 && React.createElement("span", { style: S.dayHeadTotal }, fmt(dayTotal(renderUnits, unit.day))))),
                React.createElement("div", { ref: el => { if (el)
                        rowRefs.current[unit.id] = el;
                    else
                        delete rowRefs.current[unit.id]; }, style: { display: "flex", alignItems: "center", gap: 6, ...(dragId === unit.id ? S.rowDragging : {}) } },
                    editMode && (unit.pinned && !pinEditable
                        ? React.createElement("span", { style: { ...S.checkbox, opacity: 0.25, cursor: "default" } })
                        : React.createElement("button", { style: { ...S.checkbox, ...(selected.has(unit.id) ? { background: chipColors("#22c55e").bg, borderColor: "#22c55e" } : {}) }, onClick: () => toggleSelect(unit.id) }, selected.has(unit.id) ? "✓" : "")),
                    React.createElement("div", { style: { flex: 1, minWidth: 0 } }, renderUnitContent(unit)),
                    editMode && (!unit.pinned || pinEditable) && (React.createElement("button", { style: S.dragHandle, "aria-label": "Drag to reorder", onMouseDown: (e) => { e.preventDefault(); e.stopPropagation(); beginDrag(e.clientY, unit, false); }, onTouchStart: (e) => { e.stopPropagation(); beginDrag(e.touches[0].clientY, unit, true); } }, "\u2261")))))),
            units.length === 0 && React.createElement("div", { style: { color: "var(--text-secondary)", fontSize: 13, padding: "12px 0" } }, "Nothing logged"),
            units.length > 0 && renderUnits.length === 0 && React.createElement("div", { style: { color: "var(--text-secondary)", fontSize: 13, padding: "12px 0" } }, "No transactions on this payment type")),
        !editMode ? (React.createElement("div", { style: { display: "flex", gap: 8, marginTop: 12 } },
            React.createElement("button", { style: { ...S.actionBtn, flex: 1 }, onClick: onAddEntry }, "Log spend"),
            lastDeleted && React.createElement("button", { style: S.editToggle, onClick: onUndo }, "Undo"),
            units.length > 0 && React.createElement("button", { style: S.editToggle, onClick: enterEdit }, "Edit"))) : (React.createElement(React.Fragment, null,
            React.createElement("div", { style: S.bulkDelBar },
                React.createElement("button", { style: S.editToggle, onClick: exitEdit }, "Done"),
                selected.size === 0 ? (React.createElement("div", { style: { flex: 1, fontSize: 12, color: "var(--text-secondary)", textAlign: "center" } }, "Drag \u2261 to reorder")) : (React.createElement("div", { style: { flex: 1, display: "flex", gap: 6, justifyContent: "center" } },
                    showMove ? (
                    // Controlled, defaulting to the current week — that's the natural "no real
                    // choice made yet" resting state, so no disabled placeholder option is needed.
                    React.createElement("select", { style: S.weekSelect, value: week.index, onChange: e => bulkMove(Number(e.target.value)), onBlur: () => setShowMove(false), autoFocus: true }, (weeks || []).map(w => React.createElement("option", { key: w.index, value: w.index },
                        "Week ",
                        w.index)))) : (React.createElement("button", { style: { ...S.editToggle, padding: "8px 10px", fontSize: 12 }, onClick: () => { setShowCategorize(false); setShowMove(true); } }, "Move")),
                    categorisableSelectedCount > 0 && (React.createElement("button", { style: { ...S.editToggle, padding: "8px 10px", fontSize: 12 }, onClick: () => { setShowMove(false); setShowCategorize(c => !c); } }, "Categorise")))),
                selected.size > 0 && (confirmBulk
                    ? React.createElement("button", { style: { ...S.btn, background: "#dc2626", padding: "10px 14px", fontSize: 13 }, onClick: bulkDelete },
                        "Delete ",
                        selected.size,
                        "?")
                    : React.createElement("button", { style: { ...S.btn, background: "var(--danger-soft-bg)", border: "1px solid var(--danger-soft-border)", color: "var(--danger-soft-text)", padding: "10px 14px", fontSize: 13 }, onClick: () => setConfirmBulk(true) },
                        "Delete ",
                        selected.size))),
            showCategorize && (React.createElement("div", { style: { marginTop: 8 } },
                React.createElement(CategoryPicker, { categories: categories, value: null, onPick: id => bulkCategorize(id), onCreate: onAddCategory, onBack: () => setShowCategorize(false) })))))));
}
// ─── Theme Toggle ─────────────────────────────────────────────────────────────
// A classic sun/moon switch: a single thumb carries whichever glyph is active and slides
// between the two ends of the track (moon/dark on the left, sun/light on the right).
function ThemeToggle({ theme, onToggle }) {
    const isLight = theme === "light";
    return (React.createElement("button", { role: "switch", "aria-checked": isLight, "aria-label": isLight ? "Switch to dark mode" : "Switch to light mode", onClick: onToggle, style: { position: "relative", width: 56, height: 30, borderRadius: 15, border: "1px solid var(--border-strong)", background: "var(--surface-2)", cursor: "pointer", padding: 0, flexShrink: 0 } },
        React.createElement("span", { "aria-hidden": "true", style: { position: "absolute", top: 2, left: isLight ? 28 : 2, width: 24, height: 24, borderRadius: "50%", background: "var(--surface)", border: "1px solid var(--border-strong)", boxShadow: "0 1px 3px rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, lineHeight: 1, transition: "left 0.2s ease" } }, isLight ? "☀️" : "🌙")));
}
// Generic on/off switch, same visual language as ThemeToggle (used for the category prompt).
function ToggleSwitch({ on, onToggle, ariaLabel, thumbOn = "", thumbOff = "" }) {
    return (React.createElement("button", { role: "switch", "aria-checked": !!on, "aria-label": ariaLabel, onClick: onToggle, style: { position: "relative", width: 56, height: 30, borderRadius: 15, border: "1px solid var(--border-strong)", background: on ? "#0369a1" : "var(--surface-2)", cursor: "pointer", padding: 0, flexShrink: 0, transition: "background 0.2s ease" } },
        React.createElement("span", { "aria-hidden": "true", style: { position: "absolute", top: 2, left: on ? 28 : 2, width: 24, height: 24, borderRadius: "50%", background: "var(--surface)", border: "1px solid var(--border-strong)", boxShadow: "0 1px 3px rgba(0,0,0,0.4)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 12, lineHeight: 1, transition: "left 0.2s ease" } }, on ? thumbOn : thumbOff)));
}
// ─── Confirm Delete Button ────────────────────────────────────────────────────
// Tapping × turns it into a red "confirm?" for ~3s; a second tap deletes.
// Tapping anywhere else, or letting it time out, resets back to ×.
function ConfirmDeleteButton({ onConfirm, style }) {
    const [confirming, setConfirming] = useState(false);
    const timerRef = useRef(null);
    useEffect(() => () => { if (timerRef.current)
        clearTimeout(timerRef.current); }, []);
    function handleClick(e) {
        e.stopPropagation();
        if (!confirming) {
            setConfirming(true);
            timerRef.current = setTimeout(() => setConfirming(false), 3000);
        }
        else {
            if (timerRef.current)
                clearTimeout(timerRef.current);
            onConfirm();
        }
    }
    return (React.createElement("button", { style: {
            ...style,
            // Tapping × is the confirmation click itself, so this transient state goes bold/dark
            // (not pastel) — there's no "idle red" state here to keep soft, since the resting × is neutral.
            ...(confirming ? { background: "#dc2626", color: "var(--on-accent)", fontSize: 11, fontWeight: 700, borderRadius: 5, padding: "2px 7px", whiteSpace: "nowrap" } : {}),
        }, onClick: handleClick, onBlur: () => setConfirming(false) }, confirming ? "confirm?" : "×"));
}
// ─── Entry Line ───────────────────────────────────────────────────────────────
function EntryLine({ entry, onDel, onEdit, grouped, last, hideDelete }) {
    const col = entry.type === "business" ? "#f59e0b" : entry.type === "excluded" ? "#a855f7" : "var(--text-primary)";
    const cat = entry.category && CATEGORY_BY_ID[entry.category];
    return (React.createElement("div", { onClick: onEdit, style: { ...S.entryRow, ...(grouped ? S.entryRowGrouped : {}), ...(grouped && last ? { borderBottom: "none" } : {}), cursor: onEdit ? "pointer" : "default" } },
        React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[entry.method] || "var(--text-secondary)" } }),
        React.createElement("span", { style: { flex: 1, color: col, fontSize: 13 } },
            cat && React.createElement("span", { title: cat.name, style: { display: "inline-flex", verticalAlign: "-2px", marginRight: 5 } },
                React.createElement(CategoryIcon, { icon: cat.icon, size: 13, color: "var(--text-tertiary)" })),
            entry.label || METHOD_NAME[entry.method] || entry.method,
            entry.pinned && React.createElement("span", { style: { ...S.badge, background: chipColors("#38bdf8").bg, color: "#38bdf8" } }, "\uD83D\uDCCC fixed"),
            entry.type === "business" && React.createElement("span", { style: { ...S.badge, background: chipColors("#f59e0b").bg, color: "#f59e0b" } }, "work"),
            entry.type === "excluded" && React.createElement("span", { style: { ...S.badge, background: chipColors("#a855f7").bg, color: "#a855f7" } }, "reimbursable"),
            entry.splitGroupId && entry.type === "personal" && React.createElement("span", { style: { ...S.badge, background: "var(--surface-2)", color: "var(--text-tertiary)" } }, "split")),
        React.createElement("span", { style: { color: col, fontWeight: 600, fontSize: 13 } }, fmt(entry.amount)),
        !hideDelete && React.createElement(ConfirmDeleteButton, { onConfirm: onDel, style: S.delBtn })));
}
// ─── Split Line ───────────────────────────────────────────────────────────────
// A split is one purchase stored as two entries (your personal share + the excluded "not yours"
// portion). It renders as a single row: the shared name once, your share as the headline amount
// (that's what hits the budget), with the not-yours/total split beneath. Tapping opens the unified
// split editor; one delete removes the whole group.
function SplitLine({ group, onEdit, onDel, hideDelete }) {
    const your = group.find(e => e.type === "personal") || null;
    const their = group.find(e => e.type === "excluded") || null;
    const ref = your || their;
    const yourShare = your ? your.amount : 0;
    const theirShare = their ? their.amount : 0;
    const total = yourShare + theirShare;
    const cat = your && your.category && CATEGORY_BY_ID[your.category];
    return (React.createElement("div", { style: S.splitGroup },
        React.createElement("div", { onClick: onEdit, style: { ...S.entryRow, borderBottom: "none", cursor: onEdit ? "pointer" : "default" } },
            React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[ref.method] || "var(--text-secondary)" } }),
            React.createElement("span", { style: { flex: 1, minWidth: 0, color: "var(--text-primary)", fontSize: 13 } },
                cat && React.createElement("span", { title: cat.name, style: { display: "inline-flex", verticalAlign: "-2px", marginRight: 5 } },
                    React.createElement(CategoryIcon, { icon: cat.icon, size: 13, color: "var(--text-tertiary)" })),
                ref.label || METHOD_NAME[ref.method] || ref.method,
                React.createElement("span", { style: { ...S.badge, background: "var(--surface-2)", color: "var(--text-tertiary)" } }, "split")),
            React.createElement("div", { style: { textAlign: "right", flexShrink: 0 } },
                React.createElement("div", { style: { color: "var(--text-primary)", fontWeight: 600, fontSize: 13 } }, fmt(yourShare)),
                React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 10, marginTop: 1 } },
                    fmt(theirShare),
                    " not yours \u00B7 ",
                    fmt(total),
                    " total")),
            !hideDelete && React.createElement(ConfirmDeleteButton, { onConfirm: onDel, style: S.delBtn }))));
}
// ─── Credit Line ───────────────────────────────────────────────────────────────
function CreditLine({ credit, onDel, onEdit, hideDelete }) {
    return (React.createElement("div", { onClick: onEdit, style: { ...S.entryRow, cursor: onEdit ? "pointer" : "default" } },
        React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[credit.method] || "#22c55e" } }),
        React.createElement("span", { style: { flex: 1, color: "#22c55e", fontSize: 13 } },
            credit.label || "Credit",
            credit.from && React.createElement("span", { style: { color: "var(--text-secondary)" } },
                " from ",
                credit.from),
            creditBadge(credit) && React.createElement("span", { style: { ...S.badge, background: "var(--surface-2)", color: "var(--text-tertiary)" } }, creditBadge(credit))),
        React.createElement("span", { style: { color: "#22c55e", fontWeight: 600, fontSize: 13 } },
            "+",
            fmt(credit.amount)),
        !hideDelete && React.createElement(ConfirmDeleteButton, { onConfirm: onDel, style: S.delBtn })));
}
// ─── Pin Card ─────────────────────────────────────────────────────────────────
function PinCard({ pin, onEdit, onDelete }) {
    const isB = pin.type === "business";
    const isX = pin.type === "excluded";
    const col = isB ? "#f59e0b" : isX ? "#a855f7" : "var(--text-heading)";
    const cat = pin.category && CATEGORY_BY_ID[pin.category];
    return (React.createElement("div", { style: S.pinCard },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 8 } },
            React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[pin.method] || "var(--text-secondary)" } }),
            React.createElement("span", { style: { flex: 1, fontWeight: 600, fontSize: 14, color: col } },
                pin.label,
                isB && React.createElement("span", { style: { ...S.badge, background: chipColors("#f59e0b").bg, color: "#f59e0b" } }, "work"),
                isX && React.createElement("span", { style: { ...S.badge, background: chipColors("#a855f7").bg, color: "#a855f7" } }, "split"),
                cat && React.createElement("span", { title: cat.name, style: { display: "inline-flex", verticalAlign: "-2px", marginLeft: 6 } },
                    React.createElement(CategoryIcon, { icon: cat.icon, size: 13, color: "var(--text-tertiary)" }))),
            React.createElement("button", { style: { ...S.iconBtn, fontSize: 20, padding: "4px 6px" }, onClick: onEdit }, "\u270E"),
            React.createElement(ConfirmDeleteButton, { onConfirm: onDelete, style: { ...S.iconBtn, color: "#ef4444", fontSize: 20, padding: "4px 6px" } })),
        React.createElement("div", { style: { fontSize: 22, fontWeight: 800, letterSpacing: "-1px", color: isB ? "#f59e0b" : isX ? "#a855f7" : METHOD_COLOR[pin.method] || "var(--text-primary)", marginBottom: 4 } }, pin.amount ? fmt(pin.amount) : "—"),
        isScheduledPin(pin) && React.createElement("div", { style: { fontSize: 11, color: "#38bdf8", marginTop: 2 } },
            "\uD83D\uDCCC ",
            pin.freq === "weekly" ? `Every ${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][pin.day]}` : pin.freq === "daily" ? "Every day" : `Monthly · day ${pin.day}`,
            " \u00B7 in week log"),
        (pin.startDay || pin.endDay) && (() => {
            const today = dayKey(londonNow());
            const ended = pin.endDay && pin.endDay < today;
            const parts = [];
            if (pin.startDay)
                parts.push((pin.startDay > today ? "Starts " : "From ") + dayKeyLabel(pin.startDay));
            if (pin.endDay)
                parts.push((ended ? "Ended " : "Until ") + dayKeyLabel(pin.endDay));
            return React.createElement("div", { style: { fontSize: 11, color: ended ? "var(--text-muted)" : "var(--text-secondary)", marginTop: 2 } }, parts.join(" · "));
        })(),
        pin.note && React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 4 } }, pin.note)));
}
// ─── Method Selector ──────────────────────────────────────────────────────────
// The payment-type chooser used by both the log and pin modals. Renders the user's payment
// types (state.methods, via the module METHODS view) as a wrapping 4-col grid that scrolls when
// there are many, with a ▾ hint shown while more sit below the fold. Selected chip colours are
// derived from each type's single colour. `options` swaps in another list: Move passes payment
// types together with accounts for moves, which nothing else ever offers.
function MethodSelector({ value, onChange, dimmed, options }) {
    const list = options || METHODS;
    const ref = useRef(null);
    const [moreRight, setMoreRight] = useState(false);
    const check = () => { const el = ref.current; if (el)
        setMoreRight(el.scrollWidth - el.scrollLeft - el.clientWidth > 4); };
    useLayoutEffect(() => { check(); }, []); // measure before paint so the ▸ hint shows on first open
    return (React.createElement("div", { style: { position: "relative", marginBottom: 12, opacity: dimmed ? 0.4 : 1 } },
        React.createElement("div", { ref: ref, onScroll: check, style: { display: "flex", gap: 6, overflowX: "auto", scrollbarWidth: "none" } }, list.map(m => {
            const on = value === m.id;
            const c = chipColors(m.color);
            return React.createElement("button", { key: m.id, onClick: () => onChange(m.id), title: m.name, style: { flex: "0 0 calc((100% - 18px) / 4)", background: on ? c.bg : "var(--surface)", border: `1px solid ${on ? c.border : "var(--border)"}`, borderRadius: 8, color: on ? c.text : "var(--text-muted)", padding: "10px 2px", fontSize: 12, fontWeight: on ? 700 : 500, cursor: "pointer", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, m.name);
        })),
        moreRight && React.createElement("div", { "aria-hidden": "true", style: { position: "absolute", top: 0, bottom: 0, right: 0, width: 24, display: "flex", alignItems: "center", justifyContent: "flex-end", paddingRight: 2, pointerEvents: "none", color: "var(--text-tertiary)", fontSize: 12, background: "linear-gradient(to right, rgba(15,23,42,0), var(--surface) 70%)" } }, "\u25B8")));
}
// ─── Category Icon ────────────────────────────────────────────────────────────
// Renders a monochrome line icon from ICONS. `color` sets both stroke and fill (for the few
// icons with filled bits) via currentColor, so it reads white on a coloured circle or tinted
// inline. Falls back to the generic "tag" glyph for an unknown key.
function CategoryIcon({ icon, size = 24, color = "#fff", strokeWidth = 2 }) {
    const markup = ICONS[icon] || ICONS.tag;
    return React.createElement("svg", {
        width: size, height: size, viewBox: "0 0 24 24", fill: "none",
        stroke: "currentColor", strokeWidth, strokeLinecap: "round", strokeLinejoin: "round",
        style: { color, display: "block" }, "aria-hidden": "true",
        dangerouslySetInnerHTML: { __html: markup },
    });
}
// A scrollable grid of every available icon; `value` is the selected key, `onPick(key)` selects.
function IconPicker({ value, onPick }) {
    return (React.createElement("div", { style: { display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 6, maxHeight: 160, overflowY: "auto", padding: "2px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8 } }, ICON_KEYS.map(k => {
        const on = value === k;
        return (React.createElement("button", { key: k, onClick: () => onPick(k), title: k, style: { display: "flex", alignItems: "center", justifyContent: "center", padding: "9px 0", borderRadius: 8, cursor: "pointer", background: on ? "var(--surface-2)" : "transparent", border: `1px solid ${on ? "var(--border-strong)" : "transparent"}` } },
            React.createElement(CategoryIcon, { icon: k, size: 20, color: on ? "var(--text-heading)" : "var(--text-muted)" })));
    })));
}
// One editable row in the Settings categories list: colour swatch, an icon button that reveals
// an inline IconPicker, a name field, a remove button, and (when `onDragMouseDown`/`onDragTouchStart`
// are given) a drag handle. The handle sits in the same flex row as the ✕ button — rather than
// beside this whole component — so the two align on one baseline instead of drifting when the
// icon picker below expands. Owns its own icon-picker open state via the controlled `open`/`onToggle`
// props (only one row's icon picker is open at a time, coordinated by the parent).
function CategoryEditorRow({ cat, canDelete, lockReason, open, onToggle, onUpdate, onRemove, dragLabel, onDragMouseDown, onDragTouchStart }) {
    const group = categoryGroupOf(cat);
    return (React.createElement("div", { style: { marginBottom: 8 } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8 } },
            React.createElement("input", { type: "color", value: cat.color, onChange: e => onUpdate({ color: e.target.value }), "aria-label": `${cat.name} colour`, style: { width: 34, height: 34, padding: 2, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", cursor: "pointer", flexShrink: 0 } }),
            React.createElement("button", { onClick: onToggle, title: "Choose icon", "aria-label": `${cat.name} icon`, style: { width: 34, height: 34, borderRadius: "50%", background: cat.color, border: open ? "2px solid var(--text-heading)" : "1px solid var(--border)", display: "flex", alignItems: "center", justifyContent: "center", cursor: "pointer", flexShrink: 0, padding: 0 } },
                React.createElement(CategoryIcon, { icon: cat.icon, size: 18, color: readableIconColor(cat.color) })),
            React.createElement("input", { key: `cname-${cat.id}-${cat.name}`, defaultValue: cat.name, placeholder: "Name", onBlur: e => { const v = e.target.value.trim(); if (v && v !== cat.name)
                    onUpdate({ name: v });
                else if (!v)
                    e.target.value = cat.name; }, style: { ...S.input, marginBottom: 0, flex: 1 } }),
            React.createElement("button", { onClick: () => { if (canDelete)
                    onRemove(); }, disabled: !canDelete, title: lockReason, style: { ...S.iconBtn, color: canDelete ? "#ef4444" : "var(--border-strong)", cursor: canDelete ? "pointer" : "default", fontSize: 16, flexShrink: 0 } }, "\u2715"),
            onDragMouseDown && React.createElement("button", { style: S.dragHandle, "aria-label": dragLabel, onMouseDown: onDragMouseDown, onTouchStart: onDragTouchStart }, "\u2261")),
        React.createElement("div", { style: { display: "flex", gap: 4, marginTop: 4, marginLeft: 84 }, role: "group", "aria-label": `${cat.name} review group` }, SPEND_GROUPS.map(g => {
            const on = group === g.id;
            return React.createElement("button", { key: g.id, "aria-pressed": on, onClick: () => onUpdate({ group: on ? "" : g.id }), style: { flex: 1, background: on ? "var(--surface-2)" : "transparent", border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 6, color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "3px 2px", fontSize: 10, fontWeight: on ? 600 : 400, cursor: "pointer" } }, g.label);
        })),
        open && React.createElement("div", { style: { marginTop: 6 } },
            React.createElement(IconPicker, { value: cat.icon, onPick: k => { onUpdate({ icon: k }); onToggle(); } }))));
}
// ─── Payment Methods Settings Card ────────────────────────────────────────────
// The Settings card that lists, edits, adds, and removes payment types (state.methods).
// Every account id something logged names, live or archived: spends, pins, credits and both ends of a
// move. Such an account can't be removed, or what names it would be left pointing at nothing.
function usedAccountIds(state) {
    const used = new Set();
    [state, ...(state.monthHistory || [])].forEach(src => {
        (src.entries || []).forEach(e => used.add(e.method));
        (src.pins || []).forEach(p => used.add(p.method));
        (src.credits || []).forEach(c => { if (c.method)
            used.add(c.method); });
        (src.moves || []).forEach(m => { used.add(m.from); used.add(m.to); });
    });
    return used;
}
function PaymentMethodsSettingsCard({ state, dispatch }) {
    // Types with anything logged against them — spends, pins, credits or moves — can't be removed.
    const used = usedAccountIds(state);
    const setMethods = (ms) => dispatch({ type: "SETTINGS", patch: { methods: ms } });
    const update = (id, patch) => setMethods(state.methods.map(m => m.id === id ? { ...m, ...patch } : m));
    const remove = (id) => setMethods(state.methods.filter(m => m.id !== id));
    const add = () => setMethods([...state.methods, { id: genId(), name: "New card", color: "#60a5fa" }]);
    const anyInUse = state.methods.some(m => used.has(m.id));
    return (React.createElement("div", { style: S.settingsCard },
        React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Payment methods"),
        React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: -4, marginBottom: 10, lineHeight: 1.4 } }, "Under each, say which account it is \u2014 it goes into the spreadsheet export. Use the last four digits at most: the export isn't encrypted."),
        state.methods.map(m => {
            const canDelete = !used.has(m.id) && state.methods.length > 1;
            return (React.createElement("div", { key: m.id, style: { marginBottom: 10 } },
                React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8 } },
                    React.createElement("input", { type: "color", value: m.color, onChange: e => update(m.id, { color: e.target.value }), "aria-label": `${m.name} colour`, style: { width: 34, height: 34, padding: 2, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", cursor: "pointer", flexShrink: 0 } }),
                    React.createElement("input", { key: `mname-${m.id}-${m.name}`, defaultValue: m.name, placeholder: "Name", onBlur: e => { const v = e.target.value.trim(); if (v && v !== m.name)
                            update(m.id, { name: v });
                        else if (!v)
                            e.target.value = m.name; }, style: { ...S.input, marginBottom: 0, flex: 1 } }),
                    React.createElement("button", { onClick: () => { if (canDelete)
                            remove(m.id); }, disabled: !canDelete, title: used.has(m.id) ? "In use — can't remove" : (state.methods.length <= 1 ? "Keep at least one" : "Remove"), style: { ...S.iconBtn, color: canDelete ? "#ef4444" : "var(--border-strong)", cursor: canDelete ? "pointer" : "default", fontSize: 16, flexShrink: 0 } }, "\u2715")),
                React.createElement("div", { style: { display: "flex", gap: 6, marginTop: 4, marginLeft: 42 } },
                    React.createElement("input", { key: `macct-${m.id}-${m.account || ""}`, defaultValue: m.account || "", placeholder: "Which account, e.g. Club current \u00B7\u00B7 4821", "aria-label": `${m.name} account`, onBlur: e => { const v = e.target.value.trim(); if (v !== (m.account || ""))
                            update(m.id, { account: v }); }, style: { ...S.input, marginBottom: 0, flex: 1, minWidth: 0, fontSize: 12, padding: "6px 8px" } }),
                    React.createElement("select", { value: methodKindOf(m), "aria-label": `${m.name} account type`, onChange: e => update(m.id, { kind: e.target.value }), style: { ...S.input, marginBottom: 0, width: "auto", flexShrink: 0, fontSize: 12, padding: "6px 4px" } },
                        React.createElement("option", { value: "" }, "Type\u2026"),
                        ACCOUNT_KINDS.map(k => React.createElement("option", { key: k.id, value: k.id }, k.label))))));
        }),
        anyInUse && React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 2, marginBottom: 8 } }, "Types with logged transactions can't be removed."),
        React.createElement("button", { onClick: add, disabled: state.methods.length >= MAX_METHODS, style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%", marginTop: 4, opacity: state.methods.length >= MAX_METHODS ? 0.5 : 1, cursor: state.methods.length >= MAX_METHODS ? "default" : "pointer" } }, state.methods.length >= MAX_METHODS ? `Maximum ${MAX_METHODS} types` : "+ Add payment type")));
}
// ─── Accounts for Moves Settings Card ─────────────────────────────────────────
// Where money sits rather than gets spent (state.moveAccounts): Trading 212, a savings pot. Laid out
// like the payment types card. The cash in each, and what's held to come out, is kept on the Summary
// tab's cash card instead (see CashBufferCard), since it's updated far more often than this is.
function MoveAccountsSettingsCard({ state, dispatch }) {
    const accounts = state.moveAccounts || [];
    const used = usedAccountIds(state);
    const setAccounts = (as) => dispatch({ type: "SETTINGS", patch: { moveAccounts: as } });
    const update = (id, patch) => setAccounts(accounts.map(a => a.id === id ? { ...a, ...patch } : a));
    const remove = (id) => setAccounts(accounts.filter(a => a.id !== id));
    const add = () => setAccounts([...accounts, { id: genId(), name: "New account", color: "#0ea5e9", kind: "savings", held: [] }]);
    const small = { ...S.input, marginBottom: 0, fontSize: 12, padding: "6px 8px" };
    return (React.createElement("div", { style: S.settingsCard },
        React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Accounts for moves"),
        React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: -4, marginBottom: 10, lineHeight: 1.4 } }, "Where money sits rather than gets spent. These only appear when you choose Move, never as a payment type. Each gets a cash card on the Summary tab, where you keep its balance up to date."),
        accounts.map(a => {
            const canDelete = !used.has(a.id);
            return (React.createElement("div", { key: a.id, style: { marginBottom: 12 } },
                React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8 } },
                    React.createElement("input", { type: "color", value: a.color, onChange: e => update(a.id, { color: e.target.value }), "aria-label": `${a.name} colour`, style: { width: 34, height: 34, padding: 2, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", cursor: "pointer", flexShrink: 0 } }),
                    React.createElement("input", { key: `aname-${a.id}-${a.name}`, defaultValue: a.name, placeholder: "Name", onBlur: e => { const v = e.target.value.trim(); if (v && v !== a.name)
                            update(a.id, { name: v });
                        else if (!v)
                            e.target.value = a.name; }, style: { ...S.input, marginBottom: 0, flex: 1 } }),
                    React.createElement("button", { onClick: () => { if (canDelete)
                            remove(a.id); }, disabled: !canDelete, title: canDelete ? "Remove" : "Moves name this account — can't remove", style: { ...S.iconBtn, color: canDelete ? "#ef4444" : "var(--border-strong)", cursor: canDelete ? "pointer" : "default", fontSize: 16, flexShrink: 0 } }, "\u2715")),
                React.createElement("div", { style: { display: "flex", gap: 6, marginTop: 4, marginLeft: 42, alignItems: "center" } },
                    React.createElement("span", { style: { fontSize: 11, color: "var(--text-secondary)", flexShrink: 0 } }, "Account type"),
                    React.createElement("select", { value: methodKindOf(a), "aria-label": `${a.name} account type`, onChange: e => update(a.id, { kind: e.target.value }), style: { ...small, width: "auto", minWidth: 0, flex: "0 1 auto", padding: "6px 4px" } },
                        React.createElement("option", { value: "" }, "Type\u2026"),
                        ACCOUNT_KINDS.map(k => React.createElement("option", { key: k.id, value: k.id }, k.label))))));
        }),
        accounts.length === 0 && React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)", marginBottom: 8 } }, "None yet. Add Trading 212 or a savings pot to move money into it."),
        React.createElement("button", { onClick: add, disabled: accounts.length >= MAX_MOVE_ACCOUNTS, style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%", marginTop: 4, opacity: accounts.length >= MAX_MOVE_ACCOUNTS ? 0.5 : 1, cursor: accounts.length >= MAX_MOVE_ACCOUNTS ? "default" : "pointer" } }, accounts.length >= MAX_MOVE_ACCOUNTS ? `Maximum ${MAX_MOVE_ACCOUNTS} accounts` : "+ Add account")));
}
// ─── Categories Settings Card ─────────────────────────────────────────────────
// The Settings card that lists, edits, adds/removes, and reorders spending categories, plus the
// category-prompt toggle. Categories have no separate `order` field — a category's position in
// state.categories IS its order (used by both this list and the CategoryPicker grid) — so a
// completed drag just persists the reordered array directly.
function CategoriesSettingsCard({ state, dispatch }) {
    const categories = state.categories;
    // Every category id referenced by a live or archived entry OR pin — such categories can't be
    // removed (pins carry a category too, so a pin-only category must lock just like an entry does).
    const used = new Set();
    [state, ...(state.monthHistory || [])].forEach(src => {
        (src.entries || []).forEach(e => { if (e.category)
            used.add(e.category); });
        (src.pins || []).forEach(p => { if (p.category)
            used.add(p.category); });
    });
    const setCats = (cs) => dispatch({ type: "SETTINGS", patch: { categories: cs } });
    const update = (id, patch) => setCats(categories.map(c => c.id === id ? { ...c, ...patch } : c));
    const remove = (id) => { setOpenIconCat(null); setCats(categories.filter(c => c.id !== id)); };
    const add = () => setCats([...categories, { id: genId(), name: "New category", icon: "tag", color: "#60a5fa" }]);
    const anyInUse = categories.some(c => used.has(c.id));
    const [openIconCat, setOpenIconCat] = useState(null); // id of the category whose icon picker is open (only one at a time)
    const [dragId, setDragId] = useState(null); // id of the category being dragged, or null
    const [dragList, setDragList] = useState(null); // working category order during a drag, else null
    const dragIdRef = useRef(null);
    const dragListRef = useRef(null);
    const rowRefs = useRef({}); // category id -> row DOM node, for hit-testing during drag
    // During a drag, render the live working order; otherwise the stored order.
    const renderCats = dragList || categories;
    // Hand-rolled drag reorder — same mechanic as the Week page's transaction list (WeekPanel):
    // on each move, hit-test the pointer against the other rows' midpoints to find the drop index.
    function beginDrag(clientY, cat, isTouch) {
        dragIdRef.current = cat.id;
        dragListRef.current = categories;
        setDragId(cat.id);
        setDragList(categories);
        const move = (y) => {
            const prev = dragListRef.current;
            const id = dragIdRef.current;
            const without = prev.filter(c => c.id !== id);
            let to = without.length;
            for (let i = 0; i < without.length; i++) {
                const el = rowRefs.current[without[i].id];
                if (!el)
                    continue;
                const r = el.getBoundingClientRect();
                if (y < r.top + r.height / 2) {
                    to = i;
                    break;
                }
            }
            const moved = prev.find(c => c.id === id);
            const next = without.slice();
            next.splice(to, 0, moved);
            if (next.some((c, i) => c.id !== prev[i].id)) {
                dragListRef.current = next;
                setDragList(next);
            }
        };
        const onTouchMove = (e) => { e.preventDefault(); move(e.touches[0].clientY); };
        const onMouseMove = (e) => move(e.clientY);
        const end = () => {
            window.removeEventListener("touchmove", onTouchMove);
            window.removeEventListener("touchend", end);
            window.removeEventListener("mousemove", onMouseMove);
            window.removeEventListener("mouseup", end);
            if (dragListRef.current)
                setCats(dragListRef.current);
            dragIdRef.current = null;
            dragListRef.current = null;
            setDragId(null);
            setDragList(null);
        };
        if (isTouch) {
            window.addEventListener("touchmove", onTouchMove, { passive: false });
            window.addEventListener("touchend", end);
        }
        else {
            window.addEventListener("mousemove", onMouseMove);
            window.addEventListener("mouseup", end);
        }
    }
    return (React.createElement("div", { style: S.settingsCard },
        React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10, gap: 8 } },
            React.createElement("div", null,
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase" } }, "Spending categories"),
                React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)", marginTop: 2 } }, "Ask for a category after logging a spend"),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 4, lineHeight: 1.4 } }, "The chips under each one say which part of a monthly review it counts towards \u2014 set once here, never asked when logging.")),
            React.createElement(ToggleSwitch, { on: state.categoryPrompt, onToggle: () => dispatch({ type: "SETTINGS", patch: { categoryPrompt: !state.categoryPrompt } }), ariaLabel: "Toggle category prompt", thumbOn: "\uD83C\uDFF7\uFE0F", thumbOff: "\u2715" })),
        renderCats.map(c => (React.createElement("div", { key: c.id, ref: el => { if (el)
                rowRefs.current[c.id] = el;
            else
                delete rowRefs.current[c.id]; }, style: dragId === c.id ? S.rowDragging : undefined },
            React.createElement(CategoryEditorRow, { cat: c, canDelete: !used.has(c.id) && categories.length > 1, lockReason: used.has(c.id) ? "In use — can't remove" : (categories.length <= 1 ? "Keep at least one" : "Remove"), open: openIconCat === c.id, onToggle: () => setOpenIconCat(prev => prev === c.id ? null : c.id), onUpdate: patch => update(c.id, patch), onRemove: () => remove(c.id), dragLabel: `Drag ${c.name} to reorder`, onDragMouseDown: (e) => { e.preventDefault(); e.stopPropagation(); beginDrag(e.clientY, c, false); }, onDragTouchStart: (e) => { e.stopPropagation(); beginDrag(e.touches[0].clientY, c, true); } })))),
        anyInUse && React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 2, marginBottom: 8 } }, "Categories used by a logged spend can't be removed."),
        React.createElement("button", { onClick: add, disabled: categories.length >= MAX_CATEGORIES, style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%", marginTop: 4, opacity: categories.length >= MAX_CATEGORIES ? 0.5 : 1, cursor: categories.length >= MAX_CATEGORIES ? "default" : "pointer" } }, categories.length >= MAX_CATEGORIES ? `Maximum ${MAX_CATEGORIES} categories` : "+ Add category")));
}
// ─── Customise Modal ──────────────────────────────────────────────────────────
// Groups the settings that shape how the app *looks* — theme, payment types, and spending
// categories — behind one "Customisation" entry point in Settings, so the main Settings list
// stays short. Content scrolls internally (capped below the viewport) so the modal sheet never
// grows taller than the screen, however many payment types or categories are added.
function CustomiseModal({ state, dispatch, onClose }) {
    return (React.createElement(Modal, { onClose: onClose, title: "Customisation" },
        React.createElement("div", { style: { maxHeight: "70vh", overflowY: "auto" } },
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between" } },
                    React.createElement("div", null,
                        React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 2, textTransform: "uppercase" } }, "Appearance"),
                        React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)" } },
                            state.theme === "light" ? "Light" : "Dark",
                            " mode")),
                    React.createElement(ThemeToggle, { theme: state.theme || "dark", onToggle: () => {
                            const next = state.theme === "light" ? "dark" : "light";
                            dispatch({ type: "SETTINGS", patch: { theme: next } });
                            // Mirror the choice into the unencrypted pre-unlock preference (crypto.js reads this
                            // for the lock/setup screens, which can't see the encrypted state.theme) so the lock
                            // screen doesn't show a stale theme after this change.
                            try {
                                localStorage.setItem("spendtracker_pretheme", next);
                            }
                            catch { }
                        } }))),
            React.createElement("div", { style: S.settingsCard },
                React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
                    React.createElement("div", null,
                        React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase" } }, "Descriptions"),
                        React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)", marginTop: 2 } }, "Show a description field when logging or editing a spend")),
                    React.createElement(ToggleSwitch, { on: state.descriptionPrompt, onToggle: () => dispatch({ type: "SETTINGS", patch: { descriptionPrompt: !state.descriptionPrompt } }), ariaLabel: "Toggle description field", thumbOn: "\uD83D\uDCDD", thumbOff: "\u2715" }))),
            React.createElement(PaymentMethodsSettingsCard, { state: state, dispatch: dispatch }),
            React.createElement(MoveAccountsSettingsCard, { state: state, dispatch: dispatch }),
            React.createElement(CategoriesSettingsCard, { state: state, dispatch: dispatch }))));
}
// ─── Category Picker ──────────────────────────────────────────────────────────
// A Monzo-style grid of round category tiles (a white line-icon on a coloured circle). Shown in
// place of the keypad after logging a spend, and inline in the edit view. `value` is a category
// id or null (None). Selecting calls `onPick(id | null)`. `onCreate(cat)` appends a new custom
// category. `onBack`, when given, renders a back affordance that returns without picking.
function CategoryPicker({ categories, value, onPick, onCreate, onBack }) {
    const [creating, setCreating] = useState(false);
    const [name, setName] = useState("");
    const [icon, setIcon] = useState("tag");
    const [color, setColor] = useState("#60a5fa");
    const full = categories.length >= MAX_CATEGORIES;
    const tile = (bg, border, content, label, on, onClick, key) => (React.createElement("button", { key: key, onClick: onClick, title: label, style: { background: "none", border: "none", padding: 0, cursor: "pointer", display: "flex", flexDirection: "column", alignItems: "center", gap: 6 } },
        React.createElement("span", { style: { position: "relative", width: 58, height: 58, borderRadius: "50%", background: bg, border: `2px solid ${on ? "var(--text-heading)" : border}`, display: "flex", alignItems: "center", justifyContent: "center", boxShadow: on ? "0 0 0 2px var(--surface), 0 0 0 4px var(--text-heading)" : "none" } },
            content,
            on && React.createElement("span", { style: { position: "absolute", top: -2, right: -2, width: 18, height: 18, borderRadius: "50%", background: "var(--text-heading)", color: "var(--surface)", fontSize: 11, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center" } }, "\u2713")),
        React.createElement("span", { style: { fontSize: 11, color: on ? "var(--text-heading)" : "var(--text-muted)", fontWeight: on ? 700 : 500, textAlign: "center", maxWidth: 70, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, label)));
    if (creating) {
        const createCategory = () => {
            if (!name.trim())
                return;
            const cat = { id: genId(), name: name.trim(), icon, color };
            onCreate(cat);
            onPick(cat.id);
        };
        return (React.createElement("div", null,
            React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", fontWeight: 600, marginBottom: 10 } }, "New category"),
            React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 10 } },
                React.createElement("span", { style: { width: 40, height: 40, borderRadius: "50%", background: color, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 } },
                    React.createElement(CategoryIcon, { icon: icon, size: 22, color: readableIconColor(color) })),
                React.createElement("input", { type: "color", value: color, onChange: e => setColor(e.target.value), "aria-label": "Category colour", style: { width: 34, height: 34, padding: 2, border: "1px solid var(--border)", borderRadius: 8, background: "var(--surface)", cursor: "pointer", flexShrink: 0 } }),
                React.createElement("input", { value: name, onChange: e => setName(e.target.value), onKeyDown: e => { if (e.key === "Enter")
                        createCategory(); }, placeholder: "Name e.g. Coffee", autoFocus: true, style: { ...S.input, marginBottom: 0, flex: 1 } })),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginBottom: 6 } }, "Icon"),
            React.createElement("div", { style: { marginBottom: 10 } },
                React.createElement(IconPicker, { value: icon, onPick: setIcon })),
            React.createElement("div", { style: { display: "flex", gap: 8 } },
                React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setCreating(false) }, "Cancel"),
                React.createElement("button", { style: { ...S.btn, background: "#0369a1", flex: 1, opacity: name.trim() ? 1 : 0.5 }, disabled: !name.trim(), onClick: createCategory }, "Create"))));
    }
    return (React.createElement("div", null,
        React.createElement("div", { style: { display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12, justifyItems: "center", maxHeight: 300, overflowY: "auto" } },
            tile("var(--surface)", "var(--border-strong)", React.createElement("span", { style: { color: "var(--text-muted)", fontSize: 20 } }, "\u2205"), "None", value == null, () => onPick(null), "none"),
            categories.map(c => tile(c.color, c.color, React.createElement(CategoryIcon, { icon: c.icon, size: 26, color: readableIconColor(c.color) }), c.name, value === c.id, () => onPick(c.id), c.id)),
            !full && tile("var(--surface)", "var(--border-strong)", React.createElement("span", { style: { color: "var(--text-secondary)", fontSize: 26, fontWeight: 300 } }, "+"), "Create", false, () => setCreating(true), "create")),
        onBack && React.createElement("button", { style: { background: "none", border: "none", color: "var(--text-secondary)", fontSize: 13, cursor: "pointer", padding: "12px 0 0", width: "100%" }, onClick: onBack }, "\u2190 Back")));
}
// ─── Entry Modal ──────────────────────────────────────────────────────────────
function EntryModal({ weekIndex, weeks, periodLabel, countIn, edit, prefill, defaultMethod, categories, categoryPrompt, descriptionPrompt, owedRows, onAddCategory, onSave, onSaveCredit, onSaveMove, onUpdate, onUpdateCredit, onDeleteEntry, onClose }) {
    const editEntry = edit && edit.kind === "entry" ? edit.data : null;
    const editCredit = edit && edit.kind === "credit" ? edit.data : null;
    // A split (both halves) edited as one unit — its own self-contained editor further down.
    const editSplit = edit && edit.kind === "split" ? edit.data : null;
    const splitRef = editSplit ? (editSplit.your || editSplit.their) : null; // for seeding shared fields
    const editData = editEntry || editCredit;
    const isEdit = !!editData;
    // A split's two halves must keep summing to the original total, so editing one can't change
    // its amount — the card/note stay editable, the amount is locked.
    const isSplitEdit = !!(editEntry && editEntry.splitGroupId);
    // The amount is an integer number of pence, filled in from the right (calculator style), so the
    // decimal never has to be typed: tap 1-2-5-0 → £12.50. Starts at £0.00. Prefilled when editing.
    // `prefill` seeds a NEW entry from somewhere else in the app — currently a statement row the
    // reconciliation screen found nothing logged against. It fills the sheet in; it does not save.
    const [cents, setCents] = useState(() => editData ? Math.round(editData.amount * 100)
        : (prefill && prefill.amount ? Math.round(prefill.amount * 100) : 0));
    // Which DAY a new entry is logged to, as a "YYYY-MM-DD" key. Seeds to today when today falls in
    // the week the modal was opened for, otherwise that week's last day — so the quick-add ＋ lands
    // on today, while "Log spend" on some other week lands in the week you actually tapped. Seeded
    // fresh every open (the modal is remounted per open), so a chosen day never persists across opens.
    const [selectedDay, setSelectedDay] = useState(() => {
        // A prefilled day wins: the statement says when the money actually left.
        if (prefill && prefill.day && filingWeekFor(weeks, prefill.day))
            return prefill.day;
        const w = (weeks || []).find(x => x.index === weekIndex) || (weeks || [])[0];
        if (!w || !w.days.length)
            return null;
        const today = todayDayKey(weeks);
        if (today && w.days.some(d => dayKey(d) === today))
            return today;
        return dayKey(w.days[w.days.length - 1]);
    });
    const [dayPickerOpen, setDayPickerOpen] = useState(false);
    // Which week the open picker is showing. Null = follow the selected day; stepping with ‹ › sets
    // an override so another week can be browsed, and picking a day clears it again.
    const [pickerWeekOverride, setPickerWeekOverride] = useState(null);
    // The week is DERIVED from the chosen day and never stored separately — one control, so the two
    // can't contradict each other and a dated entry can't be filed outside its own day's week. The one
    // exception is a day just before the period starts, which counts in week one (see filingWeekFor).
    // Falls back to the opening week only if there's no usable day (a period with no days can't happen).
    const selectedWeek = filingWeekFor(weeks, selectedDay) || weekIndex;
    const datedEarlier = !isEdit && !!selectedDay && !!(weeks || []).length && selectedDay < dayKey(weeks[0].start);
    // Adding from a statement, a day close to a payday could count in the period it was bought in or
    // the one after. Offered only when there really are two; worked out from the day in hand, so a
    // period that can't take it is never on offer.
    const countInOptions = countIn && !isEdit ? countIn.periods.filter(p => filingWeekFor(p.weeks, selectedDay)) : [];
    // Fall back to the first method if the seeded id no longer exists (e.g. its type was removed).
    const [method, setMethod] = useState(() => {
        // A credit logged before credits carried a card has none, and nothing here can honestly guess
        // which it was. Leave it unset — null, not a default — so opening the credit and saving it
        // can't quietly stamp it with whichever card happens to be the current default.
        if (editCredit)
            return (editCredit.method && METHOD_NAME[editCredit.method]) ? editCredit.method : null;
        const seed = editEntry ? editEntry.method
            : (splitRef ? splitRef.method : ((prefill && prefill.method) || defaultMethod));
        return METHOD_NAME[seed] ? seed : METHODS[0].id;
    });
    // Editing an older credit with no kind leaves it unpicked: nothing here knows what it was, and
    // saving without choosing must not stamp the default onto it.
    const [creditKind, setCreditKind] = useState(() => editCredit ? (editCredit.kind || null) : "refund");
    // Owed items this credit pays back (entry ids). Offered from the outstanding Owed list, plus
    // whatever this credit already settled, so editing it can untick them.
    const [repays, setRepays] = useState(() => (editCredit && editCredit.repays) || []);
    // A move between your own accounts: `method` is where it came from, `moveTo` where it went.
    const [moveTo, setMoveTo] = useState(null);
    const [movePurpose, setMovePurpose] = useState("saving");
    const isMoveAccount = (id) => MOVE_ACCOUNTS.some(a => a.id === id);
    const repayOptions = repayOptionsFor(owedRows, editCredit, (editCredit && editCredit.day) || selectedDay);
    // An older credit already ticked against Owed items keeps its list, whatever its (retired) kind,
    // so opening and saving it can't silently untick them.
    const alreadyLinked = !!(editCredit && editCredit.repays && editCredit.repays.length);
    const offersRepay = repayOptions.length > 0 &&
        (REPAYMENT_CREDIT_KINDS.includes(creditKind) || (alreadyLinked && creditKind === editCredit.kind));
    // The kind chips: the two on offer, plus an older credit's own retired kind so it isn't lost.
    const retiredKind = editCredit && RETIRED_CREDIT_KINDS.find(k => k.id === editCredit.kind);
    const kindChoices = retiredKind ? [...CREDIT_KINDS, retiredKind] : CREDIT_KINDS;
    // What gets stored on the credit: only ids still on offer, and the whole amount as paid back.
    function repayFields() {
        const ids = offersRepay ? repays.filter(id => repayOptions.some(r => r.entry.id === id)) : [];
        return repayFieldsFor(amount, ids);
    }
    const [type, setType] = useState(() => editCredit ? "credit" : (editEntry ? editEntry.type : ((prefill && prefill.type) || "personal")));
    const [note, setNote] = useState(() => editData ? (editData.label || "") : (splitRef ? (splitRef.label || "") : ((prefill && prefill.label) || "")));
    const [flash, setFlash] = useState(null);
    // The chosen category id (or null = None). Seeds from the edited entry (or a split's personal half).
    const [category, setCategory] = useState(() => (editEntry && editEntry.category) || (editSplit && editSplit.your && editSplit.your.category) || null);
    // After ↵ on a categorisable spend, we stash the built entry here and swap the keypad for the
    // category grid; selecting a category commits the save. Null the rest of the time.
    const [pendingSave, setPendingSave] = useState(null);
    // In edit mode, an inline category picker toggled from the Category row.
    const [editPickCat, setEditPickCat] = useState(false);
    // Split flow: null (not splitting) → "total" (entering the full amount) → "theirs" (entering the portion that isn't yours)
    const [splitStage, setSplitStage] = useState(null);
    const [splitTotal, setSplitTotal] = useState(0);
    // Unified split editor: the whole total and the "not yours" portion are both editable (your share
    // is derived), sharing one keypad via the active field. Seeded from the two existing halves.
    const [totalCents, setTotalCents] = useState(() => editSplit ? Math.round(((editSplit.your ? editSplit.your.amount : 0) + (editSplit.their ? editSplit.their.amount : 0)) * 100) : 0);
    const [theirsCents, setTheirsCents] = useState(() => editSplit ? Math.round((editSplit.their ? editSplit.their.amount : 0) * 100) : 0);
    const [activeField, setActiveField] = useState("total"); // "total" | "theirs"
    // Preserve the page's scroll position across the edit. The window is what scrolls (the week/summary
    // list isn't its own scroll container), and opening/closing this fixed bottom-sheet otherwise leaves
    // the browser scrolled to the bottom. Pin the body while the sheet is open, then restore the exact
    // offset on close. useLayoutEffect captures scrollY before paint, i.e. before any native jump.
    useLayoutEffect(() => {
        const scrollY = window.scrollY;
        const body = document.body;
        const prev = { position: body.style.position, top: body.style.top, left: body.style.left, right: body.style.right, width: body.style.width };
        body.style.position = "fixed";
        body.style.top = `-${scrollY}px`;
        body.style.left = "0";
        body.style.right = "0";
        body.style.width = "100%";
        return () => {
            body.style.position = prev.position;
            body.style.top = prev.top;
            body.style.left = prev.left;
            body.style.right = prev.right;
            body.style.width = prev.width;
            window.scrollTo(0, scrollY);
        };
    }, []);
    const amount = cents / 100;
    const displayStr = amount.toFixed(2);
    const creditColors = chipColors("#22c55e");
    const splitColors = chipColors("#a855f7");
    const mc = type === "credit" ? creditColors : type === "split" ? splitColors : chipColors(METHOD_COLOR[method] || "#60a5fa");
    function pressDigit(d) {
        if (isSplitEdit)
            return; // amount locked while editing a split half
        setCents(prev => {
            const next = d === "00" ? prev * 100 : prev * 10 + Number(d);
            return next > 99999999 ? prev : next; // cap at £999,999.99
        });
    }
    function pressDelete() {
        if (isSplitEdit)
            return;
        setCents(prev => Math.floor(prev / 10));
    }
    // Split editor: digits/delete drive whichever amount field is active (Total or Not yours).
    function splitPress(d) {
        const set = activeField === "theirs" ? setTheirsCents : setTotalCents;
        set(prev => { const next = d === "00" ? prev * 100 : prev * 10 + Number(d); return next > 99999999 ? prev : next; });
    }
    function splitDelete() {
        const set = activeField === "theirs" ? setTheirsCents : setTotalCents;
        set(prev => Math.floor(prev / 10));
    }
    // Save the unified split editor. Recomputes your share from total − theirs and writes both halves.
    // Degenerate results collapse cleanly: theirs = 0 → a plain personal entry; theirs = total → a
    // plain excluded entry (the splitGroupId is dropped so it stops rendering as a split).
    function saveSplit() {
        const total = totalCents / 100;
        if (total <= 0)
            return;
        const theirs = +(Math.min(theirsCents, totalCents) / 100).toFixed(2);
        const yours = +(total - theirs).toFixed(2);
        const g = editSplit;
        const label = note.trim();
        const base = g.their || g.your; // reuse the group's week/date/order/id
        const stripSplit = (e) => { const { splitGroupId, ...rest } = e; return rest; };
        const mkHalf = (t, amt, cat) => ({ id: genId(), amount: amt, label, note: label, method, type: t, weekIndex: base.weekIndex, date: base.date, order: base.order, splitGroupId: g.groupId, ...(cat ? { category: cat } : {}) });
        if (yours > 0 && theirs > 0) {
            // A genuine split: keep both halves under the group id.
            if (g.their)
                onUpdate({ ...g.their, amount: theirs, label, note: label, method });
            else
                onSave(mkHalf("excluded", theirs));
            if (g.your)
                onUpdate({ ...g.your, amount: yours, label, note: label, method, category: category || undefined });
            else
                onSave(mkHalf("personal", yours, category || undefined));
        }
        else if (theirs === 0) {
            // Whole amount is yours now → collapse to a single personal entry.
            if (g.their)
                onDeleteEntry(g.their.id);
            if (g.your)
                onUpdate({ ...stripSplit(g.your), amount: total, label, note: label, method, type: "personal", category: category || undefined });
            else
                onSave({ id: genId(), amount: total, label, note: label, method, type: "personal", weekIndex: base.weekIndex, date: base.date, order: base.order, ...(category ? { category } : {}) });
        }
        else {
            // Whole amount is someone else's → collapse to a single excluded (reimbursable) entry.
            if (g.your)
                onDeleteEntry(g.your.id);
            if (g.their)
                onUpdate({ ...stripSplit(g.their), amount: total, label, note: label, method, type: "excluded" });
            else
                onSave({ id: genId(), amount: total, label, note: label, method, type: "excluded", weekIndex: base.weekIndex, date: base.date, order: base.order });
        }
        onClose();
    }
    function resetAfterSave() {
        setCents(0);
        setCreditKind("refund"); // every new credit starts on Refund / repaid, even mid-session
        setNote("");
        setSplitStage(null);
        setSplitTotal(0);
        setCategory(null);
    }
    function selectType(v) {
        setType(v);
        // An account for moves can only be the From of a move. Leaving Move with one picked would let a
        // spend or credit be saved against Trading 212 without its chip even showing as selected.
        if (v !== "move" && isMoveAccount(method))
            setMethod(METHOD_NAME[defaultMethod] ? defaultMethod : METHODS[0].id);
        // Changing type away from split mid-flow cancels the split
        if (v !== "split") {
            setSplitStage(null);
            setSplitTotal(0);
        }
        else {
            setSplitStage("total");
            setCents(0);
        }
    }
    // Commit a stashed save once its category is chosen (or None). A pending save is either a
    // single entry (`{kind:"entry", entry, flash}`) or a split pair (`{kind:"split", your, their,
    // flash}`) — the category lands only on the *personal* portion; the excluded half isn't yours.
    function commitPending(save, catId) {
        if (save.kind === "split") {
            if (save.your)
                onSave(catId ? { ...save.your, category: catId } : save.your);
            onSave(save.their);
        }
        else {
            onSave(catId ? { ...save.entry, category: catId } : save.entry);
        }
        setPendingSave(null);
        setFlash(save.flash);
        setTimeout(() => setFlash(null), 900);
        resetAfterSave();
    }
    function pressEnter() {
        if (amount <= 0)
            return;
        // Belt and braces for selectType's reset: nothing but a move may name an account for moves.
        if (type !== "move" && isMoveAccount(method))
            return;
        // Editing an existing item: write the change back in place, keeping id/date/week/split.
        if (isEdit) {
            if (editCredit) {
                onUpdateCredit({ ...editCredit, amount, label: note.trim(), method: method || undefined, ...(creditKind ? { kind: creditKind } : {}), ...repayFields() });
            }
            else {
                // Personal entries carry the (possibly changed) category; other kinds keep none.
                onUpdate({ ...editEntry, amount: isSplitEdit ? editEntry.amount : amount, label: note.trim(), note: note.trim(), method, type, category: (type === "personal" && !isSplitEdit) ? (category || undefined) : undefined });
            }
            onClose();
            return;
        }
        if (type === "split") {
            if (splitStage === "total") {
                // Move to step 2: capture the portion that isn't yours
                setSplitTotal(amount);
                setCents(0);
                setSplitStage("theirs");
                return;
            }
            if (splitStage === "theirs") {
                const theirPortion = Math.min(amount, splitTotal);
                const yourPortion = +(splitTotal - theirPortion).toFixed(2);
                const groupId = Math.random().toString(36).slice(2);
                const baseDate = new Date().toISOString();
                // Both halves share one `order` (as they share `baseDate`) so the pair stays adjacent
                // and moves as a single unit when the list is sorted or hand-reordered.
                const baseOrder = Date.now();
                // The "not yours" portion is excluded from your spend total — same bucket as shared/split pins.
                // This covers both work reimbursement and splitting a tab with friends; neither should
                // touch your remaining budget, and neither should be conflated with actual work expenses.
                const your = yourPortion > 0 ? { id: Math.random().toString(36).slice(2), amount: yourPortion, label: note.trim(), note: note.trim(), method, type: "personal", weekIndex: selectedWeek, day: selectedDay || undefined, date: baseDate, order: baseOrder, splitGroupId: groupId } : null;
                const their = { id: Math.random().toString(36).slice(2), amount: theirPortion, label: note.trim(), note: note.trim(), method, type: "excluded", weekIndex: selectedWeek, day: selectedDay || undefined, date: baseDate, order: baseOrder, splitGroupId: groupId };
                const save = { kind: "split", your, their, flash: { amount: splitTotal, split: true } };
                // Offer categorisation of the personal portion when there is one and the prompt is on.
                if (categoryPrompt && your) {
                    setPendingSave(save);
                    return;
                }
                commitPending(save, null);
                return;
            }
        }
        if (type === "move") {
            if (!method || !moveTo || method === moveTo)
                return;
            onSaveMove({ id: Math.random().toString(36).slice(2), amount, from: method, to: moveTo, purpose: movePurpose,
                label: note.trim(), weekIndex: selectedWeek, day: selectedDay || undefined, date: new Date().toISOString(), order: Date.now() });
            setFlash({ amount, credit: true });
            setTimeout(() => setFlash(null), 900);
            resetAfterSave();
            return;
        }
        if (type === "credit") {
            // `method` matters: a refund lands on a specific card, so without it a credit can't be
            // reconciled against that card's statement. The selector above was already being shown and
            // its choice quietly discarded.
            onSaveCredit({ id: Math.random().toString(36).slice(2), amount, label: note.trim(), method, kind: creditKind || "refund", weekIndex: selectedWeek, day: selectedDay || undefined, from: "", date: new Date().toISOString(), order: Date.now(), ...repayFields() });
            setRepays([]);
            setFlash({ amount, credit: true });
            setTimeout(() => setFlash(null), 900);
            resetAfterSave();
            return;
        }
        const entry = { id: Math.random().toString(36).slice(2), amount, label: note.trim(), note: note.trim(), method, type, weekIndex: selectedWeek, day: selectedDay || undefined, date: new Date().toISOString(), order: Date.now() };
        // Personal spends get the category prompt (when enabled); work expenses skip it.
        if (categoryPrompt && type === "personal") {
            setPendingSave({ kind: "entry", entry, flash: { amount, method } });
            return;
        }
        commitPending({ kind: "entry", entry, flash: { amount, method } }, null);
    }
    const digits = [[7, 8, 9], [4, 5, 6], [1, 2, 3], ["00", 0, "⌫"]];
    const subheading = { fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, fontWeight: 500 };
    // In edit mode, only offer the classifications it makes sense to switch between: a normal entry
    // can flip personal↔work; a split half or a credit keeps its kind (so its bucket stays coherent).
    const classOptions = isEdit
        ? (editCredit || isSplitEdit ? [] : [["personal", "Personal"], ["business", "Work"]])
        : [["personal", "Personal"], ["business", "Work"], ["credit", "Credit"], ["split", "Split"]].concat(onSaveMove ? [["move", "Move"]] : []);
    // What to show above the number display: the split steps, or a locked hint when editing a split.
    let displayCaption = null;
    if (type === "split" && splitStage === "total")
        displayCaption = "Total amount";
    if (type === "split" && splitStage === "theirs")
        displayCaption = `Not yours, of ${fmt(splitTotal)}`;
    if (isSplitEdit)
        displayCaption = "Split amount — locked";
    // Enter-key glyph changes on the first split step since it advances rather than saves
    const enterGlyph = type === "split" && splitStage === "total" ? "→" : "↵";
    // When logging (not editing), the title carries a day picker so a cost can be dropped on any day
    // of the period — not just today. It reads "Today" in the common case rather than the date, since
    // that's the 90% path and scans faster. Editing keeps a plain title (a row's day can't change:
    // its week is fixed, and changing the day would mean re-deriving the week under the entry).
    const todayKey = todayDayKey(weeks);
    const dayLabel = !selectedDay ? "day" : (selectedDay === todayKey ? "Today" : dayKeyLabel(selectedDay));
    const title = isEdit ? (editCredit ? "Edit credit" : "Edit spend") : (React.createElement("span", { style: { display: "inline-flex", alignItems: "center", gap: 6 } },
        "Log \u00B7",
        React.createElement("button", { onClick: () => setDayPickerOpen(o => !o), style: S.daySelectBtn },
            dayLabel,
            " ",
            React.createElement("span", { style: { fontSize: 10, opacity: 0.7 } }, dayPickerOpen ? "▴" : "▾"))));
    // The expanded picker: one chip per day of the shown week, aligned to weekday columns so a
    // partial week (the first week of a period starts on payday, mid-week) still lines up under the
    // right headings instead of sliding left. ‹ › step whole weeks, so filing into another week is
    // never lost by dropping the old week select.
    // Stepping back past week one reaches the last days before the period, for a spend that was still
    // pending when it started.
    const pickerPages = [...earlierWeeks(weeks), ...(weeks || [])];
    const pickerWeek = pickerWeekOverride != null
        ? pickerPages.find(w => w.index === pickerWeekOverride)
        : (pickerPages.find(w => w.days.some(d => dayKey(d) === selectedDay)) || pickerPages.find(w => w.index === selectedWeek));
    const dayPicker = (!isEdit && dayPickerOpen && pickerWeek) ? (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: 10, marginBottom: 12 } },
        React.createElement("div", { style: { display: "flex", gap: 4, marginBottom: 8 } },
            Array.from({ length: weekCol(pickerWeek.days[0]) }).map((_, i) => React.createElement("div", { key: "sp" + i, style: { flex: 1 } })),
            pickerWeek.days.map(d => {
                const k = dayKey(d);
                const active = k === selectedDay;
                return (React.createElement("button", { key: k, onClick: () => { setSelectedDay(k); setPickerWeekOverride(null); setDayPickerOpen(false); }, style: { ...S.dayChip, ...(active ? S.dayChipActive : {}), ...(!active && k === todayKey ? S.dayChipToday : {}) } },
                    React.createElement("div", { style: { fontSize: 9, opacity: 0.75, textTransform: "uppercase" } }, dayName(d)),
                    React.createElement("div", { style: { fontSize: 14, fontWeight: 700 } }, d.getDate())));
            }),
            Array.from({ length: 6 - weekCol(pickerWeek.days[pickerWeek.days.length - 1]) }).map((_, i) => React.createElement("div", { key: "tp" + i, style: { flex: 1 } }))),
        React.createElement("div", { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 } },
            React.createElement("button", { style: S.dayStepBtn, "aria-label": "Earlier week", disabled: pickerWeek.index <= pickerPages[0].index, onClick: () => setPickerWeekOverride(pickerWeek.index - 1) }, "\u2039"),
            React.createElement("span", { style: { fontSize: 11, color: "var(--text-secondary)", textAlign: "center", flex: 1 } },
                pickerWeek.earlier ? "Before this period" : `Week ${pickerWeek.index}`,
                " \u00B7 ",
                dateStr(pickerWeek.start),
                "\u2013",
                dateStr(pickerWeek.end)),
            React.createElement("button", { style: S.dayStepBtn, "aria-label": "Later week", disabled: pickerWeek.index >= pickerPages[pickerPages.length - 1].index, onClick: () => setPickerWeekOverride(pickerWeek.index + 1) }, "\u203A")))) : null;
    // After ↵ on a categorisable spend, the keypad is swapped for the category grid (Monzo-style).
    if (pendingSave) {
        const pendAmt = pendingSave.kind === "split" ? pendingSave.flash.amount : pendingSave.entry.amount;
        return (React.createElement(Modal, { onClose: onClose, title: "Category" },
            React.createElement("div", { style: { fontSize: 13, color: "var(--text-secondary)", marginBottom: 14, textAlign: "center" } },
                "What was this ",
                React.createElement("strong", { style: { color: "var(--text-heading)" } }, fmt(pendAmt)),
                " for?"),
            React.createElement(CategoryPicker, { categories: categories, value: null, onPick: (id) => commitPending(pendingSave, id), onCreate: onAddCategory, onBack: () => setPendingSave(null) })));
    }
    const catRow = category && CATEGORY_BY_ID[category];
    // ── Unified split editor: one screen for the whole split (both halves) ──
    if (editSplit) {
        const sTotal = totalCents / 100;
        const sTheirs = Math.min(theirsCents, totalCents) / 100;
        const sYours = +(sTotal - sTheirs).toFixed(2);
        const amountBox = (fieldKey, lbl, val) => (React.createElement("button", { onClick: () => setActiveField(fieldKey), style: { flex: 1, textAlign: "center", background: "var(--surface-2)", borderRadius: 12, padding: "12px 8px", border: `2px solid ${activeField === fieldKey ? "#a855f7" : "var(--border-strong)"}`, cursor: "pointer" } },
            React.createElement("div", { style: { fontSize: 10, color: activeField === fieldKey ? "#a855f7" : "var(--text-secondary)", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", marginBottom: 4 } }, lbl),
            React.createElement("div", { style: { fontSize: 24, fontWeight: 800, color: "var(--text-heading)" } },
                "\u00A3",
                val.toFixed(2))));
        return (React.createElement(Modal, { onClose: onClose, title: "Edit split" },
            React.createElement("div", { style: { display: "flex", gap: 8, marginBottom: 8 } },
                amountBox("total", "Total", sTotal),
                amountBox("theirs", "Not yours", sTheirs)),
            React.createElement("div", { style: { textAlign: "center", fontSize: 12, color: "#a855f7", fontWeight: 600, marginBottom: 12 } },
                "Your share \u00A3",
                sYours.toFixed(2),
                " ",
                React.createElement("span", { style: { color: "var(--text-muted)", fontWeight: 400 } }, "\u00B7 counts to your budget")),
            React.createElement("div", { style: subheading }, "Payment type"),
            React.createElement(MethodSelector, { value: method, onChange: setMethod }),
            sYours > 0 && (React.createElement(React.Fragment, null,
                React.createElement("div", { style: subheading }, "Category"),
                editPickCat ? (React.createElement("div", { style: { marginBottom: 10 } },
                    React.createElement(CategoryPicker, { categories: categories, value: category, onPick: (id) => { setCategory(id); setEditPickCat(false); }, onCreate: onAddCategory, onBack: () => setEditPickCat(false) }))) : (React.createElement("button", { onClick: () => setEditPickCat(true), style: { display: "flex", alignItems: "center", gap: 8, width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", marginBottom: 10, cursor: "pointer", color: "var(--text-heading)", fontSize: 13 } },
                    catRow
                        ? React.createElement(React.Fragment, null,
                            React.createElement("span", { style: { width: 20, height: 20, borderRadius: "50%", background: catRow.color, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 } },
                                React.createElement(CategoryIcon, { icon: catRow.icon, size: 12, color: readableIconColor(catRow.color) })),
                            catRow.name)
                        : React.createElement("span", { style: { color: "var(--text-muted)" } }, "None"),
                    React.createElement("span", { style: { marginLeft: "auto", color: "var(--text-tertiary)" } }, "Change \u25B8"))))),
            descriptionPrompt && (React.createElement(React.Fragment, null,
                React.createElement("div", { style: subheading }, "Description"),
                React.createElement("input", { style: { width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text-heading)", padding: "9px 12px", marginBottom: 10, fontSize: 13, boxSizing: "border-box", outline: "none" }, placeholder: "Tap to add a description", value: note, onChange: e => setNote(e.target.value) }))),
            React.createElement("div", { style: { display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 6 } }, digits.map((row, ri) => (React.createElement(React.Fragment, null,
                row.map((d, i) => React.createElement("button", { key: `${ri}-${i}`, style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: d === "⌫" ? "#ef4444" : "var(--text-body)", fontSize: d === "⌫" ? 18 : 20, fontWeight: 600, padding: "14px 0", cursor: "pointer" }, onClick: () => d === "⌫" ? splitDelete() : splitPress(d) }, d)),
                ri === 0 && React.createElement("button", { style: { gridRow: "span 4", background: totalCents > 0 ? splitColors.bg : "var(--surface)", border: `1px solid ${totalCents > 0 ? splitColors.border : "var(--border)"}`, borderRadius: 8, color: totalCents > 0 ? splitColors.text : "var(--text-muted)", fontSize: 18, fontWeight: 800, cursor: totalCents > 0 ? "pointer" : "default", display: "flex", alignItems: "center", justifyContent: "center" }, onClick: saveSplit }, "\u21B5")))))));
    }
    return (React.createElement(Modal, { onClose: onClose, title: title },
        dayPicker,
        countInOptions.length > 1 && (React.createElement("div", { style: { marginBottom: 12 } },
            React.createElement("div", { style: subheading }, "Count it in"),
            React.createElement("div", { style: { display: "flex", gap: 6 } }, countInOptions.map(p => {
                const on = p.archiveIndex === countIn.value;
                return React.createElement("button", { key: String(p.archiveIndex), "aria-pressed": on, onClick: () => { countIn.onChange(p.archiveIndex); setPickerWeekOverride(null); }, style: { flex: 1, background: on ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8,
                        color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "9px 4px", fontSize: 12, fontWeight: 600, cursor: "pointer" } }, p.label);
            })))),
        datedEarlier && (React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 12, textAlign: "center" } },
            "From before this period. Counts in ",
            React.createElement("strong", { style: { color: "var(--text-heading)" } },
                periodLabel,
                ", Week ",
                selectedWeek),
            ".")),
        React.createElement("div", { style: { background: "var(--surface-2)", borderRadius: 12, padding: "14px 20px", marginBottom: 12, textAlign: "center", border: `1px solid ${flash ? mc.border : "var(--border-strong)"}`, opacity: isSplitEdit ? 0.7 : 1 } },
            displayCaption && React.createElement("div", { style: { fontSize: 11, color: "#a855f7", fontWeight: 600, marginBottom: 4, textTransform: "uppercase", letterSpacing: "0.04em" } }, displayCaption),
            React.createElement("div", { style: { fontSize: displayStr.length > 7 ? 30 : 42, fontWeight: 800, color: flash ? "#22c55e" : "var(--text-heading)" } }, flash ? (flash.split ? `✓ ${fmt(flash.amount)} split` : `✓ ${fmt(flash.amount)}`) : `£${displayStr}`)),
        React.createElement("div", { style: subheading }, type === "move" ? "From" : "Payment type"),
        React.createElement(MethodSelector, { value: method, onChange: setMethod, options: type === "move" ? [...METHODS, ...MOVE_ACCOUNTS] : undefined }),
        type === "credit" && !method && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginTop: -6, marginBottom: 12 } }, "Not linked to a card yet. Pick the card the money went back to so it can be checked against that statement \u2014 leave it and the credit stays as it is.")),
        classOptions.length > 0 && React.createElement(React.Fragment, null,
            React.createElement("div", { style: subheading }, "Classification"),
            React.createElement("div", { style: { display: "flex", gap: 6, marginBottom: 10 } }, classOptions.map(([v, l]) => React.createElement("button", { key: v, style: { flex: 1, background: type === v ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${type === v ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8, color: type === v ? (v === "business" ? "#f59e0b" : v === "credit" ? "#22c55e" : v === "split" ? "#a855f7" : "var(--text-heading)") : "var(--text-muted)", padding: "8px 4px", fontSize: 12, fontWeight: type === v ? 600 : 400, cursor: "pointer" }, onClick: () => selectType(v) }, l)))),
        type === "move" && React.createElement(React.Fragment, null,
            React.createElement("div", { style: subheading }, "To"),
            React.createElement(MethodSelector, { value: moveTo, onChange: setMoveTo, options: [...MOVE_ACCOUNTS, ...METHODS] }),
            moveTo && moveTo === method && (React.createElement("div", { style: { fontSize: 11, color: "#f87171", lineHeight: 1.5, marginTop: -6, marginBottom: 10 } }, "Pick a different account to move it to.")),
            React.createElement("div", { style: subheading }, "What is it for?"),
            React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6 } }, MOVE_PURPOSES.map(k => {
                const on = movePurpose === k.id;
                return React.createElement("button", { key: k.id, "aria-pressed": on, onClick: () => setMovePurpose(k.id), style: { flex: "1 1 auto", background: on ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${on ? "#0ea5e9" : "var(--border)"}`, borderRadius: 8, color: on ? "#0ea5e9" : "var(--text-muted)", padding: "6px 8px", fontSize: 12, fontWeight: on ? 600 : 400, cursor: "pointer" } }, k.label);
            })),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 10 } }, "Money moved between your own accounts \u2014 not spending, and it doesn't touch your budget. Moves are listed on the Savings tab.")),
        type === "credit" && React.createElement(React.Fragment, null,
            React.createElement("div", { style: subheading }, "What is it?"),
            React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, marginBottom: retiredKind && creditKind === retiredKind.id ? 6 : 10 } }, kindChoices.map(k => {
                const on = creditKind === k.id;
                return React.createElement("button", { key: k.id, "aria-pressed": on, onClick: () => setCreditKind(k.id), style: { flex: "1 1 auto", background: on ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${on ? "#22c55e" : "var(--border)"}`, borderRadius: 8, color: on ? "#22c55e" : "var(--text-muted)", padding: "6px 8px", fontSize: 12, fontWeight: on ? 600 : 400, cursor: "pointer" } }, k.label);
            })),
            retiredKind && creditKind === retiredKind.id && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 10 } },
                "An older type that's no longer offered, kept so past figures don't change.",
                NON_BUDGET_CREDIT_KINDS.includes(retiredKind.id) ? " It doesn't add to what you can spend." : "",
                " Switch to Refund / repaid or Gift / windfall if you like.")),
            creditKind === "gift" && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 10 } }, "Adds to your budget, shared across this week and the rest of the period.")),
            offersRepay && (() => {
                const picked = repayOptions.filter(r => repays.includes(r.entry.id));
                return (React.createElement("div", { style: { marginBottom: 10 } },
                    React.createElement("div", { style: subheading }, "Is someone paying you back?"),
                    React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 6 } }, "Tick anything from your Owed list this pays back \u2014 the amounts don't need to match. Ticked items are marked paid, and this payment won't add to your budget, since that money never came out of it. Leave it unticked for a refund of your own spending."),
                    React.createElement("div", { style: { maxHeight: 180, overflowY: "auto", border: "1px solid var(--border)", borderRadius: 8 } }, repayOptions.map(r => {
                        const on = repays.includes(r.entry.id);
                        // Already paid back by a different payment: still tickable, for a shared bill.
                        const otherPaid = r.settled && !(editCredit && r.entry.settledBy === editCredit.id);
                        return (React.createElement("label", { key: r.entry.id, style: { display: "flex", alignItems: "center", gap: 8, padding: "7px 10px", fontSize: 12, color: "var(--text-body)", cursor: "pointer", borderBottom: "1px solid var(--border)" } },
                            React.createElement("input", { type: "checkbox", checked: on, onChange: () => setRepays(on ? repays.filter(id => id !== r.entry.id) : [...repays, r.entry.id]) }),
                            React.createElement("span", { style: { flex: 1 } },
                                r.entry.label || "Spend",
                                " ",
                                React.createElement("span", { style: { color: "var(--text-muted)" } },
                                    "\u00B7 ",
                                    r.kind === "work" ? "work" : "split",
                                    r.entry.day ? " · " + dayKeyLabel(r.entry.day) : "",
                                    otherPaid ? " · ticked on another payment" : "")),
                            React.createElement("span", { style: { fontWeight: 600 } }, fmt(r.entry.amount))));
                    })),
                    picked.length > 0 && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginTop: 6 } },
                        "Paid back \u2014 none of this ",
                        fmt(amount),
                        " adds to your budget."))));
            })()),
        isEdit && !editCredit && !isSplitEdit && type === "personal" && (React.createElement(React.Fragment, null,
            React.createElement("div", { style: subheading }, "Category"),
            editPickCat ? (React.createElement("div", { style: { marginBottom: 10 } },
                React.createElement(CategoryPicker, { categories: categories, value: category, onPick: (id) => { setCategory(id); setEditPickCat(false); }, onCreate: onAddCategory, onBack: () => setEditPickCat(false) }))) : (React.createElement("button", { onClick: () => setEditPickCat(true), style: { display: "flex", alignItems: "center", gap: 8, width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", marginBottom: 10, cursor: "pointer", color: "var(--text-heading)", fontSize: 13 } },
                catRow
                    ? React.createElement(React.Fragment, null,
                        React.createElement("span", { style: { width: 20, height: 20, borderRadius: "50%", background: catRow.color, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 } },
                            React.createElement(CategoryIcon, { icon: catRow.icon, size: 12, color: readableIconColor(catRow.color) })),
                        catRow.name)
                    : React.createElement("span", { style: { color: "var(--text-muted)" } }, "None"),
                React.createElement("span", { style: { marginLeft: "auto", color: "var(--text-tertiary)" } }, "Change \u25B8"))))),
        type === "split" && !isEdit && (React.createElement("div", { style: { fontSize: 11, color: "#a855f7", marginBottom: 10, lineHeight: 1.5 } }, splitStage === "total"
            ? "Enter the full amount you paid, then continue."
            : "Enter just the portion that isn't yours — work reimbursement, a friend's share of the bill, etc. The rest stays personal.")),
        descriptionPrompt && (React.createElement(React.Fragment, null,
            React.createElement("div", { style: subheading }, "Description"),
            React.createElement("input", { style: { width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text-heading)", padding: "9px 12px", marginBottom: 10, fontSize: 13, boxSizing: "border-box", outline: "none" }, placeholder: "Tap to add a description", value: note, onChange: e => setNote(e.target.value) }))),
        React.createElement("div", { style: { display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: 6 } }, digits.map((row, ri) => (React.createElement(React.Fragment, null,
            row.map((d, i) => React.createElement("button", { key: `${ri}-${i}`, style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: d === "⌫" ? "#ef4444" : "var(--text-body)", fontSize: d === "⌫" ? 18 : 20, fontWeight: 600, padding: "14px 0", cursor: "pointer", opacity: isSplitEdit ? 0.4 : 1 }, onClick: () => d === "⌫" ? pressDelete() : pressDigit(d) }, d)),
            ri === 0 && React.createElement("button", { style: { gridRow: "span 4", background: amount > 0 ? mc.bg : "var(--surface)", border: `1px solid ${amount > 0 ? mc.border : "var(--border)"}`, borderRadius: 8, color: amount > 0 ? mc.text : "var(--text-muted)", fontSize: 18, fontWeight: 800, cursor: amount > 0 ? "pointer" : "default", display: "flex", alignItems: "center", justifyContent: "center" }, onClick: pressEnter }, enterGlyph)))))));
}
// ─── Pin Modal ────────────────────────────────────────────────────────────────
function PinModal({ pin, categories, onAddCategory, onSave, onClose }) {
    var _a, _b, _c;
    const [label, setLabel] = useState((pin === null || pin === void 0 ? void 0 : pin.label) || "");
    const [amount, setAmount] = useState(((_a = pin === null || pin === void 0 ? void 0 : pin.amount) === null || _a === void 0 ? void 0 : _a.toString()) || "");
    const [method, setMethod] = useState(() => (pin && METHOD_NAME[pin.method]) ? pin.method : METHODS[0].id);
    const [type, setType] = useState((pin === null || pin === void 0 ? void 0 : pin.type) || "personal");
    const [category, setCategory] = useState((pin === null || pin === void 0 ? void 0 : pin.category) || null);
    const [pickCat, setPickCat] = useState(false);
    const [note, setNote] = useState((pin === null || pin === void 0 ? void 0 : pin.note) || "");
    // Scheduling. Keep the month-day and week-day choices in separate state so switching
    // frequency back and forth doesn't lose the other selection. `day` on the saved pin is
    // the day-of-month for monthly and the day-of-week (0=Sun) for weekly.
    const [freq, setFreq] = useState((pin === null || pin === void 0 ? void 0 : pin.freq) || "none");
    const [dom, setDom] = useState(String((pin === null || pin === void 0 ? void 0 : pin.freq) === "monthly" ? ((_b = pin === null || pin === void 0 ? void 0 : pin.day) !== null && _b !== void 0 ? _b : 1) : 1));
    const [dow, setDow] = useState((pin === null || pin === void 0 ? void 0 : pin.freq) === "weekly" ? ((_c = pin === null || pin === void 0 ? void 0 : pin.day) !== null && _c !== void 0 ? _c : 1) : 1);
    // Lifetime. A NEW pin always has a start date, which is its first occurrence and also sets the
    // day it repeats on, so the separate day pickers are only shown for older pins that have none.
    // Defaults to today so a pin added mid-period never lands on days already gone.
    const usesStart = !pin || !!pin.startDay;
    const [startDay, setStartDay] = useState((pin === null || pin === void 0 ? void 0 : pin.startDay) || dayKey(londonNow()));
    const [hasEnd, setHasEnd] = useState(!!(pin === null || pin === void 0 ? void 0 : pin.endDay));
    const [endDay, setEndDay] = useState((pin === null || pin === void 0 ? void 0 : pin.endDay) || "");
    const startDate = startDay ? dayKeyToDate(startDay) : null;
    const ordinal = (n) => n + (n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th");
    const dateProblem = usesStart && !startDay ? "Choose a start date."
        : hasEnd && !endDay ? "Choose an end date, or untick it."
            : hasEnd && usesStart && endDay < startDay ? "The end date is before the start date." : "";
    const segBtn = (on) => ({ flex: 1, background: on ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8, color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "8px 4px", fontSize: 12, fontWeight: 600, cursor: "pointer" });
    const dayBtn = (on) => ({ flex: 1, background: on ? chipColors("#38bdf8").bg : "var(--surface)", border: `1px solid ${on ? "#0369a1" : "var(--border)"}`, borderRadius: 8, color: on ? "#38bdf8" : "var(--text-muted)", padding: "7px 2px", fontSize: 11, fontWeight: 600, cursor: "pointer" });
    const hint = { fontSize: 11, color: "var(--text-secondary)", marginBottom: 6 };
    return (React.createElement(Modal, { onClose: onClose, title: pin ? "Edit" : "New pin" },
        React.createElement("input", { style: S.input, placeholder: "Label e.g. Gym", value: label, onChange: e => setLabel(e.target.value) }),
        React.createElement("input", { style: { ...S.input, marginBottom: 10 }, type: "number", inputMode: "decimal", placeholder: "Amount", value: amount, onChange: e => setAmount(e.target.value) }),
        React.createElement(MethodSelector, { value: method, onChange: setMethod }),
        React.createElement("div", { style: { display: "flex", gap: 8, marginBottom: 10 } }, [["personal", "Personal"], ["business", "Work"], ["excluded", "Split"]].map(([v, l]) => React.createElement("button", { key: v, style: { flex: 1, background: type === v ? "var(--surface-2)" : "var(--surface)", border: `1px solid ${type === v ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8, color: type === v ? (v === "business" ? "#f59e0b" : v === "excluded" ? "#a855f7" : "var(--text-heading)") : "var(--text-muted)", padding: "8px 4px", fontSize: 12, fontWeight: 600, cursor: "pointer" }, onClick: () => setType(v) }, l))),
        type === "personal" && (React.createElement(React.Fragment, null,
            React.createElement("div", { style: hint }, "Category"),
            pickCat ? (React.createElement("div", { style: { marginBottom: 10 } },
                React.createElement(CategoryPicker, { categories: categories, value: category, onPick: (id) => { setCategory(id); setPickCat(false); }, onCreate: onAddCategory, onBack: () => setPickCat(false) }))) : (React.createElement("button", { onClick: () => setPickCat(true), style: { display: "flex", alignItems: "center", gap: 8, width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, padding: "9px 12px", marginBottom: 10, cursor: "pointer", color: "var(--text-heading)", fontSize: 13 } },
                category && CATEGORY_BY_ID[category]
                    ? React.createElement(React.Fragment, null,
                        React.createElement("span", { style: { width: 20, height: 20, borderRadius: "50%", background: CATEGORY_BY_ID[category].color, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 } },
                            React.createElement(CategoryIcon, { icon: CATEGORY_BY_ID[category].icon, size: 12, color: readableIconColor(CATEGORY_BY_ID[category].color) })),
                        CATEGORY_BY_ID[category].name)
                    : React.createElement("span", { style: { color: "var(--text-muted)" } }, "None"),
                React.createElement("span", { style: { marginLeft: "auto", color: "var(--text-tertiary)" } }, "Change \u25B8"))))),
        React.createElement("div", { style: hint }, "Populate into the week log"),
        React.createElement("div", { style: { display: "flex", gap: 8, marginBottom: 10 } }, [["none", "One-off"], ["monthly", "Monthly"], ["weekly", "Weekly"], ["daily", "Daily"]].map(([v, l]) => React.createElement("button", { key: v, style: segBtn(freq === v), onClick: () => setFreq(v) }, l))),
        usesStart && (React.createElement("div", { style: { marginBottom: 10 } },
            React.createElement("label", { style: { ...hint, display: "block" } },
                "Starts on",
                freq === "none" ? "" : " (the first payment)",
                React.createElement("input", { type: "date", "aria-label": "Start date", style: { ...S.input, marginTop: 4, marginBottom: 0 }, value: startDay, onChange: e => setStartDay(e.target.value) })),
            startDate && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 4, lineHeight: 1.45 } },
                freq === "monthly" ? `Then on the ${ordinal(startDate.getDate())} of each month.`
                    : freq === "weekly" ? `Then every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][startDate.getDay()]}.`
                        : freq === "daily" ? "Then every day."
                            : "Counts as a flat cost in each pay period from the one this date falls in.",
                " ",
                "Nothing is added before this date.")))),
        !usesStart && freq === "monthly" && (React.createElement("div", { style: { marginBottom: 10 } },
            React.createElement("div", { style: hint }, "On day of the month it falls"),
            React.createElement("input", { style: { ...S.input, marginBottom: 0 }, type: "number", inputMode: "numeric", min: "1", max: "31", value: dom, onChange: e => setDom(e.target.value), onBlur: () => { const v = parseInt(dom, 10); setDom(String(!isNaN(v) ? Math.min(31, Math.max(1, v)) : 1)); } }))),
        !usesStart && freq === "weekly" && (React.createElement("div", { style: { marginBottom: 10 } },
            React.createElement("div", { style: hint }, "On this day, every week"),
            React.createElement("div", { style: { display: "flex", gap: 4 } }, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d, i) => React.createElement("button", { key: i, style: dayBtn(dow === i), onClick: () => setDow(i) }, d))))),
        React.createElement("label", { style: { display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--text-body)", marginBottom: hasEnd ? 6 : 10, cursor: "pointer" } },
            React.createElement("input", { type: "checkbox", checked: hasEnd, onChange: e => setHasEnd(e.target.checked) }),
            "Add an end date"),
        hasEnd && (React.createElement("label", { style: { ...hint, display: "block", marginBottom: 10 } },
            "Last payment on or before",
            React.createElement("input", { type: "date", "aria-label": "End date", style: { ...S.input, marginTop: 4, marginBottom: 0 }, value: endDay, min: usesStart ? startDay : undefined, onChange: e => setEndDay(e.target.value) }))),
        React.createElement("textarea", { style: { ...S.input, height: 60, resize: "none" }, placeholder: "Note", value: note, onChange: e => setNote(e.target.value) }),
        dateProblem && React.createElement("div", { style: { fontSize: 12, color: "#f87171", marginTop: 8 } }, dateProblem),
        React.createElement("button", { style: { ...S.btn, background: "#0369a1", marginTop: 12, ...(dateProblem ? { opacity: 0.5 } : {}) }, disabled: !!dateProblem, onClick: () => {
                // Start from the existing pin so its per-occurrence history — skipped months, changed
                // amounts, moves, reorders, reconciliation stamps — survives an edit. Building the pin
                // from scratch here used to wipe all of it whenever a pin was edited.
                const base = { ...(pin || {}), id: (pin === null || pin === void 0 ? void 0 : pin.id) || Math.random().toString(36).slice(2), label: label.trim(), amount: parseFloat(amount) || 0, method, type, category: type === "personal" ? (category || undefined) : undefined, note: note.trim(), freq };
                if (usesStart) {
                    base.startDay = startDay;
                    if (freq === "monthly")
                        base.day = startDate.getDate();
                    else if (freq === "weekly")
                        base.day = startDate.getDay();
                    else
                        delete base.day;
                }
                else if (freq === "monthly")
                    base.day = Math.min(31, Math.max(1, parseInt(dom, 10) || 1));
                else if (freq === "weekly")
                    base.day = dow;
                if (hasEnd && endDay)
                    base.endDay = endDay;
                else
                    delete base.endDay;
                onSave(base);
            } }, "Save")));
}
// ─── Cash card (Summary tab) ──────────────────────────────────────────────────
// One per account for moves: the cash in it as you last entered it, and when; the lines held to
// come out, ticked on and off right here (untick rent once it's gone, tick it again when it's back);
// and what's left, the real cash buffer. Entirely manual, see cashBuffer.
const cashTick = (on) => ({ width: 26, height: 26, borderRadius: 13, flexShrink: 0, padding: 0, cursor: "pointer",
    border: `1px solid ${on ? "#0369a1" : "var(--border-strong)"}`, background: on ? "#0369a1" : "transparent",
    color: "#fff", fontSize: 13, fontWeight: 700, lineHeight: "24px", textAlign: "center" });
function CashBufferCard({ account, onChange }) {
    const [updating, setUpdating] = useState(false);
    const today = dayKey(londonNow());
    const b = cashBuffer(account, today);
    const held = account.held || [];
    const toggle = (id) => onChange({ ...account, held: held.map(h => h.id === id ? { ...h, on: !h.on } : h) });
    const ago = b.daysOld === 0 ? "today" : b.daysOld === 1 ? "yesterday" : `${b.daysOld} days ago`;
    return (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 6 } },
            React.createElement("span", { style: { ...S.dot, background: account.color } }),
            React.createElement("div", { style: { flex: 1, minWidth: 0, fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase" } },
                account.name,
                " cash"),
            React.createElement("button", { onClick: () => setUpdating(true), style: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 8, color: "var(--text-heading)", padding: "5px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" } }, "Update")),
        b.hasBalance ? React.createElement(React.Fragment, null,
            React.createElement("div", { style: { fontSize: 22, fontWeight: 800, color: "var(--text-heading)", lineHeight: 1.1 } }, fmt(b.balance)),
            React.createElement("div", { style: { fontSize: 11, color: b.stale ? "#f59e0b" : "var(--text-secondary)", marginTop: 3 } },
                account.balanceOn ? `Updated ${dayKeyLabel(account.balanceOn)} · ${ago}` : "Date not known",
                b.stale ? " — worth updating" : "")) : (React.createElement("div", { style: { fontSize: 12, color: "var(--text-muted)", lineHeight: 1.45 } },
            "Add the cash in ",
            account.name,
            " to see your real cash buffer: tap Update.")),
        held.length > 0 && (React.createElement("div", { style: { marginTop: 10 } },
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginBottom: 2 } }, "Held to come out"),
            held.map(h => (React.createElement("div", { key: h.id, style: { display: "flex", alignItems: "center", gap: 10, padding: "4px 0" } },
                React.createElement("button", { role: "checkbox", "aria-checked": !!h.on, "aria-label": `${h.label}: still held`, onClick: () => toggle(h.id), style: cashTick(h.on) }, h.on ? "✓" : ""),
                React.createElement("span", { style: { flex: 1, minWidth: 0, fontSize: 13, color: h.on ? "var(--text-body)" : "var(--text-muted)" } },
                    h.label,
                    !h.on && React.createElement("span", { style: { fontSize: 11 } }, " \u00B7 gone out")),
                React.createElement("span", { style: { fontSize: 13, fontWeight: 600, whiteSpace: "nowrap", color: h.on ? "var(--text-tertiary)" : "var(--text-muted)", textDecoration: h.on ? "none" : "line-through" } }, fmt(Number(h.amount) || 0))))))),
        b.hasBalance && (React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, borderTop: "1px solid var(--border)", paddingTop: 8, marginTop: 8 } },
            React.createElement("span", { style: { fontSize: 13, fontWeight: 600, color: "var(--text-body)" } }, "Real cash buffer"),
            React.createElement("span", { style: { fontSize: 17, fontWeight: 800, color: b.buffer < 0 ? "#f87171" : "var(--text-heading)" } }, fmt(b.buffer)))),
        updating && React.createElement(CashUpdateSheet, { account: account, today: today, onSave: (next) => { onChange(next); setUpdating(false); }, onClose: () => setUpdating(false) })));
}
// The Update sheet: a new cash balance (dated today if it changed) and the held lines, all in one
// go, so rent can be ticked off in the same visit as the balance is typed in.
function CashUpdateSheet({ account, today, onSave, onClose }) {
    const [bal, setBal] = useState(() => typeof account.balance === "number" ? account.balance.toFixed(2) : "");
    const [lines, setLines] = useState(() => (account.held || []).map(h => ({ ...h, amountText: (Number(h.amount) || 0).toFixed(2) })));
    const [err, setErr] = useState("");
    const setLine = (id, patch) => setLines(ls => ls.map(l => l.id === id ? { ...l, ...patch } : l));
    function save() {
        const balText = bal.trim();
        const n = balText === "" ? null : parsePounds(balText);
        if (balText !== "" && n === null) {
            setErr("The balance isn't a number.");
            return;
        }
        const held = [];
        for (const l of lines) {
            const label = (l.label || "").trim();
            const amt = parsePounds(l.amountText);
            if (amt === null) {
                setErr(`“${label || "A line"}” needs an amount in pounds.`);
                return;
            }
            if (!label && !amt)
                continue; // a line added and never filled in
            held.push({ id: l.id, label: label || "Held", amount: amt, on: !!l.on });
        }
        const next = { ...account, held };
        if (n === null) {
            delete next.balance;
            delete next.balanceOn;
        }
        else if (n !== account.balance || !account.balanceOn) {
            next.balance = n;
            next.balanceOn = today;
        }
        onSave(next);
    }
    const hint = { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 8 };
    const small = { ...S.input, marginBottom: 0, fontSize: 13, padding: "8px" };
    return (React.createElement(Modal, { onClose: onClose, title: `Update ${account.name}` },
        React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", marginBottom: 6, fontWeight: 500 } }, "Cash balance"),
        React.createElement("input", { value: bal, onChange: e => { setBal(e.target.value); setErr(""); }, inputMode: "decimal", placeholder: "0.00", "aria-label": "Cash balance", style: { ...S.input, fontSize: 22, fontWeight: 700, marginBottom: 6 } }),
        React.createElement("div", { style: hint },
            "Cash only, not investments. A new figure is dated today, ",
            dayKeyLabel(today),
            "."),
        React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", marginTop: 14, marginBottom: 6, fontWeight: 500 } }, "Held to come out"),
        React.createElement("div", { style: hint }, "Money sitting in the account that isn't yours to keep: rent waiting to go out, last month's card bill. Untick a line once it has gone out, and tick it again when it's back, so there's nothing to retype."),
        lines.map(l => (React.createElement("div", { key: l.id, style: { display: "flex", alignItems: "center", gap: 6, marginBottom: 6 } },
            React.createElement("button", { role: "checkbox", "aria-checked": !!l.on, "aria-label": `${l.label || "Line"}: still held`, onClick: () => setLine(l.id, { on: !l.on }), style: cashTick(l.on) }, l.on ? "✓" : ""),
            React.createElement("input", { value: l.label, onChange: e => setLine(l.id, { label: e.target.value }), placeholder: "What for, e.g. Rent", "aria-label": "What it's for", style: { ...small, flex: 1, minWidth: 0 } }),
            React.createElement("input", { value: l.amountText, onChange: e => { setLine(l.id, { amountText: e.target.value }); setErr(""); }, inputMode: "decimal", placeholder: "0.00", "aria-label": `${l.label || "Line"} amount`, style: { ...small, width: 84, flexShrink: 0, textAlign: "right" } }),
            React.createElement("button", { onClick: () => setLines(ls => ls.filter(x => x.id !== l.id)), "aria-label": `Remove ${l.label || "line"}`, style: { ...S.iconBtn, color: "#ef4444", fontSize: 16, flexShrink: 0, padding: "0 4px" } }, "\u2715")))),
        React.createElement("button", { onClick: () => setLines(ls => [...ls, { id: genId(), label: "", amountText: "", on: true }]), style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%", padding: "9px", fontSize: 13, marginTop: 2 } }, "+ Add a line"),
        err && React.createElement("div", { style: { color: "#f87171", fontSize: 12, marginTop: 10 } }, err),
        React.createElement("button", { onClick: save, style: { ...S.btn, background: "#0369a1", width: "100%", marginTop: 14 } }, "Save")));
}
// ─── Summary View ─────────────────────────────────────────────────────────────
function SummaryView({ state, weeks, rebalancedBudgets, totalSpent, totalEntries, totalPinned, totalCredits, remaining, methodTotals, moveAccounts, onSaveMoveAccounts, onExport, onReconcile, statements, onEditEntry, onEditCredit, onGoToWeek }) {
    const [methodDetail, setMethodDetail] = useState(null); // method name or null
    const [categoryDetail, setCategoryDetail] = useState(null); // category id, "uncat", or null
    const [spendView, setSpendView] = useState("txn"); // "txn" = largest individual, "label" = grouped by name
    const [labelDetail, setLabelDetail] = useState(null); // the label group being drilled into, or null
    const [showAllSpends, setShowAllSpends] = useState(false); // full "Largest spends" ranking open?
    const [waterfallDetail, setWaterfallDetail] = useState(null); // "business" | "split" | "credits" | null — drill-down from the Gross vs net card
    const heroRemaining = remainingDisplay(remaining, state.monthlyBudget);
    // The gross/net waterfall and the per-category split — see computeSummaryTotals for the
    // invariants they hold to. Shared with the export so the two can't disagree.
    const { grossByMethod, grossSpend, businessTotal, reimbursableTotal, splitTotal, netTotal, byCategory, uncategorisedTotal, categoryRows, otherMoneyIn } = computeSummaryTotals(state, METHODS, CATEGORIES);
    // Per-week, per-method breakdown
    const weekRows = weeks.map(w => {
        var _a;
        const wEntries = state.entries.filter(e => e.weekIndex === w.index && e.type === "personal");
        const wTotal = wEntries.reduce((s, e) => s + e.amount, 0);
        const wByMethod = {};
        METHODS.forEach(m => { wByMethod[m.id] = wEntries.filter(e => e.method === m.id).reduce((s, e) => s + e.amount, 0); });
        const wBudget = (_a = rebalancedBudgets[w.index]) !== null && _a !== void 0 ? _a : state.weeklyBudget;
        return { week: w, total: wTotal, byMethod: wByMethod, budget: wBudget };
    });
    // All transactions for a given method (entries + pins), grouped by week for the drill-down.
    // weekIndex/order are carried through so groupByWeek can reproduce the week log's arrangement.
    function transactionsFor(method) {
        const fromEntries = state.entries
            .filter(e => e.method === method)
            // A scheduled-pin virtual entry (e.pinned) isn't a real editable row — leave it without an
            // entry ref so the drill-down keeps it read-only, matching By category / the week log.
            .map(e => ({ date: e.date, amount: e.amount, desc: e.label || METHOD_NAME[e.method] || e.method, type: e.type, entry: e.pinned ? undefined : e, pinned: !!e.pinned, weekIndex: e.weekIndex, order: e.order }));
        // Flat (unscheduled) pins are whole-period costs with no week of their own — deliberately left
        // without weekIndex/order so groupByWeek collects them into the trailing "Fixed costs" group.
        const fromPins = state.pins
            .filter(p => p.method === method)
            .map(p => ({ date: null, amount: p.amount || 0, desc: p.label + " (pinned)", type: p.type === "business" ? "business" : p.type === "excluded" ? "excluded" : "personal", pinned: true }));
        return groupByWeek([...fromEntries, ...fromPins], weeks);
    }
    // All personal transactions for a category (entries + pins), for the category drill-down;
    // catId null = uncategorised (no category, or one that no longer exists).
    function transactionsForCategory(catId) {
        const match = (c) => catId ? c === catId : !(c && CATEGORY_BY_ID[c]);
        const fromEntries = state.entries
            .filter(e => e.type === "personal" && match(e.category))
            // Guard scheduled-pin virtuals (e.pinned): they carry a synthetic id UPD_ENTRY can't match,
            // so they must stay read-only here rather than opening an editor that no-ops on save.
            .map(e => ({ date: e.date, amount: e.amount, desc: e.label || METHOD_NAME[e.method] || e.method, method: e.method, entry: e.pinned ? undefined : e, pinned: !!e.pinned, weekIndex: e.weekIndex, order: e.order }));
        const fromPins = state.pins
            .filter(p => p.type !== "business" && p.type !== "excluded" && match(p.category))
            .map(p => ({ date: null, amount: p.amount || 0, desc: p.label + " (pinned)", method: p.method, pinned: true }));
        return groupByWeek([...fromEntries, ...fromPins], weeks);
    }
    // Business or split ("excluded") transactions (entries + pins), for the Gross vs net drill-down.
    function transactionsForType(type) {
        const fromEntries = state.entries
            .filter(e => e.type === type)
            .map(e => ({ date: e.date, amount: e.amount, desc: e.label || METHOD_NAME[e.method] || e.method, method: e.method, entry: e.pinned ? undefined : e, pinned: !!e.pinned, weekIndex: e.weekIndex, order: e.order }));
        const fromPins = state.pins
            .filter(p => p.type === type)
            .map(p => ({ date: null, amount: p.amount || 0, desc: p.label + " (pinned)", method: p.method, pinned: true }));
        return groupByWeek([...fromEntries, ...fromPins], weeks);
    }
    // Credits, grouped by week for the Gross vs net drill-down. Credits already carry weekIndex and
    // order natively (and are drag-reordered alongside spend in the week log), so no mapping needed.
    const creditGroups = groupByWeek([...(state.credits || [])], weeks);
    // Every personal/business spend this period (entries + pins), excluding credits and the "not yours"
    // portion of splits. Carries entry/pinned so both the individual list and the by-label drill can
    // open real entries in the editor (scheduled-pin virtuals + flat pins stay read-only).
    const spendItems = [
        ...state.entries.filter(e => e.type !== "credit" && e.type !== "excluded").map(e => ({ desc: e.label || METHOD_NAME[e.method] || e.method, amount: e.amount, method: e.method, type: e.type, date: e.date, entry: e.pinned ? undefined : e, pinned: !!e.pinned, weekIndex: e.weekIndex, order: e.order })),
        ...state.pins.filter(p => p.type !== "excluded").map(p => ({ desc: p.label, amount: p.amount || 0, method: p.method, type: p.type, date: null, pinned: true })),
    ];
    // Individual spends ranked high to low — the full list. The card shows the leading few; "View all"
    // opens the complete ranking, so both read from the same array and can't disagree.
    const rankedItems = [...spendItems].sort((a, b) => b.amount - a.amount);
    // Cumulative spends grouped by (normalised) label, ranked by summed total — again the full list,
    // previewed on the card. A group whose members share one card keeps that card's dot; mixed
    // cards/types fall back to neutral.
    const rankedLabels = (() => {
        const map = new Map();
        spendItems.forEach(it => {
            const key = (it.desc || "").trim().toLowerCase();
            let g = map.get(key);
            if (!g) {
                g = { desc: it.desc, total: 0, count: 0, method: it.method, type: it.type, items: [] };
                map.set(key, g);
            }
            g.total += it.amount;
            g.count += 1;
            g.items.push(it);
            if (g.method !== it.method)
                g.method = null;
            if (g.type !== it.type)
                g.type = "mixed";
        });
        return [...map.values()].sort((a, b) => b.total - a.total);
    })();
    // Both views cover the same spend, so one total serves either ranking.
    const rankedTotal = rankedItems.reduce((s, it) => s + it.amount, 0);
    const SPEND_PREVIEW = 5; // rows shown on the card before "View all"
    // Source split: how much of personal spend came from pins vs quick-logged entries
    const sourcePct = totalSpent > 0 ? Math.round((totalPinned / totalSpent) * 100) : 0;
    return (React.createElement("div", { style: { padding: "12px 16px" } },
        React.createElement("div", { style: { display: "flex", justifyContent: "flex-end", gap: 6, marginBottom: 10 } },
            React.createElement("button", { style: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 8, color: "var(--text-tertiary)", padding: "6px 12px", fontSize: 12, cursor: "pointer", fontWeight: 500 }, onClick: () => onReconcile() }, "\u21C4 Reconcile"),
            React.createElement("button", { style: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 8, color: "var(--text-tertiary)", padding: "6px 12px", fontSize: 12, cursor: "pointer", fontWeight: 500 }, onClick: onExport }, "\u2197 Export")),
        (statements || []).length > 0 && (React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 12, justifyContent: "flex-end" } }, (statements || []).map(st => {
            const colour = METHOD_COLOR[st.method] || "var(--text-muted)";
            return (React.createElement("button", { key: st.method, onClick: () => onReconcile(st.method), style: { display: "flex", alignItems: "center", gap: 7, background: "var(--surface)", border: `1px solid ${colour}`,
                    borderRadius: 20, padding: "5px 12px", cursor: "pointer" } },
                React.createElement("span", { style: { ...S.dot, background: colour } }),
                React.createElement("span", { style: { fontSize: 12, fontWeight: 600, color: "var(--text-heading)" } }, METHOD_NAME[st.method] || st.method),
                React.createElement("span", { style: { fontSize: 11, color: "var(--text-secondary)" } }, statementLabel(st))));
        }))),
        React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "18px", marginBottom: 12 } },
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginBottom: 6, textTransform: "uppercase" } }, "Month overview"),
            React.createElement("div", { style: { fontSize: 32, fontWeight: 800, color: heroRemaining.color, lineHeight: 1 } }, heroRemaining.figure),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", textTransform: "uppercase", marginTop: 4, marginBottom: 12 } }, heroRemaining.label),
            React.createElement("div", { style: { fontSize: 12, color: "var(--text-body)" } },
                fmt(totalSpent),
                " spent of ",
                fmt(state.monthlyBudget))),
        (moveAccounts || []).map(acc => (React.createElement(CashBufferCard, { key: acc.id, account: acc, onChange: (next) => onSaveMoveAccounts((moveAccounts || []).map(a => a.id === next.id ? next : a)) }))),
        (reimbursableTotal > 0 || totalCredits > 0 || otherMoneyIn > 0) && (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Gross vs net"),
            businessTotal > 0 && (React.createElement("button", { onClick: () => setWaterfallDetail("business"), style: { width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "5px 0", fontSize: 13, background: "none", border: "none", cursor: "pointer", textAlign: "left" } },
                React.createElement("span", { style: { color: "#f59e0b" } }, "Business spend"),
                React.createElement("span", { style: { display: "inline-flex", alignItems: "center", gap: 4 } },
                    React.createElement("span", { style: { color: "#f59e0b", fontWeight: 600 } }, fmt(businessTotal)),
                    React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 18, fontWeight: 700, lineHeight: 1 } }, "\u203A")))),
            splitTotal > 0 && (React.createElement("button", { onClick: () => setWaterfallDetail("split"), style: { width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "5px 0", fontSize: 13, background: "none", border: "none", cursor: "pointer", textAlign: "left" } },
                React.createElement("span", { style: { color: "#a855f7" } }, "Split spend"),
                React.createElement("span", { style: { display: "inline-flex", alignItems: "center", gap: 4 } },
                    React.createElement("span", { style: { color: "#a855f7", fontWeight: 600 } }, fmt(splitTotal)),
                    React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 18, fontWeight: 700, lineHeight: 1 } }, "\u203A")))),
            React.createElement("div", { style: { borderTop: "1px solid var(--border)", marginTop: 6, display: "flex", justifyContent: "space-between", padding: "6px 0 5px" } },
                React.createElement("span", { style: { color: "var(--text-body)", fontSize: 13, fontWeight: 600 } }, "Gross spend across all cards"),
                React.createElement("span", { style: { color: "var(--text-heading)", fontWeight: 700, fontSize: 13 } }, fmt(grossSpend))),
            React.createElement("div", { style: { display: "flex", justifyContent: "space-between", padding: "5px 0", fontSize: 13 } },
                React.createElement("span", { style: { color: "var(--text-tertiary)" } }, "Reimbursable spend"),
                React.createElement("span", { style: { color: "var(--text-tertiary)", fontWeight: 600 } },
                    "\u2212 ",
                    fmt(reimbursableTotal))),
            React.createElement("div", { style: { borderTop: "1px solid var(--border)", marginTop: 6, paddingTop: 8, display: "flex", justifyContent: "space-between", alignItems: "baseline" } },
                React.createElement("span", { style: { color: "var(--text-heading)", fontSize: 13, fontWeight: 700 } }, "Net spend"),
                React.createElement("span", { style: { color: "var(--text-heading)", fontWeight: 800, fontSize: 15 } }, fmt(netTotal))),
            (totalCredits > 0 || otherMoneyIn > 0) && (React.createElement(React.Fragment, null,
                React.createElement("button", { onClick: () => setWaterfallDetail("credits"), style: { width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "5px 0", marginTop: 8, borderTop: "1px solid var(--border)", paddingTop: 8, fontSize: 13, background: "none", border: "none", cursor: "pointer", textAlign: "left" } },
                    React.createElement("span", { style: { color: "#22c55e" } }, "Credits"),
                    React.createElement("span", { style: { display: "inline-flex", alignItems: "center", gap: 4 } },
                        React.createElement("span", { style: { color: "#22c55e", fontWeight: 600 } },
                            "+ ",
                            fmt(totalCredits)),
                        React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 18, fontWeight: 700, lineHeight: 1 } }, "\u203A"))),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.45 } },
                    "Money in, not spending undone \u2014 this adds to what's left in your budget rather than reducing net spend.",
                    otherMoneyIn > 0 && React.createElement(React.Fragment, null,
                        " Income, transfers in and money paid back for splits or work (",
                        fmt(otherMoneyIn),
                        ") are listed there but don't add to it.")))))),
        React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 2, textTransform: "uppercase" } }, "By card \u00B7 as charged"),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginBottom: 10 } }, "Matches your card statement"),
            METHODS.filter(m => grossByMethod[m.id] > 0).map(m => (React.createElement("button", { key: m.id, onClick: () => setMethodDetail(m.id), style: { width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "9px 0", background: "none", border: "none", borderBottom: "1px solid var(--border)", cursor: "pointer", textAlign: "left" } },
                React.createElement("span", { style: { ...S.dot, background: m.color } }),
                React.createElement("span", { style: { flex: 1, fontSize: 13, color: "var(--text-body)" } }, m.name),
                React.createElement("span", { style: { fontWeight: 600, color: m.color, fontSize: 13 } }, fmt(grossByMethod[m.id])),
                React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 20, fontWeight: 700, lineHeight: 1 } }, "\u203A")))),
            METHODS.every(m => grossByMethod[m.id] === 0) && React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 13, padding: "4px 0" } }, "No spend logged yet")),
        React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 2, textTransform: "uppercase" } }, "By category"),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginBottom: 10 } }, "Personal spend only"),
            categoryRows.map(r => (React.createElement("button", { key: r.cat ? r.cat.id : "uncat", onClick: () => setCategoryDetail(r.cat ? r.cat.id : "uncat"), style: { width: "100%", display: "flex", alignItems: "center", gap: 10, padding: "7px 0", background: "none", border: "none", borderBottom: "1px solid var(--border)", cursor: "pointer", textAlign: "left" } },
                r.cat
                    ? React.createElement("span", { style: { width: 22, height: 22, borderRadius: "50%", background: r.cat.color, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 } },
                        React.createElement(CategoryIcon, { icon: r.cat.icon, size: 13, color: readableIconColor(r.cat.color) }))
                    : React.createElement("span", { style: { width: 22, height: 22, borderRadius: "50%", background: "var(--surface-2)", display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: "var(--text-muted)", fontSize: 13 } }, "\u2205"),
                React.createElement("span", { style: { flex: 1, fontSize: 13, color: r.cat ? "var(--text-body)" : "var(--text-tertiary)" } }, r.cat ? r.cat.name : "Uncategorised"),
                React.createElement("span", { style: { fontWeight: 600, color: r.cat ? readableChipColor(r.cat.color) : "var(--text-tertiary)", fontSize: 13 } }, fmt(r.total)),
                React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 20, fontWeight: 700, lineHeight: 1 } }, "\u203A")))),
            categoryRows.length === 0 && React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 13, padding: "4px 0" } }, "No personal spend logged yet")),
        React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Weekly breakdown"),
            [...weekRows].reverse().map(({ week, total, byMethod, budget }, i, arr) => (React.createElement("div", { key: week.index, style: { marginBottom: i < arr.length - 1 ? 12 : 0, paddingBottom: i < arr.length - 1 ? 12 : 0, borderBottom: i < arr.length - 1 ? "1px solid var(--border)" : "none" } },
                React.createElement("div", { onClick: onGoToWeek ? () => onGoToWeek(week.index) : undefined, style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 6, cursor: onGoToWeek ? "pointer" : "default" } },
                    React.createElement("span", { style: { fontSize: 13, fontWeight: 700, color: "var(--text-heading)" } },
                        "Week ",
                        week.index),
                    React.createElement("span", { style: { fontSize: 13, fontWeight: 700, color: total > budget ? "#ef4444" : "var(--text-body)", display: "inline-flex", alignItems: "baseline", gap: 6 } },
                        fmt(total),
                        " ",
                        React.createElement("span", { style: { color: "var(--text-secondary)", fontWeight: 400 } },
                            "/ ",
                            fmt(budget)),
                        onGoToWeek && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 16, fontWeight: 700, lineHeight: 1 } }, "\u203A"))),
                React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 8 } },
                    METHODS.filter(m => byMethod[m.id] > 0).map(m => (React.createElement("div", { key: m.id, style: { display: "flex", alignItems: "center", gap: 5, fontSize: 11, color: "var(--text-tertiary)" } },
                        React.createElement("span", { style: { ...S.dot, background: m.color } }),
                        m.name,
                        " ",
                        fmt(byMethod[m.id])))),
                    METHODS.every(m => byMethod[m.id] === 0) && React.createElement("span", { style: { fontSize: 11, color: "var(--text-muted)" } }, "Nothing logged")))))),
        rankedItems.length > 0 && (() => {
            const rows = spendView === "txn" ? rankedItems : rankedLabels;
            const shown = rows.slice(0, SPEND_PREVIEW);
            const hidden = rows.length - shown.length;
            return (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
                React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10, gap: 8 } },
                    React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase" } }, "Largest spends"),
                    React.createElement("div", { style: { display: "flex", gap: 4 } },
                        React.createElement("button", { style: spendSegBtn(spendView === "txn"), onClick: () => setSpendView("txn") }, "By transaction"),
                        React.createElement("button", { style: spendSegBtn(spendView === "label"), onClick: () => setSpendView("label") }, "By label"))),
                spendView === "txn"
                    ? shown.map((item, i) => React.createElement(SpendTxnRow, { key: i, item: item, sep: i < shown.length - 1, onEditEntry: onEditEntry }))
                    : shown.map((g, i) => React.createElement(SpendLabelRow, { key: i, group: g, sep: i < shown.length - 1, onOpen: () => setLabelDetail(g) })),
                hidden > 0 && (React.createElement("button", { onClick: () => setShowAllSpends(true), style: { width: "100%", background: "none", border: "none", borderTop: "1px solid var(--border)", color: "var(--text-tertiary)", padding: "10px 0 0", marginTop: 6, fontSize: 12, fontWeight: 600, cursor: "pointer", textAlign: "center" } },
                    "View all ",
                    rows.length,
                    " ",
                    spendView === "txn" ? "transactions" : "labels",
                    " \u203A"))));
        })(),
        totalSpent > 0 && totalPinned > 0 && totalEntries > 0 && (React.createElement("div", { style: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 14, padding: "14px", marginBottom: 12 } },
            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", marginBottom: 10, textTransform: "uppercase" } }, "Spend source"),
            React.createElement("div", { style: { height: 6, background: "var(--surface-2)", borderRadius: 3, overflow: "hidden", marginBottom: 8, display: "flex" } },
                React.createElement("div", { style: { height: "100%", width: sourcePct + "%", background: "#0369a1" } }),
                React.createElement("div", { style: { height: "100%", width: (100 - sourcePct) + "%", background: "#06b6d4" } })),
            React.createElement("div", { style: { display: "flex", justifyContent: "space-between", fontSize: 11 } },
                React.createElement("span", { style: { color: "#0369a1" } },
                    "\u25CF Pinned costs ",
                    fmt(totalPinned)),
                React.createElement("span", { style: { color: "#06b6d4" } },
                    "Quick-logged ",
                    fmt(totalEntries),
                    " \u25CF")))),
        methodDetail && (React.createElement(MethodDetailModal, { method: methodDetail, groups: transactionsFor(methodDetail), gross: grossByMethod[methodDetail], net: methodTotals[methodDetail], onEditEntry: onEditEntry ? (entry) => { setMethodDetail(null); onEditEntry(entry); } : null, onClose: () => setMethodDetail(null) })),
        categoryDetail && (React.createElement(CategoryDetailModal, { cat: categoryDetail === "uncat" ? null : CATEGORY_BY_ID[categoryDetail], groups: transactionsForCategory(categoryDetail === "uncat" ? null : categoryDetail), total: categoryDetail === "uncat" ? uncategorisedTotal : (byCategory[categoryDetail] || 0), onEditEntry: onEditEntry ? (entry) => { setCategoryDetail(null); onEditEntry(entry); } : null, onClose: () => setCategoryDetail(null) })),
        showAllSpends && (React.createElement(AllSpendsModal, { view: spendView, onView: setSpendView, items: rankedItems, labels: rankedLabels, total: rankedTotal, onEditEntry: onEditEntry, onOpenLabel: setLabelDetail, onClose: () => setShowAllSpends(false) })),
        labelDetail && (React.createElement(LabelDetailModal, { group: labelDetail, groups: groupByWeek(labelDetail.items, weeks), onEditEntry: onEditEntry ? (entry) => { setLabelDetail(null); onEditEntry(entry); } : null, onClose: () => setLabelDetail(null) })),
        (waterfallDetail === "business" || waterfallDetail === "split") && (React.createElement(SpendTypeDetailModal, { title: waterfallDetail === "business" ? "Business spend" : "Split spend", color: waterfallDetail === "business" ? "#f59e0b" : "#a855f7", total: waterfallDetail === "business" ? businessTotal : splitTotal, groups: transactionsForType(waterfallDetail === "business" ? "business" : "excluded"), onEditEntry: onEditEntry ? (entry) => { setWaterfallDetail(null); onEditEntry(entry); } : null, onClose: () => setWaterfallDetail(null) })),
        waterfallDetail === "credits" && (React.createElement(CreditsDetailModal, { total: totalCredits, groups: creditGroups, onEditCredit: onEditCredit ? (credit) => { setWaterfallDetail(null); onEditCredit(credit); } : null, onClose: () => setWaterfallDetail(null) }))));
}
// ─── Largest Spends rows ──────────────────────────────────────────────────────
// Shared by the Summary card (which previews the leading few) and the "View all" modal (which shows
// the complete ranking), so the two renderings can't drift apart.
// Tabs for the reconciliation sheet's two pages. A function, not an entry in S, because S is
// evaluated once at load and this depends on which page is showing.
const reconTabBtn = (on) => ({
    flex: 1, background: on ? "var(--surface-2)" : "transparent",
    border: `1px solid ${on ? "var(--border-strong)" : "transparent"}`, borderRadius: 6,
    // --text-muted here made the inactive tab look disabled rather than like the other half of a
    // pair, which was most of why the second page went unnoticed.
    color: on ? "var(--text-heading)" : "var(--text-tertiary)",
    padding: "7px 4px", fontSize: 12, fontWeight: on ? 700 : 600, cursor: "pointer",
});
const spendSegBtn = (on) => ({ background: on ? "var(--surface-2)" : "transparent", border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 6, color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "4px 8px", fontSize: 11, fontWeight: on ? 600 : 500, cursor: "pointer" });
function SpendTxnRow({ item, sep, onEditEntry }) {
    // Real entries tap to edit; pins (no entry ref) stay read-only.
    const editable = item.entry && onEditEntry;
    return (React.createElement("div", { onClick: editable ? () => onEditEntry(item.entry) : undefined, style: { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: editable ? "pointer" : "default" } },
        React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[item.method] || "var(--text-secondary)" } }),
        React.createElement("span", { style: { flex: 1, fontSize: 13, color: item.type === "business" ? "#f59e0b" : "var(--text-body)" } },
            item.desc,
            item.type === "business" && React.createElement("span", { style: { ...S.badge, background: chipColors("#f59e0b").bg, color: "#f59e0b" } }, "work")),
        React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color: item.type === "business" ? "#f59e0b" : "var(--text-primary)" } }, fmt(item.amount)),
        editable && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15 } }, "\u203A")));
}
function SpendLabelRow({ group, sep, onOpen }) {
    return (React.createElement("div", { onClick: onOpen, style: { display: "flex", alignItems: "center", gap: 8, padding: "6px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: "pointer" } },
        React.createElement("span", { style: { ...S.dot, background: group.method ? (METHOD_COLOR[group.method] || "var(--text-secondary)") : "var(--text-secondary)" } }),
        React.createElement("span", { style: { flex: 1, fontSize: 13, color: group.type === "business" ? "#f59e0b" : "var(--text-body)" } },
            group.desc,
            group.count > 1 && React.createElement("span", { style: { color: "var(--text-secondary)", fontWeight: 400 } },
                " \u00D7",
                group.count)),
        React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color: group.type === "business" ? "#f59e0b" : "var(--text-primary)" } }, fmt(group.total)),
        React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15 } }, "\u203A")));
}
// ─── All Spends Modal ─────────────────────────────────────────────────────────
// "View all" from the Summary "Largest spends" card: the complete ranking, highest to lowest, with
// the same By transaction / By label toggle. The toggle is the card's own state, so the modal opens
// on whichever view you were already looking at and the card reflects any change on close.
//
// Tapping a row leaves this modal mounted rather than closing it first: the label breakdown (and the
// entry editor) stack on top, so dismissing one drops you back into the ranking with your scroll
// position intact — the point of the screen being to work down a long list.
function AllSpendsModal({ view, onView, items, labels, total, onEditEntry, onOpenLabel, onClose }) {
    const isTxn = view === "txn";
    const rows = isTxn ? items : labels;
    return (React.createElement(Modal, { onClose: onClose, title: "Largest spends" },
        React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, gap: 8 } },
            React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)" } },
                rows.length,
                " ",
                isTxn ? (rows.length === 1 ? "transaction" : "transactions") : (rows.length === 1 ? "label" : "labels"),
                " \u00B7 ",
                fmt(total)),
            React.createElement("div", { style: { display: "flex", gap: 4, flexShrink: 0 } },
                React.createElement("button", { style: spendSegBtn(isTxn), onClick: () => onView("txn") }, "By transaction"),
                React.createElement("button", { style: spendSegBtn(!isTxn), onClick: () => onView("label") }, "By label"))),
        React.createElement("div", { style: { maxHeight: 420, overflowY: "auto" } },
            rows.length === 0 && React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 13, padding: "12px 0", textAlign: "center" } }, "No spend logged yet"),
            isTxn
                ? rows.map((item, i) => React.createElement(SpendTxnRow, { key: i, item: item, sep: i < rows.length - 1, onEditEntry: onEditEntry }))
                : rows.map((g, i) => React.createElement(SpendLabelRow, { key: i, group: g, sep: i < rows.length - 1, onOpen: () => onOpenLabel(g) })))));
}
// ─── Week Grouped List ────────────────────────────────────────────────────────
// Shared list body for the Summary drill-downs: week headers (ascending) punctuating one continuous
// list, each week's rows in the order they were arranged in the week log, then a trailing "Fixed
// costs" section for whole-period pins. Rows stay bespoke per drill-down via renderRow, which
// receives the item, its index within the section, and whether it should draw a separator.
//
// The sections deliberately don't sit in separate blocks: every row keeps its separator except the
// very last one overall, so the rule carries straight through each header and the list scrolls as
// one unbroken run from the end of one week into the start of the next.
//
// These drill-downs stay grouped by WEEK even though entries now carry a spend `day`. Two reasons:
// the drill-downs span the whole period, where day headings would fragment a short list into a
// dozen near-empty sections; and `day` is optional, so any run of older or moved-between-weeks rows
// would collapse into one undated block anyway. The week log is where days earn their keep.
//
// Note the per-transaction date shown here is still nothing: `date` remains the LOGGED-at timestamp
// and is not safe to render — a cross-week move rewrites weekIndex and leaves it alone, so it can
// point outside its own week. `day` is the field that means "when it was spent"; `date` is not.
function WeekGroupedList({ groups, empty, renderRow }) {
    if (!groups.length)
        return React.createElement("div", { style: { color: "var(--text-muted)", fontSize: 13, padding: "12px 0", textAlign: "center" } }, empty);
    const lastGroup = groups.length - 1;
    return (React.createElement("div", { style: { maxHeight: 360, overflowY: "auto" } }, groups.map((g, gi) => (React.createElement("div", { key: g.key },
        React.createElement("div", { style: { fontSize: 10, fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.04em", padding: "10px 0 4px" } }, g.label),
        g.items.map((t, i) => renderRow(t, i, !(gi === lastGroup && i === g.items.length - 1))))))));
}
// ─── Method Detail Modal ──────────────────────────────────────────────────────
function MethodDetailModal({ method, groups, gross, net, onEditEntry, onClose }) {
    const col = METHOD_COLOR[method];
    const reimbursable = gross - net;
    const count = groupCount(groups);
    return (React.createElement(Modal, { onClose: onClose, title: `${METHOD_NAME[method] || method} transactions` },
        React.createElement("div", { style: { display: "flex", gap: 8, marginBottom: 14 } },
            React.createElement("div", { style: { flex: 1, background: "var(--surface-2)", borderRadius: 8, padding: "8px 10px" } },
                React.createElement("div", { style: { fontSize: 10, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.03em" } }, "Gross \u00B7 as charged"),
                React.createElement("div", { style: { fontSize: 17, fontWeight: 800, color: col } }, fmt(gross))),
            React.createElement("div", { style: { flex: 1, background: "var(--surface-2)", borderRadius: 8, padding: "8px 10px" } },
                React.createElement("div", { style: { fontSize: 10, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.03em" } }, "Net \u00B7 your share"),
                React.createElement("div", { style: { fontSize: 17, fontWeight: 800, color: "var(--text-heading)" } }, fmt(net)))),
        React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", marginBottom: 12, padding: "0 2px" } },
            React.createElement("span", { style: { fontSize: 12, color: "var(--text-secondary)" } },
                count,
                " transaction",
                count === 1 ? "" : "s"),
            reimbursable > 0.005 && React.createElement("span", { style: { fontSize: 11, color: "var(--text-tertiary)" } },
                fmt(reimbursable),
                " reimbursable")),
        React.createElement(WeekGroupedList, { groups: groups, empty: "No transactions yet", renderRow: (t, i, sep) => {
                // Entry-backed rows tap to open the standard editor (splits route to the split editor via
                // openEditEntry); pinned rows stay read-only — managed on the Pinned tab.
                const editable = t.entry && onEditEntry;
                return (React.createElement("div", { key: i, onClick: editable ? () => onEditEntry(t.entry) : undefined, style: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: editable ? "pointer" : "default" } },
                    React.createElement("div", { style: { flex: 1 } },
                        React.createElement("div", { style: { fontSize: 13, color: t.type === "business" ? "#f59e0b" : t.type === "excluded" ? "#a855f7" : "var(--text-primary)" } },
                            t.desc,
                            t.type === "business" && React.createElement("span", { style: { ...S.badge, background: chipColors("#f59e0b").bg, color: "#f59e0b" } }, "work"),
                            t.type === "excluded" && React.createElement("span", { style: { ...S.badge, background: chipColors("#a855f7").bg, color: "#a855f7" } }, "reimbursable"))),
                    React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color: t.type === "business" ? "#f59e0b" : t.type === "excluded" ? "#a855f7" : col } }, fmt(t.amount)),
                    editable && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15, marginLeft: 2 } }, "\u203A")));
            } })));
}
// ─── Category Detail Modal ────────────────────────────────────────────────────
// Drill-down from the Summary "By category" card: the personal transactions (entries + pins)
// behind one category's total. `cat` is a category object, or null for Uncategorised.
function CategoryDetailModal({ cat, groups, total, onEditEntry, onClose }) {
    const name = cat ? cat.name : "Uncategorised";
    const count = groupCount(groups);
    return (React.createElement(Modal, { onClose: onClose, title: `${name} spend` },
        React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 10, background: "var(--surface-2)", borderRadius: 8, padding: "10px 12px", marginBottom: 14 } },
            cat
                ? React.createElement("span", { style: { width: 34, height: 34, borderRadius: "50%", background: cat.color, display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0 } },
                    React.createElement(CategoryIcon, { icon: cat.icon, size: 18, color: readableIconColor(cat.color) }))
                : React.createElement("span", { style: { width: 34, height: 34, borderRadius: "50%", background: "var(--surface)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, color: "var(--text-muted)", fontSize: 18 } }, "\u2205"),
            React.createElement("div", null,
                React.createElement("div", { style: { fontSize: 17, fontWeight: 800, color: "var(--text-heading)" } }, fmt(total)),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)" } },
                    count,
                    " transaction",
                    count === 1 ? "" : "s"))),
        React.createElement(WeekGroupedList, { groups: groups, empty: "No transactions yet", renderRow: (t, i, sep) => {
                // Entry-backed rows are tappable to edit (mainly to re-categorise) via the standard
                // Edit spend modal. Pinned rows stay read-only here — they're managed on the Pinned tab.
                const editable = t.entry && onEditEntry;
                return (React.createElement("div", { key: i, onClick: editable ? () => onEditEntry(t.entry) : undefined, style: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: editable ? "pointer" : "default" } },
                    React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[t.method] || "var(--text-secondary)" } }),
                    React.createElement("div", { style: { flex: 1 } },
                        React.createElement("div", { style: { fontSize: 13, color: "var(--text-primary)" } }, t.desc)),
                    React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color: "var(--text-primary)" } }, fmt(t.amount)),
                    editable && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15, marginLeft: 2 } }, "\u203A")));
            } })));
}
// ─── Label Detail Modal ───────────────────────────────────────────────────────
// Drill-down from the Summary "Largest spends · By label" view: every transaction sharing one
// name, summed. Entry-backed rows tap to edit (splits route through openEditEntry); pins are
// read-only, matching the other drill-downs.
function LabelDetailModal({ group, groups, onEditEntry, onClose }) {
    const { desc, total, count } = group;
    return (React.createElement(Modal, { onClose: onClose, title: desc },
        React.createElement("div", { style: { background: "var(--surface-2)", borderRadius: 8, padding: "10px 12px", marginBottom: 14 } },
            React.createElement("div", { style: { fontSize: 17, fontWeight: 800, color: "var(--text-heading)" } }, fmt(total)),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)" } },
                count,
                " transaction",
                count === 1 ? "" : "s")),
        React.createElement(WeekGroupedList, { groups: groups, empty: "No transactions yet", renderRow: (t, i, sep) => {
                const editable = t.entry && onEditEntry;
                return (React.createElement("div", { key: i, onClick: editable ? () => onEditEntry(t.entry) : undefined, style: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: editable ? "pointer" : "default" } },
                    React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[t.method] || "var(--text-secondary)" } }),
                    React.createElement("div", { style: { flex: 1 } },
                        React.createElement("div", { style: { fontSize: 13, color: t.type === "business" ? "#f59e0b" : "var(--text-primary)" } },
                            t.desc,
                            t.type === "business" && React.createElement("span", { style: { ...S.badge, background: chipColors("#f59e0b").bg, color: "#f59e0b" } }, "work"),
                            t.pinned && React.createElement("span", { style: { ...S.badge, background: chipColors("#38bdf8").bg, color: "#38bdf8" } }, "\uD83D\uDCCC fixed"))),
                    React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color: t.type === "business" ? "#f59e0b" : "var(--text-primary)" } }, fmt(t.amount)),
                    editable && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15, marginLeft: 2 } }, "\u203A")));
            } })));
}
// ─── Spend Type Detail Modal ──────────────────────────────────────────────────
// Drill-down from the Summary "Gross vs net" card: the business or split ("not yours")
// transactions (entries + pins) behind one of those subtotals. Pinned rows stay read-only,
// matching the other drill-downs.
function SpendTypeDetailModal({ title, color, total, groups, onEditEntry, onClose }) {
    const count = groupCount(groups);
    return (React.createElement(Modal, { onClose: onClose, title: title },
        React.createElement("div", { style: { background: "var(--surface-2)", borderRadius: 8, padding: "10px 12px", marginBottom: 14 } },
            React.createElement("div", { style: { fontSize: 17, fontWeight: 800, color } }, fmt(total)),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)" } },
                count,
                " transaction",
                count === 1 ? "" : "s")),
        React.createElement(WeekGroupedList, { groups: groups, empty: "No transactions yet", renderRow: (t, i, sep) => {
                const editable = t.entry && onEditEntry;
                return (React.createElement("div", { key: i, onClick: editable ? () => onEditEntry(t.entry) : undefined, style: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: editable ? "pointer" : "default" } },
                    React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[t.method] || "var(--text-secondary)" } }),
                    React.createElement("div", { style: { flex: 1 } },
                        React.createElement("div", { style: { fontSize: 13, color } }, t.desc)),
                    React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color } }, fmt(t.amount)),
                    editable && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15, marginLeft: 2 } }, "\u203A")));
            } })));
}
// ─── Credits Detail Modal ─────────────────────────────────────────────────────
// Drill-down from the Summary "Gross vs net" card: every credit this period. Tappable to edit,
// matching how credits are edited from the week log.
function CreditsDetailModal({ total, groups, onEditCredit, onClose }) {
    const count = groupCount(groups);
    return (React.createElement(Modal, { onClose: onClose, title: "Credits" },
        React.createElement("div", { style: { background: "var(--surface-2)", borderRadius: 8, padding: "10px 12px", marginBottom: 14 } },
            React.createElement("div", { style: { fontSize: 17, fontWeight: 800, color: "#22c55e" } },
                "+",
                fmt(total)),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)" } },
                count,
                " credit",
                count === 1 ? "" : "s",
                " \u00B7 income and transfers in are listed but don't add to your budget")),
        React.createElement(WeekGroupedList, { groups: groups, empty: "No credits yet", renderRow: (c, i, sep) => (React.createElement("div", { key: c.id, onClick: onEditCredit ? () => onEditCredit(c) : undefined, style: { display: "flex", alignItems: "center", gap: 10, padding: "9px 0", borderBottom: sep ? "1px solid var(--border)" : "none", cursor: onEditCredit ? "pointer" : "default" } },
                React.createElement("span", { style: { ...S.dot, background: "#22c55e" } }),
                React.createElement("div", { style: { flex: 1 } },
                    React.createElement("div", { style: { fontSize: 13, color: "#22c55e" } },
                        c.label || "Credit",
                        c.from && React.createElement("span", { style: { color: "var(--text-secondary)" } },
                            " from ",
                            c.from),
                        creditBadge(c) && React.createElement("span", { style: { ...S.badge, background: "var(--surface-2)", color: "var(--text-tertiary)" } }, creditBadge(c)))),
                React.createElement("span", { style: { fontWeight: 600, fontSize: 13, color: "#22c55e" } },
                    "+",
                    fmt(c.amount)),
                onEditCredit && React.createElement("span", { style: { color: "var(--text-tertiary)", fontSize: 15, marginLeft: 2 } }, "\u203A"))) })));
}
// ─── Export: report, ledger, data file ────────────────────────────────────────
// Three views of the same account, built by pure top-level functions so the tests can reach them:
//
//   • buildReportText  — the readable period report. What the Export sheet always produced, but
//     now covering categories, the gross/net waterfall, split/reimbursable detail and Owed.
//   • buildLedgerCSV   — one row per money movement across every period, for a spreadsheet.
//   • buildDataExport  — the lossless, re-importable account (parseDataExport reads it back).
//
// Only the data file round-trips. The report and the CSV are lossy by design — they resolve ids to
// display names and flatten scheduled pins into the occurrences they became — so parseDataExport
// deliberately refuses them rather than importing a half-account that looks complete.
const EXPORT_VERSION = 1;
const EXPORT_TYPE_LABEL = { personal: "Personal", business: "Work", excluded: "Split (not yours)", credit: "Credit", move: "Move" };
const PAYDAY_LABEL = { "last-working": "last working day", "last-friday": "last Friday", "last-calendar": "last calendar day", "fixed": "fixed date" };
// One CSV field. Quote-wrapped only when it has to be, with any embedded quote doubled — the same
// rules reconcile.js's parseCSV reads back, so a description containing a comma, a quote or a
// newline survives the round trip through a spreadsheet.
function csvEscape(v) {
    const s = v == null ? "" : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
// Pence-exact money for a machine-readable field: no thousands separators and no currency symbol,
// which is what makes the column add up in a spreadsheet. fmt() is for the human-facing report.
const csvMoney = (n) => (Math.round((n || 0) * 100) / 100).toFixed(2);
// Every period, oldest first. reconcilePeriods puts the LIVE period first so it wins any statement
// overlap; a ledger reads chronologically instead, so the order is rebuilt here rather than
// changing a function the matcher depends on.
function exportPeriods(state) {
    const ps = reconcilePeriods(state);
    return [
        ...ps.filter(p => p.archiveIndex !== null).sort((a, b) => a.archiveIndex - b.archiveIndex),
        ...ps.filter(p => p.archiveIndex === null),
    ];
}
// How the payday rule reads in a report header: "last working day", or "fixed date (25th)".
function paydayRuleLabel(d) {
    const kind = d.paydayKind || "last-working";
    const base = PAYDAY_LABEL[kind] || kind;
    return kind === "fixed" ? `${base} (${d.paydayDay || 25})` : base;
}
// ─── Ledger (CSV) ─────────────────────────────────────────────────────────────
// One row per money movement, across the live period and every archive. Scheduled pins are emitted
// as the occurrences they become — matching every figure in the app — while a flat pin, which has
// no week of its own, is emitted once for the whole period with an empty week.
//
// `loggingPeriod` is the pay period the row was logged in ("Sep 2026"). It is NOT always the
// calendar month of `date`: a period runs payday to payday, so a spend on 29 Aug can belong to
// "Sep 2026". Keeping both columns is what lets a spreadsheet group either way.
//
// `range` ({ from, to } as "YYYY-MM-DD" day keys, either end optional) narrows the rows to a date
// window. A row is kept when the span it covers overlaps the window: its own date if it has one,
// otherwise its week (undated entries), otherwise its whole period (flat pins). Falling back to the
// wider span means an undated row near the edge is included rather than silently lost.
//
// Columns added after the original 26 are APPENDED, never inserted, so a spreadsheet that refers to
// an existing column by position keeps working:
//   • status — how far to trust the amount. "logged" / "reconciled" for what you entered (the latter
//     once a statement has matched it); for a pinned cost, "confirmed" when that occurrence's amount
//     was set by hand or matched to a statement, "unconfirmed" when it is still just the pin's
//     standing amount, and "upcoming" when its date hasn't arrived yet.
//   • spendGroup — housing / essentials / discretionary, from the row's category (see
//     categoryGroupOf). Only personal spending has one; a personal row whose category has no group,
//     or that has no category, says "unclassified" so it shows up rather than disappearing.
//   • dateBasis — where `date` came from. "exact" is the day you picked; "scheduled" is a pinned
//     cost's own date. Rows logged before day-specific logging have no day, so `date` is filled with
//     an ESTIMATE rather than left blank: "estimated-logged" is the day it was logged, used only when
//     that falls inside the row's own week; otherwise "estimated-week", the last day of that week.
//     A flat (one-off) pin covers its whole period and has no date — "period", `date` left blank.
//     Nothing stored is changed; the estimate exists only in the export.
//   • cardAccount / accountType — which real account the card is, from Customisation (see
//     methodKindOf). Blank until set, except the built-in Amex (credit-card) and Cash (cash).
//   • creditKind — for incoming money: refund or gift; older credits may also say income /
//     transfer / interest / other (no longer offered), or "unspecified" for a credit logged before
//     kinds existed. Blank on spending rows.
//   • claimStatus / claimedOn — a work expense's stage: "not claimed", "claimed" (with the date it
//     was marked claimed on the Owed tab) or "paid" (settledOn). Blank for anything not a work claim.
//   • postedDate — the day the statement shows it reaching the card (see postedDateOps), blank until
//     a statement has matched it. `date` stays the day you logged it, which is what decides
//     `loggingPeriod`; this is what lines a row up with a card statement.
//   • repaysAmount / repays — on money in: how much of it paid back Owed items (splits, work), and
//     those items' ids. That part is not in the budget; for anything linked since December 2026 it
//     is the whole credit. On a paid-back item, settledBy is the id of the credit that paid it (the
//     first, when two payments paid one item), blank when it was ticked off by hand.
//   • moveTo / moveToAccountType / movePurpose — on a move between your own accounts (direction
//     "move", type "move"): where the money went, that account's kind, and what it was for. `card`
//     is where it came from — a payment type or an account for moves (Trading 212). A move is
//     neither spending nor income, so it sits in neither total.
//   • moveComesOut — on a move, "yes" when it was ticked as set-aside money (parked to come back
//     out later, or coming back out), else "no"; blank on everything else. The tick is no longer
//     offered, so only moves logged in November–December 2026 can say "yes".
//   • monthlyBudget — the monthly budget of the row's OWN pay period, not today's setting. The
//     Finances Tracker's spending charts draw their budget lines from this and weekBudget, finding
//     both by name.
//   • weekBudget — what the row's week had to spend at the start, as the Week tab shows it before
//     any overspend is carried forward or gift shared out: the weekly budget less a share of the period's one-off
//     pins, scaled to the days in that week (a period's first and last weeks are often short).
//     Blank on rows with no week.
const LEDGER_COLS = ["loggingPeriod", "periodStart", "periodEnd", "week", "weekStart", "weekEnd", "date",
    "description", "note", "amount", "direction", "type", "typeLabel", "category", "categoryId",
    "card", "cardId", "source", "pinFrequency", "splitGroupId", "splitRole", "splitTotal",
    "reimbursable", "settled", "settledOn", "id",
    "status", "spendGroup", "dateBasis", "cardAccount", "accountType", "creditKind", "claimStatus", "claimedOn",
    "postedDate", "repaysAmount", "repays", "settledBy", "moveTo", "moveToAccountType", "movePurpose", "moveComesOut",
    "monthlyBudget", "weekBudget"];
// The two budget columns for one period (see the notes above). The per-week figures come from the
// same two functions the Week tab uses, given no spending so nothing is carried forward, rather than
// from a second copy of the sum that could drift from it. An archive with no budget gives blanks.
function periodBudgetCols(d, weeks) {
    const num = (n) => typeof n === "number" && isFinite(n);
    const byWeek = {};
    if (num(d.weeklyBudget)) {
        const days = weeks.reduce((n, w) => n + w.days.length, 0);
        const { spendableWeekly } = computeBudgetSummary({ ...d, entries: [], credits: [], pins: flatPinsForWeeks(d.pins, weeks) }, days / 7, 0);
        const budgets = getRebalancedBudgets(weeks, [], spendableWeekly, []);
        weeks.forEach(w => { byWeek[w.index] = csvMoney(budgets[w.index]); });
    }
    return { monthly: num(d.monthlyBudget) ? csvMoney(d.monthlyBudget) : "", byWeek };
}
// `range.period` names a pay period as well as its dates: everything logged in it is included, even a
// spend dated just before it started (see filingWeekFor), which its dates alone would leave out.
function ledgerRowInRange(r, range) {
    if (!range || (!range.from && !range.to))
        return true;
    if (range.period && r.loggingPeriod === range.period)
        return true;
    const lo = r.date || r.weekStart || r.periodStart;
    const hi = r.date || r.weekEnd || r.periodEnd;
    if (!lo || !hi)
        return true; // nothing to place it by — keep it rather than drop it
    // Day keys are zero-padded YYYY-MM-DD, so plain string comparison orders them correctly.
    return (!range.from || hi >= range.from) && (!range.to || lo <= range.to);
}
// `opts.today` (a day key, defaulting to today in London) is what "upcoming" is measured against;
// `opts.includeUpcoming` keeps scheduled pin occurrences that haven't happened yet. They are left
// out by default because they are a forecast at the pin's set amount, not a record — exported
// alongside real spending they made a review count money that hadn't left, at a price that might
// not be the one actually charged.
function buildLedgerRows(state, range, opts) {
    const o = opts || {};
    const today = o.today || dayKey(londonNow());
    const includeUpcoming = !!o.includeUpcoming;
    const methods = (state.methods && state.methods.length) ? state.methods : DEFAULT_METHODS;
    const categories = (state.categories && state.categories.length) ? state.categories : DEFAULT_CATEGORIES;
    // A move can name an account for moves as well as a payment type; spending only ever names the
    // latter, so the wider lookup changes nothing for any other row (see moveAccountList).
    const accounts = [...(state.moveAccounts || []), ...methods];
    const methodName = Object.fromEntries(accounts.map(m => [m.id, m.name]));
    const methodById = Object.fromEntries(accounts.map(m => [m.id, m]));
    const catName = Object.fromEntries(categories.map(c => [c.id, c.name]));
    const catById = Object.fromEntries(categories.map(c => [c.id, c]));
    const spendGroup = (type, catId) => (type || "personal") !== "personal" ? ""
        : (categoryGroupOf(catById[catId]) || "unclassified");
    const rows = [];
    const iso = (d) => (d ? dayKey(d) : "");
    const owedType = (t) => t === "business" || t === "excluded";
    exportPeriods(state).forEach(p => {
        const d = p.data;
        const budgets = periodBudgetCols(d, p.weeks);
        // `hint` carries what a missing date can be estimated from: `logged` (when the row was entered)
        // or `real` (a moved pin occurrence's true date). The range filter runs on the row as stored, so
        // an estimate never changes which rows a date range picks up.
        const push = (r, hint) => {
            if (!includeUpcoming && r.status === "upcoming")
                return;
            if (!ledgerRowInRange(r, range))
                return;
            const h = hint || {};
            if (r.date)
                r.dateBasis = r.source === "pinned" ? "scheduled" : "exact";
            else if (h.real) {
                r.date = dayKey(new Date(h.real));
                r.dateBasis = "scheduled";
            }
            else if (r.weekStart) {
                const logged = h.logged && !isNaN(Date.parse(h.logged)) ? dayKey(new Date(h.logged)) : "";
                if (logged && logged >= r.weekStart && logged <= r.weekEnd) {
                    r.date = logged;
                    r.dateBasis = "estimated-logged";
                }
                else {
                    r.date = r.weekEnd;
                    r.dateBasis = "estimated-week";
                }
            }
            else
                r.dateBasis = "period";
            const m = methodById[r.cardId];
            r.cardAccount = (m && m.account) || "";
            r.accountType = methodKindOf(m);
            if (r.creditKind === undefined)
                r.creditKind = "";
            if (r.claimStatus === undefined) {
                r.claimStatus = "";
                r.claimedOn = "";
            }
            if (r.postedDate === undefined)
                r.postedDate = "";
            if (r.repaysAmount === undefined) {
                r.repaysAmount = "";
                r.repays = "";
            }
            if (r.settledBy === undefined)
                r.settledBy = "";
            if (r.moveTo === undefined) {
                r.moveTo = "";
                r.moveToAccountType = "";
                r.movePurpose = "";
                r.moveComesOut = "";
            }
            r.monthlyBudget = budgets.monthly;
            r.weekBudget = budgets.byWeek[r.week] || "";
            rows.push(r);
        };
        const base = {
            loggingPeriod: d.monthLabel || "",
            periodStart: iso(p.weeks.length ? p.weeks[0].start : null),
            periodEnd: iso(p.weeks.length ? p.weeks[p.weeks.length - 1].end : null),
        };
        const weekById = {};
        p.weeks.forEach(w => { weekById[w.index] = w; });
        const weekCols = (idx) => {
            const w = weekById[idx];
            return w ? { week: w.index, weekStart: iso(w.start), weekEnd: iso(w.end) }
                : { week: "", weekStart: "", weekEnd: "" };
        };
        const entries = d.entries || [];
        const pins = d.pins || [];
        // Both halves of a split sum to what the card was actually charged, which is the figure a
        // statement shows and the one neither half carries on its own.
        const splitTotals = {};
        entries.forEach(e => {
            if (e.splitGroupId)
                splitTotals[e.splitGroupId] = (splitTotals[e.splitGroupId] || 0) + (e.amount || 0);
        });
        const spendRow = (e, source, pinFreq) => ({
            ...base, ...weekCols(e.weekIndex),
            date: e.day || "",
            description: e.label || methodName[e.method] || e.method || "",
            // `note` duplicates `label` for most entries (the editor writes both) — only carry it when
            // it actually says something the description doesn't.
            note: e.note && e.note !== e.label ? e.note : "",
            amount: csvMoney(e.amount),
            direction: "out",
            type: e.type || "personal",
            typeLabel: EXPORT_TYPE_LABEL[e.type] || EXPORT_TYPE_LABEL.personal,
            category: e.category ? (catName[e.category] || "") : "",
            categoryId: e.category || "",
            card: methodName[e.method] || e.method || "",
            cardId: e.method || "",
            source, pinFrequency: pinFreq || "",
            splitGroupId: e.splitGroupId || "",
            splitRole: e.splitGroupId ? (e.type === "personal" ? "yours" : "theirs") : "",
            splitTotal: e.splitGroupId && splitTotals[e.splitGroupId] != null ? csvMoney(splitTotals[e.splitGroupId]) : "",
            reimbursable: owedType(e.type) ? "yes" : "no",
            settled: owedType(e.type) ? (e.settledOn ? "yes" : "no") : "",
            settledOn: e.settledOn || "",
            id: e.id || "",
            claimStatus: e.type === "business" && !e.pinned ? (e.settledOn ? "paid" : e.claimedOn ? "claimed" : "not claimed") : "",
            claimedOn: e.type === "business" && e.claimedOn ? e.claimedOn : "",
            status: e.recon || e.postedOn ? "reconciled" : "logged",
            spendGroup: spendGroup(e.type, e.category),
            postedDate: e.postedOn || "",
            settledBy: owedType(e.type) && e.settledBy ? e.settledBy : "",
        });
        entries.forEach(e => push(spendRow(e, "logged", ""), { logged: e.date }));
        expandScheduledPins(pins, p.weeks).forEach(occ => {
            const pin = pins.find(x => x.id === occ.pinId);
            // A moved occurrence has no `day` (see expandScheduledPins) but keeps its real date in `date`.
            const occDay = occ.day || dayKey(new Date(occ.date));
            const confirmed = !!pin && ((pin.amounts && pin.amounts[occ.occKey] != null) || !!(pin.recons && pin.recons[occ.occKey])
                || !!(pin.posted && pin.posted[occ.occKey]));
            const status = occDay > today ? "upcoming" : confirmed ? "confirmed" : "unconfirmed";
            push({ ...spendRow(occ, "pinned", pin ? pin.freq : ""), status }, { real: occ.date });
        });
        flatPinsForWeeks(pins, p.weeks).forEach(pin => push({
            ...base, week: "", weekStart: "", weekEnd: "",
            date: "", description: pin.label || "", note: pin.note || "",
            amount: csvMoney(pin.amount), direction: "out",
            type: pin.type || "personal",
            typeLabel: EXPORT_TYPE_LABEL[pin.type] || EXPORT_TYPE_LABEL.personal,
            category: pin.category ? (catName[pin.category] || "") : "",
            categoryId: pin.category || "",
            card: methodName[pin.method] || pin.method || "",
            cardId: pin.method || "",
            source: "pinned", pinFrequency: pin.freq || "none",
            splitGroupId: "", splitRole: "", splitTotal: "",
            reimbursable: owedType(pin.type) ? "yes" : "no",
            settled: "", settledOn: "", id: pin.id || "",
            // A flat pin is a whole-period cost with no date of its own, so it is only "upcoming" when
            // the whole period is still in the future.
            status: base.periodStart && base.periodStart > today ? "upcoming" : "unconfirmed",
            spendGroup: spendGroup(pin.type, pin.category),
        }));
        (d.credits || []).forEach(c => push({
            ...base, ...weekCols(c.weekIndex),
            date: c.day || "", description: c.label || "Credit", note: c.from || "",
            amount: csvMoney(c.amount), direction: "in",
            type: "credit", typeLabel: EXPORT_TYPE_LABEL.credit,
            category: "", categoryId: "",
            card: methodName[c.method] || c.method || "", cardId: c.method || "",
            source: "logged", pinFrequency: "",
            splitGroupId: "", splitRole: "", splitTotal: "",
            reimbursable: "no", settled: "", settledOn: "", id: c.id || "",
            status: c.recon || c.postedOn ? "reconciled" : "logged",
            spendGroup: "",
            creditKind: c.kind || "unspecified",
            postedDate: c.postedOn || "",
            repaysAmount: c.repaysAmount > 0 ? csvMoney(Math.min(c.amount || 0, c.repaysAmount)) : "",
            repays: c.repaysAmount > 0 && c.repays ? c.repays.join(" ") : "",
        }, { logged: c.date }));
        (d.moves || []).forEach(m => push({
            ...base, ...weekCols(m.weekIndex),
            date: m.day || "", description: m.label || `${methodName[m.from] || m.from || ""} → ${methodName[m.to] || m.to || ""}`, note: "",
            amount: csvMoney(m.amount), direction: "move",
            type: "move", typeLabel: EXPORT_TYPE_LABEL.move,
            category: "", categoryId: "",
            card: methodName[m.from] || m.from || "", cardId: m.from || "",
            source: "logged", pinFrequency: "",
            splitGroupId: "", splitRole: "", splitTotal: "",
            reimbursable: "no", settled: "", settledOn: "", id: m.id || "",
            status: "logged", spendGroup: "",
            moveTo: methodName[m.to] || m.to || "", moveToAccountType: methodKindOf(methodById[m.to]),
            movePurpose: m.purpose || "other",
            moveComesOut: m.comesOut ? "yes" : "no",
        }, { logged: m.date }));
    });
    return rows;
}
function buildLedgerCSV(state, range, opts) {
    const lines = [LEDGER_COLS.join(",")];
    buildLedgerRows(state, range, opts).forEach(r => lines.push(LEDGER_COLS.map(c => csvEscape(r[c])).join(",")));
    return lines.join("\n");
}
// The UK tax year containing `today` (6 April to 5 April), as day keys. `offset` of -1 gives the one
// before. Offered as a preset because a work-expense claim or a self-assessment return is usually
// what someone wants a dated slice of their spending for.
function ukTaxYearRange(today, offset) {
    const y = today.getFullYear();
    const afterStart = today.getMonth() > 3 || (today.getMonth() === 3 && today.getDate() >= 6);
    const startYear = (afterStart ? y : y - 1) + (offset || 0);
    return { from: `${startYear}-04-06`, to: `${startYear + 1}-04-05` };
}
// ─── Finances Tracker figures ──────────────────────────────────────────────────
// One pay period's totals, from buildLedgerRows (so the Report and the spreadsheet agree to the
// penny). `periodStart` is the period's first day key. Own spend is personal spending only, split
// by spend group; card spend is everything out on a card as charged (both halves of a split, work
// included), which is the figure a card statement shows. Money in is by kind, with the part of a
// credit that paid back Owed items pulled out on its own. Scheduled payments that haven't happened
// yet are left out, as the export leaves them out by default.
const CREDIT_KIND_ORDER = ["refund", "gift", "interest", "other", "income", "transfer", "unspecified"];
const CREDIT_KIND_LABEL = { ...Object.fromEntries([...CREDIT_KINDS, ...RETIRED_CREDIT_KINDS].map(k => [k.id, k.label])), unspecified: "Unspecified" };
function financeTrackerFigures(state, periodStart, label) {
    if (!periodStart && !label)
        return null;
    const today = dayKey(londonNow());
    const all = buildLedgerRows(state, null, { includeUpcoming: true }).filter(r => periodStart ? r.periodStart === periodStart : r.loggingPeriod === label);
    const rows = all.filter(r => r.status !== "upcoming");
    // Moves come straight from the period's own list, since the totals need account ids, not names.
    const period = exportPeriods(state).find(p => p.weeks.length && (periodStart ? dayKey(p.weeks[0].start) === periodStart : p.label === label));
    const periodMoves = period ? (period.data.moves || []) : [];
    const sum = (list) => Math.round(list.reduce((t, r) => t + Number(r.amount || 0), 0) * 100) / 100;
    const out = rows.filter(r => r.direction === "out");
    const own = out.filter(r => r.type === "personal");
    const group = (g) => sum(own.filter(r => r.spendGroup === g));
    const isCash = (r) => r.accountType === "cash";
    const moneyIn = {};
    let paidBack = 0;
    rows.filter(r => r.direction === "in").forEach(r => {
        const back = Number(r.repaysAmount || 0);
        paidBack += back;
        const k = r.creditKind || "unspecified";
        moneyIn[k] = Math.round(((moneyIn[k] || 0) + Number(r.amount || 0) - back) * 100) / 100;
    });
    return {
        housing: group("housing"), essentials: group("essentials"), discretionary: group("discretionary"),
        unclassified: group("unclassified"), ownSpend: sum(own),
        cardGross: sum(out.filter(r => !isCash(r))), cashSpend: sum(out.filter(isCash)),
        workSpend: sum(out.filter(r => r.type === "business")),
        moneyIn, paidBack: Math.round(paidBack * 100) / 100,
        moves: moveTotals(periodMoves, moveAccountList(state)),
        unposted: out.filter(r => !isCash(r) && r.source === "logged" && !r.postedDate && r.date && r.date <= today).length,
        upcomingLeftOut: all.length > rows.length,
    };
}
// ─── Report (text) ────────────────────────────────────────────────────────────
// The readable one. `data` is the period being viewed with scheduled pins ALREADY expanded into
// entries (App's effectiveData), so a scheduled cost is described once, on the day it lands.
// `account` is live state, for the account-level lists and the whole-account sections (Owed,
// Savings) — when a past period is on screen those still describe the whole account, which is the
// only thing they can meaningfully mean.
function buildReportText(data, weeks, rebalancedBudgets, account) {
    const acct = account || data;
    const methods = (acct.methods && acct.methods.length) ? acct.methods : DEFAULT_METHODS;
    const categories = (acct.categories && acct.categories.length) ? acct.categories : DEFAULT_CATEGORIES;
    // Payment types first, then accounts for moves, which only a move's from/to can name.
    const mn = (id) => (methods.find(m => m.id === id) || (acct.moveAccounts || []).find(m => m.id === id) || {}).name || id || "—";
    const cn = (id) => { const c = categories.find(x => x.id === id); return c ? c.name : null; };
    const t = computeSummaryTotals(data, methods, categories);
    const L = [];
    const pad = (label, value) => `  ${label}${" ".repeat(Math.max(1, 26 - label.length))}${value}`;
    // Header
    L.push(`SpendTracker — ${data.monthLabel}`);
    if (weeks.length)
        L.push(`${dateStr(weeks[0].start)} – ${dateStr(weeks[weeks.length - 1].end)} · payday: ${paydayRuleLabel(data)}`);
    L.push(`Budget ${fmt(data.monthlyBudget)} monthly · ${fmt(data.weeklyBudget)} weekly`);
    L.push("");
    // The figures a month-end review types into its Monthly row, worked out here so they're copied
    // rather than added up by hand. Built from the spreadsheet export's own rows for this pay period,
    // so the two can never disagree.
    const ft = financeTrackerFigures(acct, weeks.length ? dayKey(weeks[0].start) : null, data.monthLabel);
    if (ft) {
        L.push(`FOR THE FINANCES TRACKER (pay period ${data.monthLabel}${ft.upcomingLeftOut ? ", to date" : ""})`);
        L.push(pad("Housing", fmt(ft.housing)));
        L.push(pad("Essentials", fmt(ft.essentials)));
        L.push(pad("Discretionary", fmt(ft.discretionary)));
        if (ft.unclassified > 0)
            L.push(pad("Unclassified", fmt(ft.unclassified)));
        L.push(pad("= Own spend", fmt(ft.ownSpend)));
        L.push(pad("Card spend, gross", fmt(ft.cardGross)));
        if (ft.cashSpend > 0)
            L.push(pad("Cash spend", fmt(ft.cashSpend)));
        if (ft.workSpend > 0)
            L.push(pad("Work expenses logged", fmt(ft.workSpend)));
        CREDIT_KIND_ORDER.forEach(k => { if (ft.moneyIn[k] > 0)
            L.push(pad(`In: ${CREDIT_KIND_LABEL[k]}`, fmt(ft.moneyIn[k]))); });
        if (ft.paidBack > 0)
            L.push(pad("In: paid back (splits, work)", fmt(ft.paidBack)));
        if (ft.moves.count > 0) {
            L.push(pad("Moved into savings (net)", fmt(ft.moves.netSaved)));
            MOVE_PURPOSES.forEach(p => { if (ft.moves.byPurpose[p.id] > 0)
                L.push(pad(`Moved: ${p.label}`, fmt(ft.moves.byPurpose[p.id]))); });
        }
        // Card spends no statement has matched yet: the reason a statement gap isn't zero.
        if (ft.unposted > 0)
            L.push(pad("Not on a statement yet", `${ft.unposted} card spend${ft.unposted === 1 ? "" : "s"}`));
        L.push("");
    }
    // Gross vs net. Same waterfall as the Summary tab, and it has to reconcile the same way:
    // Work + Split = reimbursable, gross − reimbursable = net, credits below the rule, not in it.
    L.push("GROSS VS NET");
    L.push(pad("Gross (as charged)", fmt(t.grossSpend)));
    L.push(pad("− Work", fmt(t.businessTotal)));
    L.push(pad("− Split (not yours)", fmt(t.splitTotal)));
    L.push(pad("= Net personal spend", fmt(t.netTotal)));
    if (t.totalCredits > 0)
        L.push(pad("Credits (money in)", "+" + fmt(t.totalCredits)));
    if (t.otherMoneyIn > 0)
        L.push(pad("Not in budget (income, transfers, paid back)", fmt(t.otherMoneyIn)));
    const remaining = data.monthlyBudget - t.netTotal + t.totalCredits;
    const rd = remainingDisplay(remaining, data.monthlyBudget);
    L.push(pad(`Of ${fmt(data.monthlyBudget)}`, `${rd.figure} ${rd.label}`));
    L.push("");
    // Weeks, grouped by day. Undated rows (logged before day-specific logging, or moved between
    // weeks, which clears `day`) collect under their own heading rather than being dropped.
    const describe = (e) => {
        const bits = [];
        const cat = e.type === "personal" ? cn(e.category) : null;
        if (cat)
            bits.push(cat);
        bits.push(mn(e.method));
        if (e.type === "business")
            bits.push("work");
        if (e.type === "excluded")
            bits.push("split — not yours");
        if (e.splitGroupId && e.type === "personal")
            bits.push("split — your share");
        if (e.pinned)
            bits.push("pinned");
        if (e.settledOn)
            bits.push(`paid back ${dayKeyLabel(e.settledOn)}`);
        const name = e.label || mn(e.method);
        return `  ${fmt(e.amount).padStart(10)}  ${name}${bits.length ? "  ·  " + bits.join(" · ") : ""}`;
    };
    weeks.forEach(w => {
        const wEntries = (data.entries || []).filter(e => e.weekIndex === w.index);
        const wCredits = (data.credits || []).filter(c => c.weekIndex === w.index);
        const wSpend = wEntries.filter(e => e.type === "personal").reduce((s, e) => s + e.amount, 0);
        const wBudget = rebalancedBudgets[w.index] != null ? rebalancedBudgets[w.index] : data.weeklyBudget;
        L.push(`WEEK ${w.index} (${dateStr(w.start)} – ${dateStr(w.end)}) — ${fmt(wSpend)} of ${fmt(wBudget)}`);
        if (wEntries.length === 0 && wCredits.length === 0) {
            L.push("  (nothing logged)");
        }
        else {
            const days = {};
            const undated = [];
            wEntries.forEach(e => { if (e.day)
                (days[e.day] = days[e.day] || []).push(e);
            else
                undated.push(e); });
            wCredits.forEach(c => { if (c.day)
                (days[c.day] = days[c.day] || []).push({ ...c, type: "credit" });
            else
                undated.push({ ...c, type: "credit" }); });
            Object.keys(days).sort().forEach(k => {
                L.push(`  ${dayKeyLabel(k)}`);
                days[k].sort((a, b) => effOrder(a) - effOrder(b)).forEach(e => {
                    L.push(e.type === "credit" ? `  ${("+" + fmt(e.amount)).padStart(10)}  ${e.label || "Credit"}  ·  ${mn(e.method)}${e.from ? " · from " + e.from : ""}` : describe(e));
                });
            });
            if (undated.length) {
                L.push("  Undated");
                undated.forEach(e => L.push(e.type === "credit" ? `  ${("+" + fmt(e.amount)).padStart(10)}  ${e.label || "Credit"}` : describe(e)));
            }
        }
        L.push("");
    });
    // Flat pins — whole-period fixed costs with no week of their own. Scheduled ones already
    // appeared above, on the day each occurrence landed.
    const flatPins = data.pins || [];
    if (flatPins.length) {
        L.push("FIXED COSTS (whole period)");
        flatPins.forEach(p => {
            const bits = [mn(p.method)];
            const cat = p.type !== "business" && p.type !== "excluded" ? cn(p.category) : null;
            if (cat)
                bits.unshift(cat);
            if (p.type === "business")
                bits.push("work");
            if (p.type === "excluded")
                bits.push("split — not yours");
            L.push(`  ${fmt(p.amount || 0).padStart(10)}  ${p.label}  ·  ${bits.join(" · ")}`);
        });
        L.push("");
    }
    if (t.categoryRows.length) {
        L.push("BY CATEGORY (net personal spend)");
        t.categoryRows.forEach(r => L.push(pad(r.cat ? r.cat.name : "Uncategorised", fmt(r.total))));
        L.push("");
    }
    const usedCards = methods.filter(m => t.grossByMethod[m.id] > 0);
    if (usedCards.length) {
        L.push("BY CARD");
        L.push(pad("", "gross · net"));
        usedCards.forEach(m => L.push(pad(m.name, `${fmt(t.grossByMethod[m.id])} · ${fmt(t.netByMethod[m.id] || 0)}`)));
        L.push("");
    }
    // Largest spends — personal and work, excluding credits and the half of a split that was never
    // yours, matching the Summary tab's own ranking.
    const ranked = [
        ...(data.entries || []).filter(e => e.type !== "credit" && e.type !== "excluded")
            .map(e => ({ desc: e.label || mn(e.method), amount: e.amount })),
        ...flatPins.filter(p => p.type !== "excluded").map(p => ({ desc: p.label, amount: p.amount || 0 })),
    ].sort((a, b) => b.amount - a.amount).slice(0, 10);
    if (ranked.length) {
        L.push("LARGEST SPENDS");
        ranked.forEach(r => L.push(pad(r.desc, fmt(r.amount))));
        L.push("");
    }
    // Moves between your own accounts this period. Not spending, so they sit apart from everything above.
    const periodMoves = (data.moves || []).slice().sort((a, b) => ((a.day || "") < (b.day || "") ? -1 : (a.day || "") > (b.day || "") ? 1 : 0));
    if (periodMoves.length) {
        L.push("MOVES BETWEEN YOUR ACCOUNTS");
        periodMoves.forEach(m => L.push(`  ${fmt(m.amount).padStart(10)}  ${mn(m.from)} → ${mn(m.to)}  ·  ${MOVE_PURPOSE_LABEL[m.purpose] || "Other"}${comesOutNote(m, acct.moveAccounts)}${m.day ? " · " + dayKeyLabel(m.day) : ""}${m.label ? " · " + m.label : ""}`));
        L.push("");
    }
    // Owed and Savings describe the whole account, not the period on screen.
    const owedRows = owedItems(acct);
    const owed = owedTotals(owedRows);
    if (owedRows.length) {
        L.push("OWED BACK TO YOU (whole account)");
        L.push(pad("Outstanding", `${fmt(owed.total)} across ${owed.outstanding} item${owed.outstanding === 1 ? "" : "s"}`));
        L.push(pad("  of which work", fmt(owed.work)));
        L.push(pad("  of which splits", fmt(owed.split)));
        owedRows.filter(r => !r.settled).forEach(r => {
            L.push(`  ${fmt(r.entry.amount).padStart(10)}  ${r.entry.label || mn(r.entry.method)}  ·  ${r.kind} · ${r.periodLabel}${r.entry.day ? " · " + dayKeyLabel(r.entry.day) : ""}`);
        });
        const settledCount = owedRows.filter(r => r.settled).length;
        if (settledCount)
            L.push(pad("Already paid back", `${settledCount} item${settledCount === 1 ? "" : "s"}`));
        L.push("");
    }
    const history = acct.monthHistory || [];
    if (history.length) {
        L.push("SAVINGS (completed periods)");
        history.slice().reverse().forEach(m => L.push(pad(m.monthLabel, fmt(periodLeftover(m)))));
        L.push(pad("Total", fmt(history.reduce((s, m) => s + periodLeftover(m), 0))));
        L.push("");
    }
    return L.join("\n").replace(/\n+$/, "\n");
}
// ─── Data file (JSON) ─────────────────────────────────────────────────────────
// The lossless one: everything the app needs to come back up fully working. Envelope mirrors
// crypto.js's exportVaultJSON so the two files are recognisably siblings.
//
// `statements` is deliberately left out — a saved bank statement is a bulky, re-uploadable,
// device-local cache, not account data, and REPLACE_STATE keeps whatever the importing device has.
// Everything else survives: entries keep splitGroupId/category/settledOn/recon, pins keep their
// schedule and their per-occurrence skip/move/reorder/amount overrides, and each archived period
// keeps its own budget and payday snapshot so its figures still recompute correctly.
function buildDataExport(state, build) {
    const src = state || {};
    const data = {};
    Object.keys(src).forEach(k => { if (k !== "statements")
        data[k] = src[k]; });
    return JSON.stringify({
        app: "SpendTracker",
        kind: "data-export",
        version: EXPORT_VERSION,
        exportedAt: new Date().toISOString(),
        build: build || null,
        data,
    }, null, 2);
}
// Validate an imported data export and hand back the state inside it. Throws with plain English —
// this is the only feedback anyone gets when a file won't go in, so each failure says what the
// file actually is rather than how it failed to parse.
function parseDataExport(text) {
    let obj;
    try {
        obj = JSON.parse(text);
    }
    catch (e) {
        throw new Error("That doesn't look like an export — the text isn't valid.");
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj))
        throw new Error("That isn't a SpendTracker export.");
    // The encrypted account backup is a different file that imports somewhere else. Say so, rather
    // than failing with a shape error nobody can act on.
    if (obj.kind === "vault-backup" || (obj.vault && obj.vault.wraps) || (obj.wraps && obj.state)) {
        throw new Error("That's an encrypted account backup, not a data export — use Import account for it.");
    }
    if (obj.version && Number(obj.version) > EXPORT_VERSION) {
        throw new Error("That export came from a newer version of SpendTracker. Update this device first, then import it.");
    }
    // A bare state object is accepted too, so a file someone has unwrapped by hand still imports.
    const data = obj.kind === "data-export" ? obj.data : obj;
    if (!data || typeof data !== "object" || Array.isArray(data))
        throw new Error("That isn't a SpendTracker export.");
    ["entries", "pins", "credits", "moves", "moveAccounts", "monthHistory", "methods", "categories"].forEach(k => {
        if (data[k] !== undefined && !Array.isArray(data[k]))
            throw new Error(`That export is damaged — "${k}" isn't a list.`);
    });
    if (data.monthlyBudget !== undefined && typeof data.monthlyBudget !== "number") {
        throw new Error("That export is damaged — the monthly budget isn't a number.");
    }
    if (!Array.isArray(data.entries) && !Array.isArray(data.pins) && !Array.isArray(data.monthHistory)) {
        throw new Error("That isn't a SpendTracker export — there's nothing in it to import.");
    }
    return { data, exportedAt: obj.exportedAt || null, version: Number(obj.version) || 1 };
}
// What's actually in a parsed export, for the line shown above the import's confirm step. Counting
// the archives too is the point: "1,204 transactions" is what makes replacing the device's data a
// decision rather than a leap.
function dataExportSummary(data) {
    const archives = data.monthHistory || [];
    const count = (k) => (data[k] || []).length + archives.reduce((s, m) => s + ((m[k] || []).length), 0);
    return {
        transactions: count("entries"),
        credits: count("credits"),
        pins: (data.pins || []).length,
        periods: archives.length,
        monthlyBudget: typeof data.monthlyBudget === "number" ? data.monthlyBudget : null,
        monthLabel: data.monthLabel || "",
    };
}
// Hand the browser a generated file. Shared by every export format and by the encrypted account
// backup, which is where this started life.
function downloadFile(name, mime, text) {
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// "July 2026" -> "july-2026", for a filename that sorts and doesn't need quoting.
const exportSlug = (s) => String(s || "export").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
// ─── Export Modal ─────────────────────────────────────────────────────────────
// Three formats off one sheet (see the builders above). The scope difference matters and is stated
// in the sheet: Report and Ledger describe the period on screen — which is an ARCHIVE when a past
// period is being viewed, since `data` is App's effectiveData — while the Data file is always the
// whole live account, because a partial account is no use to import.
function ExportModal({ data, account, weeks, rebalancedBudgets, onClose }) {
    const [format, setFormat] = useState("report");
    const [copied, setCopied] = useState(false);
    // Spreadsheet date window, as day keys. Both empty = everything, which is what the sheet always
    // exported before the range existed.
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    // Off by default: a scheduled payment that hasn't happened yet is a forecast, not a transaction.
    const [includeUpcoming, setIncludeUpcoming] = useState(false);
    const build = (window.SpendVault && window.SpendVault.build) || null;
    const periodSlug = exportSlug(data.monthLabel);
    const today = londonNow();
    const livePeriod = reconcilePeriods(account)[0];
    const PRESETS = [
        { label: "All time", range: { from: "", to: "" } },
        { label: "This period", range: livePeriod.weeks.length
                ? { from: dayKey(livePeriod.weeks[0].start), to: dayKey(livePeriod.weeks[livePeriod.weeks.length - 1].end) }
                : { from: "", to: "" } },
        { label: "This tax year", range: ukTaxYearRange(today, 0) },
        { label: "Last tax year", range: ukTaxYearRange(today, -1) },
    ];
    const rangeBackwards = from && to && from > to;
    const onThisPeriod = !!from && from === PRESETS[1].range.from && to === PRESETS[1].range.to;
    const range = onThisPeriod ? { from, to, period: livePeriod.label } : { from, to };
    const ledgerOpts = { includeUpcoming };
    const ledgerCount = format === "ledger" && !rangeBackwards ? buildLedgerRows(account, range, ledgerOpts).length : 0;
    const rangeSlug = from || to ? `${from || "start"}-to-${to || dayKey(today)}` : exportSlug(dayKey(today));
    const FORMATS = {
        report: {
            label: "Report",
            blurb: "The period in full — every spend by day, the gross/net split, categories, cards, what you're owed.",
            make: () => buildReportText(data, weeks, rebalancedBudgets, account),
            name: `spendtracker-report-${periodSlug}.txt`,
            mime: "text/plain",
        },
        ledger: {
            label: "Spreadsheet",
            blurb: "Every transaction in the dates you choose, one row each, with all its detail in columns — including the pay period it was logged in. Opens in Excel or Numbers. This is a view of your data, not the file to import.",
            make: () => {
                if (rangeBackwards)
                    throw new Error("the start date is after the end date");
                return buildLedgerCSV(account, range, ledgerOpts);
            },
            name: `spendtracker-ledger-${rangeSlug}.csv`,
            mime: "text/csv",
        },
        data: {
            label: "Data file",
            blurb: "Your whole account — every period, pinned cost, category, card and setting. This is the one that imports back into SpendTracker.",
            make: () => buildDataExport(account, build),
            name: `spendtracker-data-${exportSlug(new Date().toISOString().slice(0, 10))}.json`,
            mime: "application/json",
        },
    };
    const active = FORMATS[format];
    // Rebuilt on every render, which is cheap next to the encrypt-on-every-change the app already
    // does, and keeps the preview honest if anything changes underneath.
    let text = "";
    let err = "";
    try {
        text = active.make();
    }
    catch (e) {
        err = "Couldn't build that export: " + (e.message || "unknown error");
    }
    function copy() {
        navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => { });
    }
    const chip = (on) => ({
        flex: 1, background: on ? "var(--surface-2)" : "var(--surface)",
        border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8,
        color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "8px 4px",
        fontSize: 12, fontWeight: 600, cursor: "pointer",
    });
    return (React.createElement(Modal, { onClose: onClose, title: "Export" },
        React.createElement("div", { style: { display: "flex", gap: 6, marginBottom: 10 } }, Object.keys(FORMATS).map(k => (React.createElement("button", { key: k, style: chip(format === k), onClick: () => { setFormat(k); setCopied(false); } }, FORMATS[k].label)))),
        React.createElement("div", { style: { fontSize: 12, color: "var(--text-tertiary)", lineHeight: 1.5, marginBottom: 10 } }, active.blurb),
        format === "ledger" && (React.createElement("div", { style: { marginBottom: 10 } },
            React.createElement("div", { style: { display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 8 } }, PRESETS.map(p => {
                const on = p.range.from === from && p.range.to === to;
                return React.createElement("button", { key: p.label, style: { ...chip(on), flex: "1 1 auto", padding: "6px 8px", fontSize: 11 }, onClick: () => { setFrom(p.range.from); setTo(p.range.to); setCopied(false); } }, p.label);
            })),
            React.createElement("div", { style: { display: "flex", gap: 8 } },
                React.createElement("label", { style: { flex: 1, fontSize: 11, color: "var(--text-muted)" } },
                    "From",
                    React.createElement("input", { type: "date", "aria-label": "From date", style: { ...S.input, marginTop: 4, fontSize: 13 }, value: from, max: to || undefined, onChange: e => { setFrom(e.target.value); setCopied(false); } })),
                React.createElement("label", { style: { flex: 1, fontSize: 11, color: "var(--text-muted)" } },
                    "To",
                    React.createElement("input", { type: "date", "aria-label": "To date", style: { ...S.input, marginTop: 4, fontSize: 13 }, value: to, min: from || undefined, onChange: e => { setTo(e.target.value); setCopied(false); } }))),
            React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 6, lineHeight: 1.5 } },
                rangeBackwards ? null : `${ledgerCount} row${ledgerCount === 1 ? "" : "s"}`,
                !from && !to ? " · leave both blank for everything" : "",
                " ",
                "\u00B7 undated items are included when their week falls in the range, with a best-guess date (the dateBasis column says which)."),
            React.createElement("label", { style: { display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 12, color: "var(--text-body)", cursor: "pointer" } },
                React.createElement("input", { type: "checkbox", checked: includeUpcoming, onChange: e => { setIncludeUpcoming(e.target.checked); setCopied(false); } }),
                "Include scheduled payments that haven't happened yet"))),
        format === "data" && (React.createElement("div", { style: { background: chipColors("#f59e0b").bg, border: "1px solid #f59e0b", borderRadius: 10, padding: "10px 12px", fontSize: 11, color: "#f59e0b", lineHeight: 1.6, marginBottom: 10 } },
            React.createElement("strong", null, "This file is not encrypted."),
            " Anyone who opens it can read everything you've logged. For a copy that's safe to store or send to yourself, use ",
            React.createElement("strong", null, "Export account"),
            " in Settings instead \u2014 that one stays locked behind your passphrase.")),
        err
            ? React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 12 } }, err)
            : React.createElement("div", { style: { background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: "12px", fontFamily: "monospace", fontSize: 11, color: "var(--text-tertiary)", whiteSpace: "pre", overflow: "auto", maxHeight: 300, marginBottom: 12, lineHeight: 1.6 } }, text.length > 4000 ? text.slice(0, 4000) + "\n…\n(the full export is copied and downloaded in one piece)" : text),
        React.createElement("div", { style: { display: "flex", gap: 8 } },
            React.createElement("button", { style: { ...S.btn, background: copied ? "#16a34a" : "#0369a1", flex: 1, ...(text ? {} : { opacity: 0.5 }) }, disabled: !text, onClick: copy }, copied ? "✓ Copied" : "Copy"),
            React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1, ...(text ? {} : { opacity: 0.5 }) }, disabled: !text, onClick: () => downloadFile(active.name, active.mime, text) }, "Download"))));
}
// ─── Account backup: export (encrypted, portable) ─────────────────────────────
// The backup is the encrypted vault from crypto.js — ciphertext only, safe to copy or
// save as a file. Import it in another browser/device (Settings or the welcome screen).
function BackupModal({ onClose }) {
    const [text, setText] = useState("");
    const [err, setErr] = useState("");
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        let cancelled = false;
        if (window.SpendVault && window.SpendVault.exportBackup) {
            window.SpendVault.exportBackup()
                .then(t => { if (!cancelled)
                setText(t); })
                .catch(e => { if (!cancelled)
                setErr(e.message || "Couldn't build the backup."); });
        }
        else
            setErr("Backup isn't available.");
        return () => { cancelled = true; };
    }, []);
    function copy() {
        navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 2000); }).catch(() => { });
    }
    function download() { downloadFile("spendtracker-backup.json", "application/json", text); }
    return (React.createElement(Modal, { onClose: onClose, title: "Export account" },
        React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", lineHeight: 1.5, marginBottom: 12 } },
            "This is your ",
            React.createElement("strong", null, "encrypted"),
            " account \u2014 it can only be opened with your passphrase or recovery code, so it's safe to save or send to yourself. Import it in another browser or on a new phone to carry everything across."),
        err && React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 10 } }, err),
        React.createElement("div", { style: { background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: "12px", fontFamily: "monospace", fontSize: 10, color: "var(--text-secondary)", whiteSpace: "pre-wrap", wordBreak: "break-all", maxHeight: 150, overflowY: "auto", marginBottom: 12, lineHeight: 1.5 } }, text ? (text.length > 500 ? text.slice(0, 500) + "\n…" : text) : "Preparing…"),
        React.createElement("div", { style: { display: "flex", gap: 8 } },
            React.createElement("button", { style: { ...S.btn, background: copied ? "#16a34a" : "#0369a1", flex: 1, ...(text ? {} : { opacity: 0.5 }) }, disabled: !text, onClick: copy }, copied ? "✓ Copied" : "Copy backup"),
            React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1, ...(text ? {} : { opacity: 0.5 }) }, disabled: !text, onClick: download }, "Download file"))));
}
// ─── Account backup: import (wipes current, installs the imported account) ────
function ImportBackupModal({ onClose }) {
    const [text, setText] = useState("");
    const [err, setErr] = useState("");
    const [busy, setBusy] = useState(false);
    // Two-step guard on a destructive action. Named `confirming`, not `confirm`: a bare `confirm`
    // resolves to window.confirm — always truthy — which silently skipped this step entirely and
    // put "Wipe & import" straight in front of anyone who opened the sheet.
    const [confirming, setConfirming] = useState(false);
    function onFile(e) {
        const f = e.target.files && e.target.files[0];
        if (!f)
            return;
        f.text().then(t => { setText(t); setErr(""); }).catch(() => setErr("Couldn't read that file."));
    }
    async function doImport() {
        setBusy(true);
        setErr("");
        try {
            await window.SpendVault.importBackup(text);
        } // reloads on success
        catch (e) {
            setErr(e.message || "That import didn't work.");
            setBusy(false);
        }
    }
    return (React.createElement(Modal, { onClose: onClose, title: "Import account" },
        React.createElement("div", { style: { background: chipColors("#f59e0b").bg, border: "1px solid #f59e0b", borderRadius: 10, padding: "12px 14px", fontSize: 12, color: "#f59e0b", lineHeight: 1.6, marginBottom: 12 } },
            "Importing ",
            React.createElement("strong", null, "replaces everything on this device"),
            " with the imported account \u2014 the data here is wiped. Export your current account first if you might want it back."),
        React.createElement("textarea", { style: { ...S.input, height: 90, resize: "none", fontFamily: "monospace", fontSize: 11 }, placeholder: "Paste a backup here\u2026", value: text, onChange: e => setText(e.target.value) }),
        React.createElement("input", { type: "file", accept: ".json,application/json", onChange: onFile, style: { fontSize: 12, color: "var(--text-secondary)", marginBottom: 12, width: "100%" } }),
        err && React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 10 } }, err),
        !confirming ? (React.createElement("button", { style: { ...S.btn, background: text ? "#f59e0b" : "var(--surface-2)", color: text ? "var(--on-accent)" : "var(--text-heading)", width: "100%", ...(text ? {} : { opacity: 0.5 }) }, disabled: !text, onClick: () => setConfirming(true) }, "Continue\u2026")) : (React.createElement("div", { style: { display: "flex", gap: 8 } },
            React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setConfirming(false) }, "Cancel"),
            React.createElement("button", { style: { ...S.btn, background: "#dc2626", flex: 1 }, disabled: busy, onClick: doImport }, busy ? "Importing…" : "Wipe & import")))));
}
// ─── Data import (replaces what's logged, leaves the lock alone) ──────────────
// The counterpart to the Export sheet's Data file. Distinct from ImportBackupModal above in the
// one way that matters to anyone using it: this swaps the DATA and nothing else, so the device
// keeps its own passphrase, recovery code and Face ID. Importing an account instead replaces the
// whole encrypted vault, and you then unlock with that account's passphrase.
function ImportDataModal({ onImport, onClose }) {
    const [text, setText] = useState("");
    const [err, setErr] = useState("");
    const [confirming, setConfirming] = useState(false);
    function onFile(e) {
        const f = e.target.files && e.target.files[0];
        if (!f)
            return;
        f.text().then(t => { setText(t); setErr(""); setConfirming(false); }).catch(() => setErr("Couldn't read that file."));
    }
    // Parsed on every render so the preview and the error track what's in the box as it's pasted.
    let parsed = null;
    let parseErr = "";
    if (text.trim()) {
        try {
            parsed = parseDataExport(text);
        }
        catch (e) {
            parseErr = e.message;
        }
    }
    const info = parsed ? dataExportSummary(parsed.data) : null;
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    function doImport() {
        try {
            onImport(parsed.data);
        }
        catch (e) {
            setErr(e.message || "That import didn't work.");
        }
    }
    return (React.createElement(Modal, { onClose: onClose, title: "Import data" },
        React.createElement("div", { style: { background: chipColors("#f59e0b").bg, border: "1px solid #f59e0b", borderRadius: 10, padding: "12px 14px", fontSize: 12, color: "#f59e0b", lineHeight: 1.6, marginBottom: 12 } },
            "This ",
            React.createElement("strong", null, "replaces everything logged on this device"),
            " \u2014 spends, pinned costs, past periods, categories, cards and budget \u2014 with what's in the file. Export first if you might want any of it back."),
        React.createElement("div", { style: { fontSize: 12, color: "var(--text-tertiary)", lineHeight: 1.5, marginBottom: 10 } },
            "This takes the ",
            React.createElement("strong", null, "data file"),
            " from Summary \u2192 Export. Your passphrase, recovery code and Face ID on this device are untouched \u2014 you'll still unlock with the same ones. Saved bank statements stay as they are too."),
        React.createElement("textarea", { style: { ...S.input, height: 90, resize: "none", fontFamily: "monospace", fontSize: 11 }, placeholder: "Paste a data export here\u2026", value: text, onChange: e => { setText(e.target.value); setErr(""); setConfirming(false); } }),
        React.createElement("input", { type: "file", accept: ".json,application/json", onChange: onFile, style: { fontSize: 12, color: "var(--text-secondary)", marginBottom: 12, width: "100%" } }),
        parseErr && React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 10, lineHeight: 1.5 } }, parseErr),
        err && React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 10 } }, err),
        info && (React.createElement("div", { style: { background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: "10px 12px", fontSize: 12, color: "var(--text-body)", lineHeight: 1.7, marginBottom: 12 } },
            React.createElement("div", { style: { color: "var(--text-secondary)", fontSize: 11, textTransform: "uppercase", fontWeight: 600, marginBottom: 4 } }, "What's in this file"),
            plural(info.transactions, "transaction"),
            " \u00B7 ",
            plural(info.credits, "credit"),
            " \u00B7 ",
            plural(info.pins, "pinned cost"),
            React.createElement("br", null),
            plural(info.periods, "past period"),
            info.monthLabel ? ` · currently tracking ${info.monthLabel}` : "",
            React.createElement("br", null),
            info.monthlyBudget != null ? `Monthly budget ${fmt(info.monthlyBudget)}` : "No budget recorded",
            parsed.exportedAt ? React.createElement(React.Fragment, null,
                React.createElement("br", null),
                "Exported ",
                relativeTime(parsed.exportedAt)) : null)),
        !confirming ? (React.createElement("button", { style: { ...S.btn, background: info ? "#f59e0b" : "var(--surface-2)", color: info ? "var(--on-accent)" : "var(--text-heading)", width: "100%", ...(info ? {} : { opacity: 0.5 }) }, disabled: !info, onClick: () => setConfirming(true) }, "Continue\u2026")) : (React.createElement("div", { style: { display: "flex", gap: 8 } },
            React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setConfirming(false) }, "Cancel"),
            React.createElement("button", { style: { ...S.btn, background: "#dc2626", flex: 1 }, onClick: doImport }, "Replace & import")))));
}
// ─── Reconcile with a bank statement ──────────────────────────────────────────
// Three steps in one sheet: upload the CSV, confirm which column is which, then work through
// the discrepancies. Nothing is written until the footer's two-step confirm, and everything it
// does write goes out as a single RECONCILE_APPLY so the vault is re-encrypted once, not once
// per fix.
function ReconcileModal({ state, periods, openWith, onEditItem, onDeleteItem, onAddFromRow, onSaveStatement, onForgetStatement, onStampPosted, onClose }) {
    const [step, setStep] = useState("upload");
    const [text, setText] = useState("");
    const [fileName, setFileName] = useState("");
    const [rows, setRows] = useState([]);
    const [map, setMap] = useState(null);
    const [methodId, setMethodId] = useState(state.lastMethod || (state.methods[0] || {}).id);
    const [allCards, setAllCards] = useState(false);
    const [err, setErr] = useState("");
    const [result, setResult] = useState(null);
    const [dayIndex, setDayIndex] = useState(null);
    const [open, setOpen] = useState({ missing: true, mismatch: true, extra: true, matched: false, other: false });
    const [updating, setUpdating] = useState(false); // replacing a saved statement rather than adding one
    const [forget, setForget] = useState(false); // two-step guard on removing a saved statement
    const [page, setPage] = useState(0); // 0 = findings, 1 = week log
    const [display, setDisplay] = useState([]); // every logged item, per period, for the week log
    const [wkPeriod, setWkPeriod] = useState(null);
    const [wkWeek, setWkWeek] = useState(1);
    const pagerRef = useRef(null);
    const lib = REC();
    const methodName = (id) => METHOD_NAME[id] || id;
    const saved = state.statements || [];
    // The statement currently being reconciled, kept so the results can be recomputed against
    // changed data without re-parsing or re-reading the vault.
    const activeRef = useRef(null);
    // Launched from a saved statement's button: go straight to its results. Runs once, on mount.
    useEffect(() => {
        if (!openWith || !lib)
            return;
        const st = statementFor(state, openWith);
        if (st)
            runReconcile(lib.unpackStatement(st.rows), st.method);
    }, []);
    // Editing happens in the app's own spend sheet, over the top of this one — so when it writes,
    // these results are stale. Recompute them, and the row just fixed moves out of its category
    // instead of continuing to claim there's a problem.
    useEffect(() => {
        if (step !== "review" || !activeRef.current)
            return;
        computeResults(activeRef.current.statement, activeRef.current.card);
    }, [state.entries, state.credits, state.pins, state.monthHistory]);
    function onFile(e) {
        const f = e.target.files && e.target.files[0];
        if (!f)
            return;
        setFileName(f.name);
        f.text().then(t => { setText(t); setErr(""); }).catch(() => setErr("Couldn't read that file."));
    }
    function readStatement() {
        if (!lib) {
            setErr("The reconciliation module didn't load. Try reopening the app.");
            return;
        }
        const parsed = lib.parseCSV(text);
        if (!parsed.rows.length) {
            setErr("That file has no rows in it.");
            return;
        }
        const sniffed = lib.sniffColumns(parsed.rows);
        if (sniffed.dateCol == null || (sniffed.amountCol == null && sniffed.debitCol == null)) {
            setErr("We couldn't find a date and an amount in that file. Check it's the CSV your bank exports.");
            setRows(parsed.rows);
            setMap(sniffed);
            setStep("map");
            return;
        }
        setErr("");
        setRows(parsed.rows);
        setMap(sniffed);
        setStep("map");
    }
    // Cross-references `statement` against everything logged and installs the result. Split out from
    // runReconcile so it can be re-run cheaply after an edit without re-parsing or re-saving.
    function computeResults(statement, card) {
        const idx = lib.buildDayIndex(periods.map(p => ({ archiveIndex: p.archiveIndex, weeks: p.weekKeys })));
        // `card` null means every card — the "All cards" option. It is resolved once by the caller and
        // stored, so a re-run after an edit filters exactly as the first run did.
        const candidates = [];
        for (const p of periods)
            candidates.push(...reconcileCandidates(p, card));
        const res = lib.reconcile({ statement, candidates, dayIndex: idx });
        // Filtered to the card being reconciled, exactly as the matching is: a spend on another card
        // has no bearing on this statement, so listing it only pads the week out with rows carrying no
        // verdict. Credits are unfiltered — reconcileCandidates never filters those by card, and an
        // incoming refund is compared regardless of which card it landed on.
        setDisplay(periods.map(p => ({ archiveIndex: p.archiveIndex, label: p.label, weeks: p.weeks, items: reconcileCandidates(p, card) })));
        setDayIndex(idx);
        setResult(res);
        return { res, idx };
    }
    // `preset` is a saved statement's rows, already normalised — reopening one skips parsing and
    // the column step entirely, which is the whole point of saving it.
    function runReconcile(preset, presetMethod) {
        const statement = preset || lib.buildStatement(rows, map);
        if (!statement.length) {
            setErr("None of those rows read as transactions. Check the columns above.");
            return;
        }
        const card = presetMethod || methodId;
        if (presetMethod)
            setMethodId(presetMethod);
        if (!preset && onSaveStatement) {
            // Saved on cross-reference, not on apply: an upload is worth keeping even if you decide to
            // change nothing this time.
            onSaveStatement({ method: card, rows: lib.packStatement(statement), span: lib.statementSpan(statement) });
        }
        // Resolve the filter once. Storing the raw card while running with null would mean an edit
        // silently narrowed an "All cards" reconciliation to a single card on the next re-run.
        const compareCard = allCards && !presetMethod ? null : card;
        activeRef.current = { statement, card: compareCard };
        const { res, idx } = computeResults(statement, compareCard);
        // Record the posted date on everything the statement surely matched (see postedDateOps).
        const posted = postedDateOps(res.matched);
        if (posted.length && onStampPosted)
            onStampPosted(posted);
        // Open the week log where the statement ends, which is the part being reconciled.
        const landing = res.span ? lib.periodIndexFor(res.span.to, idx) : null;
        setWkPeriod(landing ? landing.archiveIndex : null);
        setWkWeek(landing ? landing.weekIndex : (periods[0] ? todayWeekIndex(periods[0].weeks) : 1));
        setPage(0);
        setErr("");
        setUpdating(false);
        setStep("review");
    }
    // Rows are grouped by day and rendered exactly as the week log renders them, newest first.
    // The whole point of this screen is that a discrepancy looks like the thing it refers to.
    const byDay = (list, dayOf) => {
        const out = [];
        const sorted = list.slice().sort((a, b) => {
            const A = dayOf(a) || "0", B = dayOf(b) || "0";
            return B < A ? -1 : B > A ? 1 : 0;
        });
        for (const it of sorted) {
            const k = dayOf(it) || "undated";
            if (!out.length || out[out.length - 1].key !== k)
                out.push({ key: k, items: [] });
            out[out.length - 1].items.push(it);
        }
        return out;
    };
    const DayHead = ({ k }) => (React.createElement("div", { style: S.dayHead },
        React.createElement("span", { style: S.dayHeadLabel }, k === "undated" ? "Undated" : dayKeyLabel(k))));
    const rowNote = { fontSize: 11, lineHeight: 1.5, padding: "0 0 8px 22px", marginTop: -4 };
    // One logged item, in the app's own row language — the same components the week log uses, so
    // tapping it opens the same editor and it reads identically in both places.
    const LoggedRow = ({ c, note, noteColour, hideDelete }) => {
        const ref = c.ref;
        // A pinned occurrence isn't a row in `entries` — it's generated from the pin. Tapping opens the
        // pin editor and deleting skips just this month's charge, which is exactly what the week log
        // offers. A pin inside a finished period is a snapshot, so it stays read-only there.
        const pinLocked = c.kind === "pin" && ref.archiveIndex != null;
        const handlers = {
            onEdit: !pinLocked && onEditItem ? () => onEditItem(c) : undefined,
            onDel: !pinLocked && onDeleteItem ? () => onDeleteItem(c) : undefined,
            hideDelete: hideDelete || pinLocked,
        };
        return (React.createElement("div", null,
            c.kind === "split"
                ? React.createElement(SplitLine, { group: [ref.your, ref.their].filter(Boolean), ...handlers })
                : c.kind === "credit"
                    ? React.createElement(CreditLine, { credit: ref.credit, ...handlers })
                    : React.createElement(EntryLine, { entry: ref.entry, ...handlers }),
            note && React.createElement("div", { style: { ...rowNote, color: noteColour || "var(--text-secondary)" } }, note),
            pinLocked && React.createElement("div", { style: { ...rowNote, color: "var(--text-secondary)" } }, "A fixed cost in a finished period \u2014 read-only.")));
    };
    // A statement transaction with nothing logged against it, drawn the way it would look once
    // logged. Tapping opens the normal spend sheet filled in from the statement — you review and
    // save it yourself; nothing is written until you do.
    const StatementRow = ({ row, onOpen }) => (row.direction === "credit"
        ? React.createElement(CreditLine, { credit: { label: row.description || "Money in", amount: row.amount }, onEdit: onOpen, hideDelete: true })
        : React.createElement(EntryLine, { entry: { amount: row.amount, label: row.description, method: methodId, type: "personal" }, onEdit: onOpen, hideDelete: true }));
    const Section = ({ id, title, colour, count, hint, children }) => count === 0 ? null : (React.createElement("div", { style: { border: "1px solid var(--border)", borderRadius: 10, marginBottom: 10, overflow: "hidden" } },
        React.createElement("button", { onClick: () => setOpen(o => ({ ...o, [id]: !o[id] })), style: { width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8,
                background: "var(--surface)", border: "none", padding: "10px 12px", cursor: "pointer", textAlign: "left" } },
            React.createElement("span", { style: { fontSize: 13, fontWeight: 600, color: colour ? (colour.charAt(0) === "#" ? acc(colour) : colour) : "var(--text-heading)" } }, title),
            React.createElement("span", { style: { fontSize: 12, color: "var(--text-secondary)" } },
                count,
                " ",
                open[id] ? "▾" : "▸")),
        open[id] && (React.createElement("div", { style: { padding: "0 12px 10px" } },
            hint && React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, margin: "2px 0 8px" } }, hint),
            children))));
    const rowBox = { display: "flex", alignItems: "center", gap: 10, padding: "8px 0", borderTop: "1px solid var(--border)" };
    const periodTag = (archiveIndex) => {
        const p = periods.find(x => x.archiveIndex === archiveIndex);
        return p && p.archiveIndex != null ? p.label : null;
    };
    // ── Step 1: upload ──────────────────────────────────────────────────────────
    if (step === "upload") {
        return (React.createElement(Modal, { onClose: onClose, title: updating ? "Update statement" : "Reconcile a statement" },
            saved.length > 0 && !updating && (React.createElement("div", { style: { marginBottom: 14 } },
                React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", marginBottom: 6 } }, "Saved statements"),
                React.createElement("div", { style: { display: "flex", flexDirection: "column", gap: 6 } }, saved.map(st => (React.createElement("button", { key: st.method, onClick: () => runReconcile(lib.unpackStatement(st.rows), st.method), style: { display: "flex", alignItems: "center", gap: 10, width: "100%", textAlign: "left", cursor: "pointer",
                        background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 10, padding: "10px 12px" } },
                    React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[st.method] || "var(--text-muted)" } }),
                    React.createElement("span", { style: { flex: 1, minWidth: 0 } },
                        React.createElement("span", { style: { display: "block", fontSize: 13, fontWeight: 600, color: "var(--text-heading)" } }, methodName(st.method)),
                        React.createElement("span", { style: { display: "block", fontSize: 11, color: "var(--text-secondary)" } },
                            statementLabel(st),
                            " \u00B7 ",
                            (st.rows || []).length,
                            " transaction",
                            (st.rows || []).length === 1 ? "" : "s")),
                    React.createElement("span", { style: { fontSize: 13, color: "var(--text-tertiary)", flexShrink: 0 } }, "\u203A"))))),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginTop: 8 } }, "Tap one to cross-reference it again \u2014 no need to upload it a second time. Upload below to replace whichever card's statement you choose."))),
            React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", lineHeight: 1.5, marginBottom: 12 } }, updating
                ? `Upload the latest CSV for ${methodName(methodId)}. It replaces the statement saved for this card — your logged spending isn't touched.`
                : "Upload the CSV your bank or card provider exports. SpendTracker reads it, cross-references it with what you've logged, and shows you anything that doesn't line up. Nothing is changed until you say so, and the file never leaves your phone."),
            !updating && React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)", marginBottom: 6 } }, "Which card is this statement for?"),
            React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 6, ...(updating ? { display: "none" } : {}) } },
                (state.methods || []).map(m => (React.createElement("button", { key: m.id, onClick: () => { setMethodId(m.id); setAllCards(false); }, style: { background: (!allCards && methodId === m.id) ? m.color : "var(--surface)",
                        border: `1px solid ${(!allCards && methodId === m.id) ? m.color : "var(--border-strong)"}`,
                        color: (!allCards && methodId === m.id) ? readableIconColor(m.color) : "var(--text-tertiary)",
                        borderRadius: 8, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" } }, m.name))),
                React.createElement("button", { onClick: () => setAllCards(true), style: { background: allCards ? "var(--surface-2)" : "var(--surface)",
                        border: `1px solid ${allCards ? "var(--border-strong)" : "var(--border)"}`,
                        color: allCards ? "var(--text-heading)" : "var(--text-muted)",
                        borderRadius: 8, padding: "6px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" } }, "All cards")),
            !updating && (React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.5, marginBottom: 12 } }, allCards
                ? "Every spend you've logged will be compared against this statement — useful for a single-account check, but spends on your other cards will look missing."
                : `Only spends logged to ${methodName(methodId)} will be compared, so your other cards aren't wrongly flagged.`)),
            React.createElement("input", { type: "file", accept: ".csv,.txt,.tsv,text/csv,text/plain", onChange: onFile, style: { fontSize: 12, color: "var(--text-secondary)", marginBottom: 10, width: "100%" } }),
            fileName && React.createElement("div", { style: { fontSize: 11, color: "var(--text-tertiary)", marginBottom: 8 } },
                "Loaded ",
                fileName),
            React.createElement("textarea", { style: { ...S.input, height: 80, resize: "none", fontFamily: "monospace", fontSize: 11 }, placeholder: "\u2026or paste the statement here", value: text, onChange: e => setText(e.target.value) }),
            err && React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 10 } }, err),
            React.createElement("button", { style: { ...S.btn, background: text.trim() ? "#0369a1" : "var(--surface-2)",
                    color: text.trim() ? "var(--on-accent)" : "var(--text-heading)",
                    width: "100%", ...(text.trim() ? {} : { opacity: 0.5 }) }, disabled: !text.trim(), onClick: readStatement }, "Read statement"),
            updating && statementFor(state, methodId) && (React.createElement("div", { style: { marginTop: 10 } },
                !forget ? (React.createElement("button", { style: { ...S.btn, width: "100%", background: "var(--danger-soft-bg)", border: "1px solid var(--danger-soft-border)", color: "var(--danger-soft-text)" }, onClick: () => setForget(true) }, "Forget this saved statement")) : (React.createElement("div", { style: { display: "flex", gap: 8 } },
                    React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setForget(false) }, "Cancel"),
                    React.createElement("button", { style: { ...S.btn, background: "#dc2626", flex: 1 }, onClick: () => { if (onForgetStatement)
                            onForgetStatement(methodId); onClose(); } }, "Forget it"))),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", marginTop: 6, lineHeight: 1.5 } }, "This removes only the copy of the statement held here. Nothing you have logged changes.")))));
    }
    // ── Step 2: confirm the columns ─────────────────────────────────────────────
    if (step === "map") {
        const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
        const head = map.hasHeader ? rows[0] : null;
        const colLabel = (i) => (head && String(head[i] || "").trim()) ? String(head[i]).trim() : "Column " + (i + 1);
        const preview = (map.hasHeader ? rows.slice(1) : rows).slice(0, 3);
        const set = (patch) => setMap(m => ({ ...m, ...patch }));
        const pick = (label, value, onPick, allowNone) => (React.createElement("div", { style: { marginBottom: 10 } },
            React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 4 } }, label),
            React.createElement("select", { value: value == null ? "" : value, onChange: e => onPick(e.target.value === "" ? null : Number(e.target.value)), style: { ...S.input, marginBottom: 0 } },
                allowNone && React.createElement("option", { value: "" }, "\u2014 none \u2014"),
                Array.from({ length: width }, (_, i) => React.createElement("option", { key: i, value: i }, colLabel(i))))));
        const seg = (on) => ({ flex: 1, background: on ? "var(--surface-2)" : "var(--surface)",
            border: `1px solid ${on ? "var(--border-strong)" : "var(--border)"}`, borderRadius: 8,
            color: on ? "var(--text-heading)" : "var(--text-muted)", padding: "8px 4px", fontSize: 12, fontWeight: 600, cursor: "pointer" });
        return (React.createElement(Modal, { onClose: onClose, title: "Check the columns" },
            React.createElement("div", { style: { fontSize: 13, color: "var(--text-body)", lineHeight: 1.5, marginBottom: 12 } }, map.confidence === "high"
                ? "We recognised this statement's layout. Have a quick look, then carry on."
                : "We've had a guess at this layout — banks all export differently. Correct anything that's wrong before carrying on."),
            pick("Date", map.dateCol, v => set({ dateCol: v })),
            pick("Description", map.descCol, v => set({ descCol: v })),
            map.debitCol != null || map.creditCol != null ? (React.createElement(React.Fragment, null,
                pick("Money out", map.debitCol, v => set({ debitCol: v }), true),
                pick("Money in", map.creditCol, v => set({ creditCol: v }), true))) : pick("Amount", map.amountCol, v => set({ amountCol: v })),
            map.dateAmbiguous && (React.createElement("div", { style: { marginBottom: 10 } },
                React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 4 } }, "Date order"),
                React.createElement("div", { style: { display: "flex", gap: 6 } },
                    React.createElement("button", { style: seg(map.dateFormat === "DMY"), onClick: () => set({ dateFormat: "DMY" }) }, "Day / month"),
                    React.createElement("button", { style: seg(map.dateFormat === "MDY"), onClick: () => set({ dateFormat: "MDY" }) }, "Month / day")),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-muted)", marginTop: 6, lineHeight: 1.5 } }, "Every date in this file could be read either way, so we've assumed day first. Check one against your statement."))),
            map.debitCol == null && map.creditCol == null && (React.createElement("div", { style: { marginBottom: 10 } },
                React.createElement("label", { style: { fontSize: 12, color: "var(--text-secondary)", display: "block", marginBottom: 4 } }, "A spend shows as"),
                React.createElement("div", { style: { display: "flex", gap: 6 } },
                    React.createElement("button", { style: seg(map.spendIsPositive), onClick: () => set({ spendIsPositive: true }) }, "A positive number"),
                    React.createElement("button", { style: seg(!map.spendIsPositive), onClick: () => set({ spendIsPositive: false }) }, "A negative number")))),
            React.createElement("div", { style: { fontSize: 11, fontWeight: 600, color: "var(--text-secondary)", textTransform: "uppercase", margin: "14px 0 6px" } }, "How we read the first few rows"),
            React.createElement("div", { style: { background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px", marginBottom: 12 } }, preview.map((r, i) => {
                const d = map.dateCol == null ? null : lib.parseDate(r[map.dateCol], map.dateFormat);
                const amt = map.debitCol != null || map.creditCol != null
                    ? (lib.parseAmount(r[map.debitCol]).ok && Math.abs(lib.parseAmount(r[map.debitCol]).value) > 0
                        ? lib.parseAmount(r[map.debitCol]).value : -Math.abs(lib.parseAmount(r[map.creditCol]).value))
                    : (map.spendIsPositive === false ? -lib.parseAmount(r[map.amountCol]).value : lib.parseAmount(r[map.amountCol]).value);
                return (React.createElement("div", { key: i, style: { display: "flex", justifyContent: "space-between", gap: 8, fontSize: 12, padding: "4px 0",
                        borderTop: i ? "1px solid var(--border)" : "none" } },
                    React.createElement("span", { style: { color: d ? "var(--text-tertiary)" : "#f87171", flexShrink: 0 } }, d ? dayKeyLabel(d) : "unreadable"),
                    React.createElement("span", { style: { color: "var(--text-body)", flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, map.descCol == null ? "—" : String(r[map.descCol] || "").trim()),
                    React.createElement("span", { style: { color: amt > 0 ? "var(--text-heading)" : "#22c55e", fontWeight: 600, flexShrink: 0 } },
                        amt > 0 ? "−" : "+",
                        fmtAbs(amt))));
            })),
            err && React.createElement("div", { style: { color: "#f87171", fontSize: 13, marginBottom: 10 } }, err),
            React.createElement("div", { style: { display: "flex", gap: 8 } },
                React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", flex: 1 }, onClick: () => setStep("upload") }, "Back"),
                React.createElement("button", { style: { ...S.btn, background: "#0369a1", flex: 2 }, onClick: () => runReconcile() }, "Cross-reference"))));
    }
    // ── Step 3: the discrepancies ───────────────────────────────────────────────
    const r = result;
    const clean = !r.missingFromApp.length && !r.amountMismatch.length && !r.notOnStatement.length;
    const status = lib.statusIndex(r);
    // Accent colours are fixed across themes by design, but at full strength several of them are
    // near-illegible as TEXT on the light theme's cream surface (amber managed 2.1:1). Every accent
    // used as text in this sheet goes through here; fills and tints keep the raw colour.
    const acc = readableAccentText;
    const goPage = (i) => {
        setPage(i);
        const el = pagerRef.current;
        if (el)
            el.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
    };
    // Keep the tabs honest when the page is changed by swiping rather than tapping.
    const onPagerScroll = (e) => {
        const el = e.currentTarget;
        if (!el.clientWidth)
            return;
        const i = Math.round(el.scrollLeft / el.clientWidth);
        if (i !== page)
            setPage(i);
    };
    const findings = (React.createElement(React.Fragment, null,
        React.createElement("div", { style: { display: "flex", gap: 6, marginBottom: 12 } }, [["Matched", r.matched.length, "#22c55e"], ["Don't match", r.amountMismatch.length, "#f59e0b"],
            ["Missing", r.missingFromApp.length, "#ef4444"], ["Extra", r.notOnStatement.length, "#a855f7"]].map(([l, n, c]) => (React.createElement("div", { key: l, style: { flex: 1, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: "8px 6px", textAlign: "center" } },
            React.createElement("div", { style: { fontSize: 18, fontWeight: 800, color: n ? acc(c) : "var(--text-muted)" } }, n),
            React.createElement("div", { style: { fontSize: 10, color: "var(--text-secondary)" } }, l))))),
        clean && (React.createElement("div", { style: { background: chipColors("#22c55e").bg, border: `1px solid ${acc("#22c55e")}`, borderRadius: 10, padding: "12px 14px",
                fontSize: 13, color: acc("#22c55e"), lineHeight: 1.6, marginBottom: 12 } }, "Everything on this statement lines up with what you have logged. Nothing to fix.")),
        React.createElement(Section, { id: "missing", colour: "#ef4444", title: "On your statement, not logged", count: r.missingFromApp.length, hint: `Charged${allCards ? "" : ` to ${methodName(methodId)}`}, but nothing logged against it. Tap one to open it in the usual spend sheet, filled in from the statement — check it and save, or leave it alone.` }, byDay(r.missingFromApp, (row) => row.date).map(day => (React.createElement("div", { key: day.key },
            React.createElement(DayHead, { k: day.key }),
            day.items.map(row => {
                const at = lib.periodIndexFor(row.date, dayIndex);
                const tag = at ? periodTag(at.archiveIndex) : null;
                return (React.createElement("div", { key: row.id },
                    React.createElement(StatementRow, { row: row, onOpen: () => at && onAddFromRow && onAddFromRow(row, at, methodId) }),
                    tag && React.createElement("div", { style: { ...rowNote, color: "var(--text-secondary)" } }, tag)));
            }))))),
        React.createElement(Section, { id: "mismatch", colour: "#f59e0b", title: "Amounts don't match", count: r.amountMismatch.length, hint: "Same date, same transaction as far as we can tell, but a different amount. Matching goes on the date and the amount, not the name \u2014 what you type is a note to yourself, while your bank writes something else \u2014 so check the pairing before changing anything." }, byDay(r.amountMismatch, (m) => m.candidate.day || m.row.date).map(day => (React.createElement("div", { key: day.key },
            React.createElement(DayHead, { k: day.key }),
            day.items.map(m => (React.createElement(LoggedRow, { key: m.row.id, c: m.candidate, noteColour: acc("#f59e0b"), note: `Statement says ${fmt(m.row.amount)}${m.row.description ? ` · ${m.row.description}` : ""}` }))))))),
        React.createElement(Section, { id: "extra", colour: "#a855f7", title: "Logged, but not on your statement", count: r.notOnStatement.length, hint: "Nothing on the statement accounts for these. A cash spend, a transaction still pending, or something logged to the wrong card would all land here \u2014 so they are not necessarily wrong." }, byDay(r.notOnStatement, (c) => c.day).map(day => (React.createElement("div", { key: day.key },
            React.createElement(DayHead, { k: day.key }),
            day.items.map(c => {
                const tag = periodTag(c.ref.archiveIndex);
                return React.createElement(LoggedRow, { key: c.key, c: c, note: tag });
            }))))),
        React.createElement(Section, { id: "other", colour: "var(--text-tertiary)", title: "Skipped", count: r.skipped.length + r.outOfRange.length, hint: "Left alone. Card payments and transfers aren't spending, and dates outside every period you have tracked have nowhere to go." }, [...r.skipped, ...r.outOfRange].map(row => (React.createElement("div", { key: row.id, style: { ...rowBox, opacity: 0.75 } },
            React.createElement("div", { style: { flex: 1, minWidth: 0 } },
                React.createElement("div", { style: { fontSize: 13, color: "var(--text-tertiary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, row.description),
                React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)" } },
                    dayKeyLabel(row.date),
                    " \u00B7 ",
                    row.ignoreReason || "outside your tracked periods")),
            React.createElement("div", { style: { fontSize: 13, color: "var(--text-tertiary)" } }, fmt(row.amount)))))),
        React.createElement(Section, { id: "matched", colour: "#22c55e", title: "Matched", count: r.matched.length, hint: "These line up with the statement." }, byDay(r.matched, (m) => m.candidate.day || m.row.date).map(day => (React.createElement("div", { key: day.key },
            React.createElement(DayHead, { k: day.key }),
            day.items.map(m => (React.createElement(LoggedRow, { key: m.row.id, c: m.candidate, hideDelete: true, note: m.how === "date-drift" ? "Posted a few days later" : m.how === "remembered" ? "Reconciled before" : null })))))))));
    const wkP = display.find(d => d.archiveIndex === wkPeriod) || display[0];
    const weekLog = !wkP ? null : (() => {
        const rows = wkP.items.filter(c => c.weekIndex === wkWeek);
        // Everything listed below, added up — including work spends and the not-yours half of a
        // split, because all of it hit the card. Deliberately NOT the Week tab's figure, which is
        // personal spend against budget across every card; hence the label, so two different numbers
        // for one week can't be mistaken for each other.
        const total = rows.filter(c => c.direction !== "credit").reduce((t, c) => t + c.amount, 0);
        // A flat list, newest first, with each row carrying its own date. Day headings work on the
        // Week tab because a week there is a dozen rows of one card's worth of life; here the list is
        // already filtered to one card and is mostly read by scanning dates against a statement, which
        // is easier when every row states its own.
        const ordered = rows.slice().sort((a, b) => (b.day || "0") < (a.day || "0") ? -1 : (b.day || "0") > (a.day || "0") ? 1 : 0);
        // Only the live period has a "this week"; an archived one is entirely in the past.
        const currentWeek = wkP.archiveIndex == null ? weekIndexForDay(wkP.weeks, dayKey(londonNow())) : null;
        const wIdx = wkP.weeks.findIndex(w => w.index === wkWeek);
        const week = wkP.weeks[wIdx];
        const pIdx = display.findIndex(d => d.archiveIndex === wkP.archiveIndex);
        const jumpPeriod = (delta) => {
            const next = display[pIdx + delta];
            if (!next)
                return;
            setWkPeriod(next.archiveIndex);
            setWkWeek(next.weeks.length ? next.weeks[next.weeks.length - 1].index : 1);
        };
        return (React.createElement("div", null,
            display.length > 1 && (React.createElement("div", { style: { ...S.periodNav, marginBottom: 8 } },
                React.createElement("button", { style: { ...S.periodNavBtn, ...(display[pIdx + 1] ? {} : S.periodNavBtnOff) }, disabled: !display[pIdx + 1], "aria-label": "Earlier period in log", onClick: () => jumpPeriod(1) }, "\u25C0"),
                React.createElement("div", { style: { textAlign: "center", lineHeight: 1.2 } },
                    React.createElement("div", { style: { fontSize: 13, fontWeight: 700, color: "var(--text-heading)" } }, wkP.label),
                    React.createElement("div", { style: { fontSize: 10, color: "var(--text-muted)" } }, wkP.archiveIndex == null ? "current period" : "finished period")),
                React.createElement("button", { style: { ...S.periodNavBtn, ...(display[pIdx - 1] ? {} : S.periodNavBtnOff) }, disabled: !display[pIdx - 1], "aria-label": "Later period in log", onClick: () => jumpPeriod(-1) }, "\u25B6"))),
            React.createElement("div", { style: { display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 } }, wkP.weeks.map(w => (React.createElement("button", { key: w.index, onClick: () => setWkWeek(w.index), style: { ...S.weekPill, ...(w.index === currentWeek ? S.weekPillCurrent : {}), ...(wkWeek === w.index ? S.weekPillActive : {}) } },
                "W",
                w.index)))),
            React.createElement("div", { style: { display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 8, marginBottom: 4 } },
                React.createElement("div", { style: { fontSize: 12, color: "var(--text-secondary)" } }, week ? `${dateStr(week.start)} — ${dateStr(week.end)}` : `Week ${wkWeek}`),
                React.createElement("div", { style: { textAlign: "right", flexShrink: 0 } },
                    React.createElement("div", { style: { fontSize: 13, fontWeight: 700, color: "var(--text-heading)" } }, fmt(total)),
                    React.createElement("div", { style: { fontSize: 10, color: "var(--text-secondary)" } }, allCards ? "logged this week" : `logged to ${methodName(methodId)}`))),
            rows.length === 0 ? (React.createElement("div", { style: { ...S.empty, marginTop: 4, textAlign: "center" } }, allCards ? "Nothing logged this week" : `Nothing logged to ${methodName(methodId)} this week`)) : (React.createElement("div", null, ordered.map(c => {
                const v = status[c.key];
                // A glyph, not a filled dot: the Week tab already uses a coloured dot in this exact
                // position to mean "which card", and the two palettes overlap almost exactly.
                // Shape carries the verdict, colour only reinforces it.
                const mark = !v ? { g: "·", c: "var(--text-muted)", text: "" }
                    : v.status === "matched" ? { g: "✓", c: acc("#22c55e"), text: "on the statement" }
                        : v.status === "mismatch" ? { g: "≠", c: acc("#f59e0b"), text: `statement says ${fmt(v.row.amount)}` }
                            : v.status === "extra" ? { g: "!", c: acc("#a855f7"), text: "not on the statement" }
                                : v.status === "undated" ? { g: "·", c: "var(--text-muted)", text: "undated, so not compared" }
                                    : { g: "·", c: "var(--text-muted)", text: "outside the statement's dates" };
                // Built as a list so the separator can't be decided from the wrong subset — a credit
                // with no card and no share once rendered as "money inon the statement".
                const meta = [
                    // Only worth naming the card when several are in play — otherwise the header
                    // already says which card this is, and repeating it on every row is what pushes
                    // the line onto a second row.
                    allCards && c.method ? METHOD_NAME[c.method] || c.method : null,
                    c.kind === "pin" ? "pinned" : c.type === "split" ? "split" : c.type === "business" ? "work"
                        : c.type === "excluded" ? "not yours" : c.direction === "credit" ? "money in" : null,
                    c.kind === "split" && c.ref.your ? `your share ${fmt(c.ref.your.amount)}` : null,
                ].filter(Boolean);
                return (React.createElement("div", { key: c.key, style: { display: "flex", alignItems: "flex-start", gap: 9, padding: "7px 0", borderTop: "1px solid var(--border)" } },
                    React.createElement("span", { role: "img", "aria-label": mark.text || "no verdict", style: { width: 14, flexShrink: 0, textAlign: "center", fontSize: 12, fontWeight: 700, lineHeight: "18px", color: mark.c } }, mark.g),
                    React.createElement("div", { style: { flex: 1, minWidth: 0 } },
                        React.createElement("div", { style: { fontSize: 13, color: "var(--text-primary)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, c.label || "(no description)"),
                        React.createElement("div", { style: { fontSize: 11, color: "var(--text-secondary)", lineHeight: 1.45 } },
                            React.createElement("span", { style: { color: "var(--text-tertiary)", fontWeight: 600 } }, c.day ? dayKeyLabel(c.day) : "Undated"),
                            meta.length > 0 && ` · ${meta.join(" · ")}`,
                            mark.text && React.createElement("span", { style: { color: mark.c } },
                                " \u00B7 ",
                                mark.text))),
                    React.createElement("div", { style: { fontSize: 14, fontWeight: 700, flexShrink: 0, color: c.direction === "credit" ? acc("#22c55e") : "var(--text-heading)" } },
                        c.direction === "credit" ? "+" : "",
                        fmtAbs(c.amount))));
            })))));
    })();
    return (React.createElement(Modal, { onClose: onClose, title: "Reconciliation" },
        React.createElement("div", { role: "tablist", "aria-label": "Reconciliation pages", style: { display: "flex", gap: 4, marginBottom: 10, background: "var(--bg)", border: "1px solid var(--border)", borderRadius: 8, padding: 3,
                position: "sticky", top: 0, zIndex: 2 } }, ["Findings", "Your week log"].map((l, i) => (React.createElement("button", { key: l, role: "tab", "aria-selected": page === i, id: `recon-tab-${i}`, "aria-controls": `recon-page-${i}`, onClick: () => goPage(i), style: reconTabBtn(page === i) }, l)))),
        (() => {
            const st = statementFor(state, methodId);
            if (!st)
                return null;
            return (React.createElement("div", { style: { display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontSize: 11, color: "var(--text-secondary)" } },
                React.createElement("span", { style: { ...S.dot, background: METHOD_COLOR[st.method] || "var(--text-muted)" } }),
                React.createElement("span", { style: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                    methodName(st.method),
                    " \u00B7 ",
                    statementLabel(st)),
                React.createElement("button", { onClick: () => { setUpdating(true); setForget(false); setText(""); setFileName(""); setErr(""); setStep("upload"); }, style: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 6, color: "var(--text-tertiary)",
                        padding: "4px 9px", fontSize: 11, fontWeight: 600, cursor: "pointer", flexShrink: 0, whiteSpace: "nowrap" } }, "Update statement")));
        })(),
        React.createElement("div", { ref: pagerRef, onScroll: onPagerScroll, style: S.reconPager },
            React.createElement("div", { role: "tabpanel", id: "recon-page-0", "aria-labelledby": "recon-tab-0", style: S.reconPage }, findings),
            React.createElement("div", { role: "tabpanel", id: "recon-page-1", "aria-labelledby": "recon-tab-1", style: S.reconPage }, weekLog)),
        React.createElement("div", { style: { borderTop: "1px solid var(--border)", paddingTop: 12, marginTop: 4,
                position: "sticky", bottom: 0, background: "var(--surface)", zIndex: 2 } },
            React.createElement("button", { style: { ...S.btn, background: "var(--surface-2)", border: "1px solid var(--border-strong)", color: "var(--text-heading)", width: "100%" }, onClick: onClose }, "Done"))));
}
// ─── Modal ────────────────────────────────────────────────────────────────────
function Modal({ children, onClose, title }) {
    // The sheet is a column: a header that stays put and a body that scrolls. Without this the
    // sheet simply grew past the bottom of the screen with no way to reach the rest of it — which
    // only showed up once a modal (reconciliation) had more content than a phone screen.
    return React.createElement("div", { style: S.modalOverlay, onClick: onClose },
        React.createElement("div", { style: S.modalSheet, onClick: e => e.stopPropagation() },
            React.createElement("div", { style: S.modalHeader },
                React.createElement("span", { style: S.modalTitle }, title),
                React.createElement("button", { style: S.delBtn, onClick: onClose }, "\u2715")),
            React.createElement("div", { style: S.modalBody }, children)));
}
// ─── Styles ───────────────────────────────────────────────────────────────────
const S = {
    root: { fontFamily: "'Inter', system-ui, sans-serif", background: "var(--bg)", minHeight: "100vh", color: "var(--text-primary)", maxWidth: 480, margin: "0 auto", paddingBottom: 40 },
    // gap is what guarantees the title and the money figure can never sit flush against each other.
    // justifyContent alone only spreads SURPLUS space, so as soon as the two sides filled the row
    // they rendered touching — reading as one word, "SpendTracker£1,174.50".
    header: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, padding: "20px 16px 12px", borderBottom: "1px solid var(--border)" },
    headerLeft: { minWidth: 0 },
    // The title and month both ellipsis rather than wrap: a second line here would push the tabs
    // down and reflow the whole page on a long month label.
    // 22 rather than 24: at 24 the wordmark needs 172px and a 390-wide phone showing a four-figure
    // amount only has 157 to give it, so the everyday header sat permanently ellipsised. Two points
    // smaller is imperceptible next to the figure and buys back the whole common case; genuinely
    // tight combinations (a narrow phone AND a five-figure amount) still truncate, by design.
    appTitle: { fontSize: 22, fontWeight: 800, letterSpacing: "-1px", color: "var(--text-heading)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    appSub: { fontSize: 12, color: "var(--text-secondary)", marginTop: 2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    headerRightGroup: { display: "flex", alignItems: "flex-start", gap: 8, flexShrink: 0 },
    headerRight: { textAlign: "right" },
    headerGearBtn: { background: "var(--surface)", border: "1px solid var(--border-strong)", color: "var(--text-secondary)", borderRadius: 8, width: 32, height: 32, fontSize: 16, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, padding: 0 },
    remaining: { fontSize: 28, fontWeight: 800, letterSpacing: "-1px", lineHeight: 1, whiteSpace: "nowrap" },
    remainLabel: { fontSize: 10, color: "var(--text-secondary)", textTransform: "uppercase" },
    pastBanner: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: "var(--surface-2)", borderBottom: "1px solid #f59e0b", padding: "8px 16px", fontSize: 11, color: "var(--text-body)" },
    pastBannerBtn: { background: "#f59e0b", border: "none", borderRadius: 6, color: "var(--on-accent)", padding: "4px 10px", fontSize: 11, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" },
    tabs: { display: "flex", borderBottom: "1px solid var(--border)", padding: "0 16px" },
    tab: { flex: 1, background: "none", border: "none", borderBottom: "2px solid transparent", color: "var(--text-secondary)", padding: "10px 4px", fontSize: 13, fontWeight: 500, cursor: "pointer" },
    tabActive: { color: "var(--text-heading)", borderBottom: "2px solid #0369a1" },
    tabCount: { marginLeft: 4, fontSize: 10, fontWeight: 700, background: "var(--surface-2)", color: "var(--text-tertiary)", borderRadius: 8, padding: "1px 5px", verticalAlign: "1px" },
    weekNav: { display: "flex", gap: 6, marginBottom: 12, overflowX: "auto" },
    // The swipeable pair of pages inside the reconciliation sheet. A fixed height (rather than
    // letting the row grow to its tallest page) keeps the tabs and the apply bar in place, and
    // stops the short page dragging a screenful of blank space along behind it.
    // maxHeight, deliberately NOT height: a fixed height left a clean reconciliation showing half a
    // screen of blank surface, and on a short viewport (landscape) it pushed the apply bar off the
    // bottom. Capped instead, the pager is as tall as its content needs up to the cap.
    reconPager: { display: "flex", overflowX: "auto", overflowY: "hidden", scrollSnapType: "x mandatory", overscrollBehaviorX: "contain", WebkitOverflowScrolling: "touch", scrollbarWidth: "none", maxHeight: "56vh" },
    // No overscroll containment on the Y axis: with it, a flick inside a page refused to chain to
    // the sheet, so on a short viewport there was no way to scroll down to the apply bar at all.
    // The sheet body keeps its own containment, which is what stops the page behind scrolling.
    reconPage: { flex: "0 0 100%", width: "100%", minWidth: 0, scrollSnapAlign: "start", overflowY: "auto", WebkitOverflowScrolling: "touch", paddingRight: 2 },
    periodNav: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: "6px 8px", marginBottom: 10 },
    periodNavBtn: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 8, color: "var(--text-tertiary)", width: 32, height: 32, fontSize: 13, cursor: "pointer", flexShrink: 0, padding: 0 },
    periodNavBtnOff: { opacity: 0.3, cursor: "default" },
    weekPill: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 20, color: "var(--text-secondary)", padding: "6px 12px", fontSize: 13, fontWeight: 500, cursor: "pointer", flexShrink: 0 },
    // Both variants set the full `border` shorthand: mixing shorthand + borderColor longhand
    // makes React clear the colour to currentColor when a pill deactivates (white rings).
    weekPillActive: { background: "#0369a1", border: "1px solid #0369a1", color: "var(--on-accent)" },
    weekPillCurrent: { border: "1px solid var(--text-heading)" },
    dailyCard: { flex: 1, background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 12px" },
    dailyLabel: { fontSize: 10, color: "var(--text-secondary)", textTransform: "uppercase", marginBottom: 3 },
    dailySub: { fontSize: 10, color: "var(--text-secondary)", marginTop: 2 },
    weekHeader: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "10px 0 8px", borderBottom: "1px solid var(--border)", marginBottom: 10 },
    budgetCard: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: "12px" },
    bar: { height: 6, background: "var(--surface-2)", borderRadius: 3, overflow: "hidden" },
    barFill: { height: "100%", borderRadius: 3 },
    entryRow: { display: "flex", alignItems: "center", gap: 8, padding: "8px 0", borderBottom: "1px solid var(--surface)" },
    splitGroup: { background: "#a855f714", border: "1px solid #a855f733", borderRadius: 8, padding: "2px 10px", marginBottom: 8 },
    entryRowGrouped: { borderBottom: "1px solid #a855f722" },
    dot: { width: 7, height: 7, borderRadius: "50%", flexShrink: 0 },
    // Layout only — colour is applied inline at each usage site (via chipColors, called live at
    // render time), never baked in here: S is a plain object evaluated once at script load, so a
    // chipColors() call placed directly in this literal would freeze at whatever theme was active
    // then and never update on a later in-app theme toggle.
    badge: { fontSize: 10, borderRadius: 3, padding: "1px 4px", marginLeft: 4 },
    delBtn: { background: "none", border: "none", color: "var(--text-secondary)", cursor: "pointer", fontSize: 16, padding: "0 2px" },
    actionBtn: { background: "var(--surface)", border: "1px dashed var(--border-strong)", borderRadius: 8, color: "var(--text-tertiary)", padding: "10px", fontSize: 13, fontWeight: 500, cursor: "pointer" },
    editToggle: { background: "var(--surface)", border: "1px solid var(--border-strong)", borderRadius: 8, color: "var(--text-tertiary)", padding: "10px 16px", fontSize: 13, fontWeight: 600, cursor: "pointer", flexShrink: 0 },
    bulkDelBar: { display: "flex", alignItems: "center", gap: 8, marginTop: 12 },
    checkbox: { width: 22, height: 22, flexShrink: 0, borderRadius: 6, border: "1px solid var(--border-strong)", background: "var(--surface)", color: "#22c55e", fontSize: 13, fontWeight: 800, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", padding: 0 },
    dragHandle: { flexShrink: 0, background: "none", border: "none", color: "var(--text-muted)", fontSize: 20, lineHeight: 1, cursor: "grab", padding: "6px 4px", touchAction: "none", userSelect: "none" },
    rowDragging: { opacity: 0.55, background: "var(--surface)", borderRadius: 8 },
    sectionTitle: { fontSize: 13, fontWeight: 700, color: "var(--text-body)", textTransform: "uppercase", letterSpacing: "0.08em" },
    addBtn: { background: "#0369a1", border: "none", borderRadius: 6, color: "var(--on-accent)", padding: "5px 12px", fontSize: 12, fontWeight: 600, cursor: "pointer" },
    pinGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 },
    pinCard: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: "12px" },
    empty: { color: "var(--text-muted)", fontSize: 13, padding: "12px 0" },
    iconBtn: { background: "none", border: "none", color: "var(--text-secondary)", cursor: "pointer", fontSize: 13, padding: "0 2px" },
    input: { width: "100%", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text-heading)", padding: "10px 12px", marginBottom: 10, fontSize: 14, outline: "none", boxSizing: "border-box" },
    btn: { border: "none", borderRadius: 8, padding: "12px", fontSize: 14, fontWeight: 600, cursor: "pointer", color: "var(--on-accent)" },
    settingsCard: { background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, padding: "14px", marginBottom: 12 },
    modalOverlay: { position: "fixed", inset: 0, background: "rgba(0,0,0,0.6)", display: "flex", alignItems: "flex-end", zIndex: 100 },
    modalSheet: { background: "var(--surface)", borderRadius: "16px 16px 0 0", padding: "20px 16px 0", width: "100%", maxWidth: 480, margin: "0 auto", border: "1px solid var(--border)", display: "flex", flexDirection: "column", maxHeight: "88vh" },
    // Scrolls independently of the page behind it; overscrollBehavior stops iOS handing the scroll
    // back to the page when the body reaches its end.
    modalBody: { overflowY: "auto", overscrollBehavior: "contain", WebkitOverflowScrolling: "touch", paddingBottom: 32, flex: 1, minHeight: 0 },
    modalHeader: { display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14, flexShrink: 0 },
    modalTitle: { fontSize: 15, fontWeight: 700, color: "var(--text-heading)" },
    weekSelect: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 6, color: "var(--text-heading)", fontSize: 14, fontWeight: 700, padding: "3px 6px", cursor: "pointer", outline: "none", fontFamily: "inherit" },
    daySelectBtn: { background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 6, color: "var(--text-heading)", fontSize: 14, fontWeight: 700, padding: "3px 8px", cursor: "pointer", outline: "none", fontFamily: "inherit", display: "inline-flex", alignItems: "center", gap: 4 },
    dayChip: { flex: 1, minWidth: 0, background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 8, color: "var(--text-secondary)", padding: "5px 0", cursor: "pointer", fontFamily: "inherit", textAlign: "center" },
    dayChipActive: { background: "#0369a1", border: "1px solid #0369a1", color: "var(--on-accent)" },
    dayChipToday: { border: "1px solid var(--text-heading)", color: "var(--text-heading)" },
    dayStepBtn: { background: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: 6, color: "var(--text-secondary)", width: 28, height: 24, fontSize: 14, cursor: "pointer", fontFamily: "inherit", padding: 0, flexShrink: 0 },
    // Day heading in the week log. Matches WeekGroupedList's section headings so the two lists read
    // as one system; the subtotal sits opposite on the same baseline.
    dayHead: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8, padding: "10px 0 4px" },
    dayHeadLabel: { fontSize: 10, fontWeight: 700, color: "var(--text-secondary)", textTransform: "uppercase", letterSpacing: "0.04em" },
    dayHeadTotal: { fontSize: 11, fontWeight: 600, color: "var(--text-tertiary)" },
    quickAdd: { position: "fixed", left: "calc(14px + env(safe-area-inset-left))", bottom: "calc(14px + env(safe-area-inset-bottom))", width: 52, height: 52, borderRadius: "50%", background: "#0369a1", border: "none", color: "var(--on-accent)", fontSize: 30, fontWeight: 400, lineHeight: 1, cursor: "pointer", zIndex: 50, boxShadow: "0 4px 14px rgba(3,105,161,0.5)", display: "flex", alignItems: "center", justifyContent: "center", paddingBottom: 4 },
    hintBanner: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10, background: "var(--surface-2)", borderBottom: "1px solid #0369a1", padding: "8px 16px", fontSize: 12, color: "var(--text-body)", lineHeight: 1.4 },
    hintBtn: { background: "#0369a1", border: "none", borderRadius: 6, color: "var(--on-accent)", padding: "4px 10px", fontSize: 12, fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap" },
    hintDismiss: { background: "none", border: "none", color: "var(--text-secondary)", fontSize: 14, cursor: "pointer", padding: "2px 4px", lineHeight: 1 },
    // Floating help button — same footprint as the old lock button, themed so it reads in light + dark.
    helpFab: { position: "fixed", right: "calc(14px + env(safe-area-inset-right))", bottom: "calc(14px + env(safe-area-inset-bottom))", width: 44, height: 44, borderRadius: "50%", background: "var(--surface)", border: "1px solid var(--border-strong)", color: "var(--text-secondary)", fontSize: 20, fontWeight: 700, cursor: "pointer", zIndex: 50, boxShadow: "0 2px 10px rgba(0,0,0,0.3)", display: "flex", alignItems: "center", justifyContent: "center", lineHeight: 1, padding: 0 },
};
