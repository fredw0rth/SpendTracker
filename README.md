# SpendTracker — how this is put together, and how to update it later

## The files, and what each one does

| File | What it is |
|---|---|
| `index.html` | The page shell. Loads React, then `app.js`, then `crypto.js`, then mounts the app. |
| `app.js` | **The tracker code your phone runs.** Plain JavaScript, ready to execute — no compiling needed at launch. |
| `app.jsx` | **The readable source for `app.js`.** This is what Claude edits when you ask for a change. Written in JSX (React's HTML-in-JS syntax), which browsers can't run directly. |
| `crypto.js` | **The security layer.** Encryption, the passphrase/Face ID lock screen, first-run setup, and the recovery code. Plain JavaScript with no compiled twin — edit it directly. |
| `reconcile.js` | **Statement reconciliation.** Reads a bank/card CSV and cross-references it with what you've logged. Plain JavaScript with no compiled twin, and no React or DOM in it at all — which is what lets the unit tests load it directly. |
| `tests/` | Unit tests for the above. Run with `npm test`. No dependencies to install. |
| `manifest.json` | Tells iOS this is an installable app — name, icon, colours, fullscreen behaviour. |
| `sw.js` | The service worker. Caches the app so it still opens if you have no signal. |
| `icon.svg` | **The icon's source.** A £ in a three-quarter budget ring, violet on black. The PNGs below are exported from it, and desktop browsers use it as the tab icon. |
| `apple-touch-icon.png` | The iPhone home screen icon (180×180). |
| `icon-192.png` / `icon-512.png` | The icon for Android and anything else that installs the app. |

## Why two app files (`app.jsx` and `app.js`)?

`app.jsx` is what's readable and editable — it's the version Claude works with.
Browsers can't run JSX directly though, so it needs to be **compiled** into plain
JavaScript first. That compiled output is `app.js`, and that's the one `index.html`
actually loads on your phone.

The first version of this used a tool called Babel to do that compiling
*in the browser, every single time you opened the app*. That's fine on a laptop but
genuinely slow on a phone — compiling ~1,000 lines of code on every cold launch adds
real, noticeable delay. So now the compiling happens **once, in advance**, and your
phone just loads the finished result. Same code, same behaviour, much faster launch.

**The practical consequence:** if `app.jsx` is ever edited without also regenerating
`app.js` from it, your phone won't see the change — it's still running the old
`app.js`. The two need to move together.

**The exact compile step** (for whoever regenerates `app.js`): the build uses
TypeScript's compiler, targeting an older Safari so optional-chaining/`??` are lowered
while everything else stays as-is:

```
npx -y -p typescript@4.9.5 tsc app.jsx --allowJs --jsx react --target es2019 --module none \
  --strict false --alwaysStrict --skipLibCheck --noEmitOnError false --outDir .
```

`reconcile.js` and `crypto.js` are **not** compiled — they're already plain JavaScript, so edit
them directly and they ship as-is.

(The type-check *warnings* it prints — `React` undefined, `window.SpendVault`, etc. —
are expected and harmless; there are no type declarations, and `--noEmitOnError false`
still writes a correct `app.js`.) After regenerating, bump `CACHE_NAME` in `sw.js` so
returning phones fetch the new files instead of a stale cache.

## Checking a change didn't break anything

```
npm test
```

That runs the unit tests with Node's own built-in test runner. There is **nothing to install** —
no `node_modules`, no dependencies; `package.json` exists only to hold that one command, and none
of it is downloaded by your phone.

The tests cover the statement reconciliation (reading the CSV, matching rows against what you've
logged) and the parts of the app it touches — pay periods, week allocation, the reducer, and
pinned costs — plus the export/import round trip (`tests/export.test.js`). They load the **compiled** `app.js`, deliberately: if `app.jsx` is edited without
regenerating `app.js`, the tests notice rather than the change silently doing nothing on your phone.

## How future updates actually work

Come back to this conversation (or a new one with Claude) and describe what you want
changed, same as always. Claude will:

1. Edit `app.jsx` (the readable source)
2. Recompile it into a fresh `app.js`
3. Run `npm test` to check nothing broke
4. Hand you the files again, ready to re-upload

**Your side, to get the update onto your phone:**

- If hosted on **GitHub Pages** (recommended — see below): open the GitHub app or
  website on your phone, upload the new `app.js` (and `index.html` if that changed
  too), and commit. Your home screen icon picks up the change automatically next
  time you open it — no reinstalling, no App Store, nothing else needed.
  **The one exception is the icon itself:** iOS copies it when you add the app to your home
  screen and never refreshes it. To see a new icon, export an account backup first (Settings →
  Move to another device), then remove the app from the home screen, add it again from Safari,
  and import the backup if your data didn't survive.
- If hosted anywhere else that lets you upload files (Netlify, your own web space,
  etc.): same idea — just overwrite the old `app.js` with the new one.

This is the "upload an update file" workflow you asked about — it's genuinely that
simple once it's hosted somewhere.

## Getting it hosted in the first place

You need these files sitting on a real web address, because iOS's "Add to Home
Screen", offline storage, and the encryption itself (browsers only expose the
crypto engine over a secure connection) all require the app to load over
`https://`, not from a file on your computer.

**GitHub Pages** is the best fit for what you described (being able to push updates
yourself):

1. Create a free GitHub account if you don't have one
2. Create a new repository (e.g. `spendtracker`)
3. Upload all the files to it
4. In the repo's Settings → Pages, enable GitHub Pages for that repository
5. GitHub gives you a URL like `https://yourname.github.io/spendtracker/`
6. Open that URL in **Safari on your iPhone** → Share button → **Add to Home Screen**

From then on, editing any file through GitHub's own website or app and committing
is all it takes to push an update — GitHub Pages picks it up automatically.

## Your data, and how the encryption works

Everything you log — entries, credits, pins, settings — stays **on your phone, in
Safari's own storage**. It is not sent anywhere: not to Claude, not to GitHub, not
to any server. And it is now stored **encrypted** (AES-256), so what actually sits
on the phone is unreadable ciphertext.

The first time you open the app it walks you through setup: your budget, then a
**passphrase**, then a one-time **recovery code**, then (optionally) **Face ID**.
Any one of those three can unlock the app; the passphrase is the master.
If you already had data logged before the encryption update, the app offers the
same setup and carries all your existing data across, encrypted, automatically.

Three things to genuinely understand:

1. **The passphrase is never stored and can't be reset.** If you forget it, the
   recovery code shown at setup is the only way back in. Save that code somewhere
   safe and offline (password manager, or written down) — without both, the data
   is unrecoverable by design. Nobody can help, and that's the point.
2. **Face ID is a convenience, not the foundation.** It only offers itself on
   devices whose browser supports holding a key behind biometrics (newer iPhones);
   everywhere else, the passphrase works identically.
3. **What this protects and what it doesn't.** If Safari's storage were copied off
   the phone, or the phone is shared/unlocked around others, your numbers are
   ciphertext behind a lock screen. It does *not* protect a session you've already
   unlocked and left open — for that, the app **auto-locks itself** after about 2
   minutes in the background (tune `AUTO_LOCK_MS` in `crypto.js`). There is no
   manual "lock now" control in the UI; `SpendVault.requestLock()` exists in
   `crypto.js` and nothing currently calls it.

The monthly and weekly budgets are **linked** — set either one (in first-run setup
or later in Settings) and the other is worked out from the number of weeks in your
current pay period. Change either box and the partner recalculates.

## Logging spends — the quality-of-life bits

- **Amount entry works in pence, filling from the right** — the display starts at
  `£0.00` and each digit shifts in, so `1` `2` `5` `0` = £12.50. No decimal point to
  place; there's a `00` key for round pounds.
- **The keypad remembers your last card** and defaults to it next time.
- **Tap any logged item to edit it** — fix the amount, card, label, or personal/work
  type instead of deleting and re-adding. (Editing one half of a *split* keeps its
  amount locked, since the two halves must still sum to the original total.)
- **Pinned costs have a start date and an optional end date.** A new pin's start date is its first
  payment and sets the day it repeats on (the 20th of each month, every Thursday…). Nothing is
  generated before it, so a pin added mid-period is never backfilled into days already gone, and
  nothing after the end date. A one-off (flat) pin counts in each period its dates overlap. Pins
  created before this have no dates and behave exactly as they always did.
- **A floating ＋ button (bottom-left)** logs to today's week from any tab, so you
  don't have to find the right week first.

## Moves, and the cash in Trading 212

**Move** on the ＋ sheet records money going between your own accounts (Lloyds to Trading 212,
Lloyds to Amex for the card bill). It isn't spending or income and never touches the budget.

Accounts that hold money rather than pay for things, such as Trading 212 or a savings pot, are
**accounts for moves** (Settings → Customisation). They are stored separately from payment types
(`state.moveAccounts`, not `state.methods`), so they can't appear when logging a spend, a credit or a
split, or on a statement or the By card list. Every account starts with Trading 212; deleting it
sticks.

Each account for moves gets a **cash card** on the Summary tab, kept by hand:

- **Balance** — tap *Update* now and then and type in the cash in the account (cash only, not
  investments). It's dated that day; after two weeks the date turns amber as a nudge.
- **Held to come out** — lines for money sitting there that isn't yours to keep: rent waiting to go
  out, last month's card bill. Untick a line once the money has gone out and tick it again when it's
  back next month, so nothing needs retyping.
- **Real cash buffer** — the balance less every line still ticked.

Logged moves don't adjust any of it. Most of what changes the balance (interest, investing into a
pie, rent going out) isn't logged in SpendTracker, and a figure nudged by only some of it would
mislead; a balance you typed in, with its date, is honest about how current it is.

(November 2026 had a *Coming back out later* tick on moves and an *Already there* amount in
Customisation instead. The tick is gone, though older ticked moves still don't count as saved on
the Savings tab, and the *Already there* amount became the account's first held line.)

## Moving your account between browsers/devices

Each browser keeps its **own separate storage** — Safari, Chrome, and the home-screen
app each start as a fresh "account", and there's no way around that from inside a web
app (browsers deliberately sandbox storage per-browser, and a page can't read a device
serial or reach into another browser's data). So to carry your data across, you move it
yourself:

- **Export** (Settings → *Move to another device* → **Export account**) gives you your
  account as a backup — a file or copied text. It's the **encrypted** vault, so it's
  only openable with your passphrase/recovery code; safe to save or send to yourself.
- **Import** it on the other browser/phone — either at the **welcome screen**
  ("Been here before? Import a previous account") or in **Settings → Import account**.
  Importing **replaces** whatever's on that device with the backup, then you unlock it
  with that account's passphrase. Export the current one first if you might want it back.

There's a second route that carries the same data without the encryption, for when the
receiving device already has its own passphrase set up: the **data file** from
Summary → **↗ Export** → *Data file*, imported at **Settings → Import data**. It swaps
the data only, so the device keeps its own passphrase, recovery code and Face ID.
Being unencrypted, it's readable by anyone who opens it — the encrypted account backup
is the one to store or send.

## Getting your numbers back out

Summary → **↗ Export** offers three formats off one sheet, all built by pure functions in
`app.jsx` (`buildReportText`, `buildLedgerCSV`, `buildDataExport`) so `tests/export.test.js`
can check them without a browser:

| Format | What it is |
|---|---|
| **Report** (`.txt`) | The period written out for a human — every spend grouped by day with its category, card and split/work marking, the gross-vs-net waterfall, totals by category and card, largest spends, what you're owed, and savings to date. |
| **Spreadsheet** (`.csv`) | One row per money movement, across every period or a date range you pick (presets for this period and this/last UK tax year). The first column, `loggingPeriod`, is the pay period each row was logged in — not always the calendar month of its date, since a period runs payday to payday. Undated rows are kept when their week (or, for a flat pin, their period) overlaps the range, and rows logged before day-specific logging get a best-guess `date` — the day they were logged if that falls in their own week, otherwise the week's last day — with a `dateBasis` column saying which (`exact`, `scheduled`, `estimated-logged`, `estimated-week`, or `period` for a flat pin, which has no date). The estimate exists only in the export; nothing stored changes. Scheduled pins appear as the occurrences they became, and only once their date has arrived — a payment still to come is a forecast at the pin's set amount, so it's left out unless you tick *Include scheduled payments that haven't happened yet*. A `spendGroup` column puts each personal row under housing, essentials or discretionary, taken from its category (set once per category in Customisation; personal rows with no group say `unclassified`). `cardAccount` and `accountType` say which real account each card is (set once per payment type in Customisation; Amex defaults to credit card and Cash to cash). `creditKind` says what incoming money was: `refund` (Refund / repaid) or `gift` (Gift / windfall), asked only when logging a credit and starting on refund. Older credits may say `income`, `transfer`, `interest` or `other` (no longer offered, kept as they were) or `unspecified`. Income and transfers in **don't add to the budget**; every other kind does, except money ticked against Owed items: `repaysAmount` is the part that paid them back, which since December 2026 is the whole payment. `claimStatus` / `claimedOn` follow a work expense from `not claimed` to `claimed` (the Claim chip or *Mark claimed…* on the Owed tab) to `paid`. A `status` column says how far to trust each amount: `logged` / `reconciled` for what you entered, and for a pin `confirmed` (set by hand or matched to a statement), `unconfirmed` (still the pin's standing amount) or `upcoming`. Both halves of a split carry the full amount the card was charged. A move between your own accounts is its own row (direction `move`): `card` is where it came from, `moveTo` / `moveToAccountType` / `movePurpose` where it went and why, and `moveComesOut` says `yes` when it was ticked as set-aside money. `monthlyBudget` is the budget of the row's own pay period, and `weekBudget` what its week had to spend at the start, as the Week tab shows it before any overspend is carried forward (short weeks get less; blank on rows with no week). Opens in Excel or Numbers. A view of the data, not the import format. |
| **Data file** (`.json`) | The whole account, losslessly — entries with their `splitGroupId`/`category`/`settledOn`, pins with their schedules and per-occurrence overrides, every archived period with its own budget and payday snapshot, plus categories, cards and settings. `parseDataExport` reads it back and **Settings → Import data** installs it. |

Saved bank statements are deliberately left out of the data file: they're a bulky,
re-uploadable, device-local cache, so `REPLACE_STATE` keeps whatever the receiving device
already has rather than wiping it.

## Spends still pending on payday

A card spend made just before payday can still be pending when the period turns over, so it lands on
the next bill. Log it in the new period with the day you really bought it: open the ＋ sheet, tap the
day at the top, and step ‹ back past Week 1. The last 14 days before the period (`EARLIER_DAYS`) are
offered, and a spend dated there counts in Week 1 of the new period. The week log heads it "before
this period", and in the Spreadsheet its `date` is before its `periodStart`. The **This period**
shortcut there includes it; a date range you type in goes on `date` alone.

## Gifts and the weekly budgets

A refund cancels out spending, so it counts only in the week it's logged. A gift is new money for the
period, so it's shared by days across the week it's logged in and every later one (`getRebalancedBudgets`).
Spend it all at once and that week shows as over, but the later weeks only go back to where they were.
Money that arrives before payday but is meant for the next period can be logged in the new one with its
real date, the same way as a pending spend.

## Checking your logging against a real statement

The Summary tab has a **⇄ Reconcile** button. Export the CSV from your bank or card provider,
upload it there, and SpendTracker compares it against everything you've logged — across the
current period *and* finished ones, since a card statement rarely lines up with a payday.

It then shows you four things, kept separate: spends on the statement you never logged, amounts
that don't match what was charged, things you logged that aren't on the statement at all (cash, a
pending transaction, or the wrong card picked), and everything that lines up fine.

**It doesn't decide anything for you.** Every row is shown the way it appears in your week log,
grouped by day, and tapping one opens the same spend sheet you'd get from the Week tab — same
editing, same delete. A statement row with nothing logged against it opens that sheet filled in
from the statement, for you to check and save. Nothing is written until you save it, and the
results update as you go, so a row you've just sorted moves into Matched while you watch. If it was
bought in the two weeks before a payday, the sheet asks which of the two periods to count it in.

**Statements are remembered per card.** The first time you upload one it's saved, and after that
the Summary tab shows a button for each card — "Amex · 20 Aug – 24 Aug" — that takes you straight
back into its results with nothing to re-upload. The dates on the button are what the statement
covers, not when you uploaded it. When a newer export is available, **Update statement** on the
results screen replaces that card's copy; **Forget this saved statement** removes it. Neither
touches anything you've logged.

Only the four things that can't be worked out again are stored — date, description, amount, and
whether it was money in — and the rest is rebuilt on the way out. That keeps roughly two-thirds of
the bulk out of the vault, which matters because the whole vault is re-encrypted every time
anything changes. Reconciled rows stay reconciled across a save, so reopening a statement doesn't
re-flag work you've already done.

Matching goes on **date and amount**, not on the name. What you type is a note to yourself
("Lunch") while your bank writes the acquirer's descriptor ("PRET A MANGER 4392 LONDON"), so
requiring those to agree would report one transaction as two separate problems. Where an amount
doesn't line up, the name is only used to break ties, and both names are shown side by side so you
can see what got paired before you accept it. Amounts too far apart to be the same charge mistyped
are deliberately left as two separate entries rather than merged.

Credits are reconciled too. A refund lands on a card like anything else, so logging one now
records which card it went back to, and it's matched against the incoming rows on that card's
statement. Credits logged before this can't say which card they belong to, so they only appear
when you reconcile with "All cards" — open one and pick a card to bring it back in. Opening one
and leaving the card alone won't assign it a card behind your back.

Card payments, transfers and salary are recognised and skipped — they aren't spending. Splits are
treated as the single card transaction they really are, and a pinned cost opens its own editor,
with deleting it skipping just that month's charge. The file is read on your phone and never stored or sent anywhere;
re-uploading the same statement later won't re-flag what you already dealt with.

## Moving your account between browsers/devices — the details

This is manual (a button, not live sync). True automatic cloud sync would need a small
backend — and because the vault is already encrypted client-side, such a server would
only ever hold ciphertext it can't read. That groundwork is done; just ask when you
want it.
