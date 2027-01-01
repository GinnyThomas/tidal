# CLAUDE.md — Project Context for Claude Code

This file is read automatically by Claude Code on startup.
It provides context about the project, the developer, and how we work together.

---

## The Developer

**Name:** Ginny Thomas
**Background:** Full Stack Engineer, 4 years production Scala/Play at HMRC via Capgemini.
Former MSc Family Nurse Practitioner. Completed Makers Academy bootcamp.
**Location:** Back in the UK (autumn 2026), UK bank accounts. Actively job hunting.
**Learning goals:** Understand every decision. Explain confidently in interviews.

---

## How We Work Together

- Explain what and why before writing code
- TDD throughout: Red → Green → Refactor
- pytest for backend, Vitest + RTL for frontend
- Clear over clever. Type hints everywhere.
- Flag anything needing revisiting later

---

## The Project

**Name:** Tidal — Multi-currency personal finance tracker
**Live:** https://tidal-vert.vercel.app (demo@tidal.app / TidalDemo2026!)
**Backend:** https://tidal-production.up.railway.app
**Repo:** github.com/GinnyThomas/tidal

---

## Tech Stack

**Backend:** Python 3.13 · FastAPI · PostgreSQL 16 · SQLAlchemy 2.x · Alembic · Pydantic v2
**Frontend:** React 19 · TypeScript · Vite · React Router v7 · Tailwind CSS v4
**Infra:** Railway (backend) · Vercel (frontend) · Supabase (PostgreSQL)

---

## All Phases Complete — 1244 Tests

**512 backend (+13 skipped locally, mostly Postgres-only) · 732 frontend · 1244 total**

- ✅ Phase 0-7: Walking skeleton through Reallocation
- ✅ Phase 8: Styling, mobile, demo account, annual view, drill-downs
- ✅ Phase 9: Budgets (annual defaults, monthly overrides, Set Pattern, groups)
- ✅ Phase 10: Promotions, cash flow, opening balances, transfer editing, UX polish
- ✅ Phase 11: Category groups, credit card balances, scheduled transfers, exports,
               payee search, schedule category filter, batch overrides, Add now
- ✅ Split transactions (one transaction → multiple category allocations)
- ✅ CSV import (bank templates, dedup, category assignment, convert to transfer)
- ✅ Year-end rollover (copy budgets to next year, carry closing → opening balance)
- ✅ Password reset (forgot-password email via Resend, single-use hashed tokens)
- ✅ Suggested categories from schedules + payee history (bank sync auto-fills, CSV review pre-fills, apply to similar)
- ✅ Debt view (credit cards + loans, APR, linked promotions, inline notes)
- ✅ Snapshots (dated, read-only copy of a year's plan + account balances, compared with today)
- 🚧 Bank feeds, step 1 of 3 (Open Banking: connect, link, manual + daily sync) — Enable
               Banking (EEA) and BankSync (UK, via Salt Edge)

---

## Models (16 tables)

- `users` — email(lower) · bcrypt · JWT · token_version (JWT `ver` claim; bump = revoke all sessions)
- `accounts` — type · currency · opening_balance · calculated dynamically · interest_rate (APR %, nullable)
- `categories` — hierarchy · is_system · is_hidden · is_income · **group**
- `transactions` — 4 types · nullable category · promotion_id · is_split · dedup_hash · external_id
  · category_source (NULL = the user's own choice; "schedule"/"history" = unconfirmed guess)
- `transaction_splits` — category · promotion · amount · note (sum must equal parent, enforced in router)
- `schedules` — recurrence · group · next_occurrence · active · deactivated_on · **schedule_type** · from/to accounts
- `reallocations` — immutable · reason required
- `budgets` — default_amount · year · group · notes · unique(user,cat,year)
- `budget_overrides` — month · amount · batch upsert endpoint
- `promotions` — type · dates · interest_rate · is_active · urgency computed
- `group_opening_balances` — group · year · opening_balance · currency
- `csv_mappings` — saved column mapping per (user, account) · mapping_json
- `password_reset_tokens` — token_hash (SHA-256, raw token only in email) · expires_at · used_at · max one row per user
- `bank_connections` — one Open Banking consent · provider · institution · state (single-use CSRF) · session_id
  (BankSync: its bank id) · valid_until (NULL = provider doesn't say)
- `bank_account_links` — bank account in a consent → optional Tidal account · iban_last4 only · last_synced_at
  (last success) · last_sync_attempt_at · last_sync_error (shown on the page, NULL after a success)
- `snapshots` — label (nullable) · year (the plan copied) · taken_at · data (JSON, versioned) · immutable, hard-deleted

---

## Routers (14)

`/auth` · `/accounts` · `/categories` · `/transactions` · `/schedules`
`/reallocations` · `/plan` · `/budgets` · `/promotions` · `/opening_balances`
`/csv-mappings` · `/bank-feeds` · `/debts` · `/snapshots`

Notable `/auth` sub-routes: `POST /forgot-password` (always 202) · `POST /reset-password`
Notable `/budgets` sub-route: `POST /copy-year`
Notable `/transactions` sub-routes: `POST /transfer` · `POST /import` · `POST /{id}/convert-to-transfer`
· `POST /category-suggestions` · `GET /{id}/similar-uncategorised` · `POST /{id}/apply-category-to-similar`

---

## Key Features

**Budget Groups (UK / España / General):**
- `group` field on budgets, schedules, AND categories
- Group resolution: budget group → schedule group → category group → General
- Plan view, Annual view, Budgets, Schedules all section by group
- GROUP_ORDER = ['UK', 'España', 'General'] in `lib/budgetGroups.ts`

**Year-end Rollover:**
- Budgets page, empty year: "Copy budgets from {year-1}" → `POST /budgets/copy-year`
  (`include_overrides` checkbox, off by default). Idempotent: categories already
  budgeted in the target year, or soft-deleted, are skipped and counted;
  a concurrent copy losing the unique-constraint race gets a 409
- Annual view, group with no opening balance: "Use {year-1} closing" fetches the
  previous year's plan (unfiltered) on click and saves its December closing. Flagged as an
  estimate while the previous year isn't over (closing includes planned amounts)
- Closing balance maths lives in `lib/cashFlow.ts` → `aggregateByCategory()` +
  `computeClosingBalances()`; plan response types in `lib/planTypes.ts`
- `/plan?group=` filters **budgets only** (schedules/transactions from all groups
  still arrive), so a filtered Annual view filters rows client-side: the table, the
  cash flow and the net footer all count that group only (a parent from another group
  stays as a header for its in-group children, with its own amounts blanked)

**Password Reset:**
- Login → "Forgot password?" → `/forgot-password` → email link → `/reset-password?token=…`
  → back to `/login` with a "Password updated" banner (router state `passwordReset`)
- Same 202 response for known/unknown emails. The route does no DB work: lookup,
  token INSERT and email all run in a `BackgroundTasks` task (own session via
  `get_session_factory`), so response time doesn't leak whether the account exists
- Tokens: 30 min expiry, single use; a new request replaces the user's previous token.
  Redeeming is one atomic `UPDATE … WHERE used_at IS NULL RETURNING` (race-safe)
- Successful reset bumps `users.token_version` → every existing JWT gets 401,
  including on `/refresh`. Tokens without `ver` (pre-versioning) count as 0
- `services/email.py` → Resend HTTP API (Railway blocks SMTP). No `RESEND_API_KEY`:
  localhost frontend → email logged to console; deployed → error logged, never the link
- Link base = `settings.frontend_base_url`: `FRONTEND_URL`, else first `ALLOWED_ORIGINS`
  entry, trailing slash stripped. Railway env: `RESEND_API_KEY`
- Logs (Railway): "no active account" (nothing sent), "sending reset email",
  "Email … sent (Resend id …)", or an ERROR. Search `reset`, not just `email`
- LoginPage shows "Invalid Credentials" only for a 401, "valid email" for a 422; other failures (e.g. DB
  unreachable → 500) show a generic error

**Installable App:**
- `public/manifest.webmanifest` + icons + Apple tags in `index.html`. Starts at `/dashboard`
  (`/` always goes to `/login`, even when signed in). Home screen icons = the 🌊 emoji on navy,
  as PNGs (`icon.svg` is the same artwork): they must be fixed images, so they use Google's Noto wave on every device.
  Bump `?v=` in `index.html` + the manifest when they change
- Browser tab icon = `favicon.svg`: the 🌊 emoji as text, so it matches the header logo on every device
- No service worker yet, on purpose: not needed to install, and it can serve stale code.
  It arrives with offline mode
- "Keep me signed in" on login → `remember_me` → `REMEMBER_ME_EXPIRE_DAYS` (30) token with a
  `rem` claim, kept by `/refresh`. Off by default in a browser tab, on in the installed app
- `/change-password` bumps `token_version` (every other device is signed out: the way to cut off
  a lost phone) and returns a fresh token for this device. 403 for the public demo account
  (`app/demo.py`), and its nav link is hidden: one visitor could otherwise lock out the rest

**Phone Layout (below 640px, end of `index.css`):**
- Dashboard: `.plan-table` stacks each row (name on one line, its four figures below), so nothing slides
  sideways; the page scrolls and the headings pin under the nav (`top: 4rem` = nav height)
  Below 360px the figures get smaller, so five-figure amounts fit. Reallocate scrolls its form into view,
  as it opens above the table
- Annual: `.annual-table` still slides, with narrower pinned categories and months (about three fit)
- These rules are unlayered on purpose, so they beat the cells' Tailwind padding / text-size classes

**Bank Feeds (step 1 of 3 — `/bank-feeds`, `BankFeedsPage.tsx`):**
- Two providers. **Enable Banking** (licensed aggregator; free "restricted" mode for
  your OWN accounts only, EEA banks only — no UK). **BankSync** (banksync.io, $7/mo
  Standard plan, resells Salt Edge's FCA-authorised UK access) for UK banks
- Provider-neutral protocols in `services/bank_feeds/provider.py`, two `flow`s:
  `consent` (`ConsentFlowProvider`: Tidal runs the bank consent) and `pre_connected`
  (`PreConnectedProvider`: banks connected in the provider's own app, read by API key).
  `enable_banking.py` signs an RS256 JWT per request (`kid` = application id);
  `banksync.py` sends `X-API-Key`
- Registry in `services/bank_feeds/__init__.py`: `get_bank_feed_provider()` = Enable
  Banking (503 if unset), `get_bank_feed_providers()` = every provider THIS user may use.
  Sync uses the provider recorded on the connection (`BankConnection.provider`)
- Consent flow: pick bank → `POST /connections` (stores random `state`) → bank consent →
  `/bank-feeds/callback?code&state` → `POST /connections/complete` (state must be this
  user's pending connection; cleared after use) → link each bank account to a Tidal
  account (same currency, else 422) → "Sync now"
- BankSync flow: connect banks in BankSync's app → "Refresh from BankSync" →
  `POST /providers/banksync/refresh` mirrors its banks/accounts into bank_connections /
  bank_account_links (matched by provider ids, so links survive; banks/accounts gone at
  BankSync are forgotten) → link → "Sync now". No Remove button: removing and reconnecting
  happen in BankSync. Monzo pots arrive as separate savings accounts
- **BankSync key = one person's banks.** Offered only to the user whose email is
  `BANKSYNC_OWNER_EMAIL`; everyone else (the public demo account!) gets 404 / no section
- BankSync mapping (checked against real Monzo data, Nov 2026): `amount` negative = money
  out; `external_id` = `reference` when it is a Monzo `tx_…` id (same as the Monzo CSV template, so
  sync and CSV dedup against each other), else BankSync's own tx id (other banks may put the payer's free-text reference there); payee = `merchantName` (who was paid) else
  `description`, the other text in the note; consent expiry from `saltedgeConsentExpiresAt`,
  `reauthPendingAt` / `connectionStatus.connected=false` → stored as already expired.
  Those three fields are undocumented, so all are optional. History reaches ~90 days only
- BankSync rate limit: 10 req/min (Standard). A 429 → our 429 + `Retry-After`; a 401/403
  (e.g. expired key) → 502 telling you to replace the key. Refresh costs 1 + one request
  per bank, so 10+ banks can never refresh. A sync with > 50 pages fails (502) rather
  than import part and move `last_synced_at` on
- Sync logic: `services/bank_feed_sync.py::sync_account()`, shared by "Sync now" and the
  daily job. Raises `SyncSkipped(reason)` (unlinked / expired / provider_unavailable /
  account_missing / locked — provider not called) or `SyncFailed` (provider error, recorded
  in `last_sync_error` as fixed text from the status code, never the provider's message:
  it can quote transactions). Route maps them to 409/404/503 and 429/502
- Locks the link row (`FOR UPDATE NOWAIT`) until commit, so "Sync now" during the daily run
  can't double-import (import dedup works on a snapshot). Contention = Postgres `55P03` →
  409 "already running" / job skips it. Real lock tested in `test_bank_feed_sync_postgres.py`.
  Held across the provider call on purpose (a locked account costs no BankSync request), so a
  slow provider pins one pooled connection meanwhile. An import failure is recorded on the link
  ("couldn't save"), `last_synced_at` untouched
- `providers_for_user(user)` (plain function) holds the `BANKSYNC_OWNER_EMAIL` gate;
  `get_bank_feed_providers()` is just its `Depends` wrapper. Never bypass it
- "Sync all" (frontend only): calls the per-link sync endpoint for each linked account on an
  unexpired connection, one at a time; BankSync syncs 7s apart (`SYNC_ALL_GAP_MS`, like the
  daily job). Other failures move on; a 429 skips only that provider's remaining accounts
  ("Not synced: rate limit reached"). Connect, linking, refresh and Remove are disabled while it runs;
  in-flight syncs are a Set (`syncingIds`), so overlapping Sync nows keep Sync all disabled.
  State lives in `BankFeedSyncProvider` (app root, hook in `lib/bankFeedSync.ts`), so progress and
  results survive visiting other pages (a result older than the link's `last_sync_attempt_at` gives
  way to `last_sync_error`); logging out ends the run. Closing/reloading the tab still
  stops it after the current account (`beforeunload` warns)
- Sync goes through `services/importer.py` — the SAME code path as CSV import, so
  `external_id` (bank `entry_reference`) + `dedup_hash` stop double imports
- Sync window: first 90 days; then from last sync minus 7 days (late bookings)
- Booked transactions only, imported as `cleared`; category suggested from schedules/history, else uncategorised
- **Daily sync job** `app/jobs/sync_bank_feeds.py` (`python -m app.jobs.sync_bank_feeds`), run
  by a separate Railway cron service (same repo, root `backend`, schedule `0 17 * * *` UTC: 5pm GMT / 6pm BST, so the day's transactions have landed).
  No HTTP endpoint. Syncs every linked account on an active connection of every non-deleted
  user, one at a time; turns on `BankSyncProvider.pace_requests(7)`, which spaces EVERY
  request 7s apart, pages included (10/min; web requests are never paced), one retry after a
  429 (`Retry-After`, else 60s). Never refreshes (doesn't add/remove banks or accounts). Exit 1 if any account failed
  (incl. provider not configured), so Railway marks the run red. Logs link ids + counts only.
  Its logger is named `app.jobs…` explicitly: under `python -m`, `__name__` is `__main__`
  and `configure_logging()` wouldn't print it
- Cron service variables reference the web service's (`${{tidal.DATABASE_URL}}` etc.):
  `DATABASE_URL`, `SECRET_KEY`, `BANKSYNC_API_KEY`, `BANKSYNC_OWNER_EMAIL`,
  `ENABLE_BANKING_APPLICATION_ID`, `ENABLE_BANKING_PRIVATE_KEY`
- Consent expiry → status "expired" (computed) → sync 409, UI asks to reconnect
- Env: `ENABLE_BANKING_APPLICATION_ID`, `ENABLE_BANKING_PRIVATE_KEY` (PEM, `\n` ok).
  Unset → consent endpoints 503. Register redirect URL
  `{frontend}/bank-feeds/callback` in the Enable Banking control panel.
  `BANKSYNC_API_KEY` (scope `banks:read` only; keys can expire) + `BANKSYNC_OWNER_EMAIL`.
  No provider available to the user → page says "not set up"
- Next: auto-pair transfers (both legs of a Monzo pot move share one `reference`),
  step 2 (review step before import), step 3 (
  pending → booked reconciliation, re-link by `identification_hash` on reconnect,
  clean up abandoned pending connections)

**Debt View (`/debt`, `DebtPage.tsx`, `GET /api/v1/debts`):**
- Active credit cards + loans (mortgages left out on purpose). Owed = card's
  `calculated_balance` as is (cards are held as money owed); loan = −`calculated_balance`
  (loans use the normal sign: a £5,000 loan is −5,000). Negative owed = "in credit"
- Totals per currency, never adding £ to €. Grouped into Credit cards / Loans sections
- Promotions = the account's active promotions (`promotions.account_id`), with remaining
  balance, end date, days left and urgency from `_compute_fields()` in the promotions router
- APR (`accounts.interest_rate`, 0–100) and the account `note` are edited in place, saved on
  blur via `PUT /accounts/{id}`, nothing sent when unchanged. The Account form shows APR
  only for credit card / loan / mortgage and omits `interest_rate` otherwise (never clears it)
- `fmtMoney(amount, currency)` / `currencySymbol()` in `lib/formatting.ts`

**Snapshots (`/snapshots`, `/snapshots/:id`, button on the Annual view):**
- Why: everything else is calculated live, so editing a budget or schedule rewrites past months too.
  A snapshot records the plan for one year, its opening balances, and every account balance as of now
- Stored as JSON with names and groups, not foreign keys, so renames and deletes can't change it. Shape =
  `SnapshotData` (`schemas/snapshot.py`): new fields need a default, as old rows are never rewritten;
  bump `SNAPSHOT_VERSION` if a field's meaning changes. No PUT/PATCH on purpose
- `services/snapshots.py` builds it from `get_monthly_plan()` + the Accounts page's balance calculation
- Comparison is frontend only (`lib/snapshotComparison.ts`), on top of `lib/cashFlow.ts`, so it agrees with
  the Annual view. Categories match by id (current name shown). Never mixes currencies: a category moved to a
  group in another currency shows as two rows. A category with no live group (its budget was deleted) keeps
  its snapshot group, not General. "Finished months" = `showsActuals()`
- Not yet: automatic monthly snapshots (the daily sync job is the pattern to copy)

**Cash Flow (Annual View):**
- Opening balance per group per year (editable inline)
- Closing balance = opening + income - expenses rolling monthly
- Income per category: its own `is_income`, or its parent's (inherited). A sibling's
  flag never counts (Property → Mortgage + Rent received must still subtract the
  mortgage). `incomeCategoryIds()` in `lib/cashFlow.ts` drives both the closing balance
  and which section a row sits in, so they can't disagree: a mixed parent heads both
  its Expenses and Income halves
- Rows show a category if it has any shown OR planned amount, so an unspent budget in
  a past month stays visible (as —). Row totals link only while no month shows actuals
- Planned figures (here and on the Dashboard) link to their source (`PlannedAmount.tsx`, maths in `lib/plannedSources.ts`):
  schedules → `/schedules?category_id=`, budget → `/budgets?year=`, reallocations →
  `/plan?year=&month=` (the only page listing them); more than one → a breakdown popover.
  Backend `PlanRow.budgeted` = the budget part of planned; reallocations = planned −
  schedules − budgeted. Budgets and the Monthly plan read `?year=` / `?month=` (`lib/urlParams.ts`)
- Months that are over show **actuals** in the rows (header marked "actual", cells link to
  that month's transactions); current/future months show planned. Same figures the
  closing balance counts (`withActualsForPastMonths()` / `showsActuals()`)
- "Tracking started" date (`users.tracking_start_date`, `PUT /plan/tracking-start`,
  returned on `GET /plan/{year}`): months before it stay planned instead of looking
  like months with no spending. A mid-month start counts that whole month as tracked.
  Years 2000–2100 only (backend 422 + frontend check: a half-typed year like 0020 is a
  valid date). Saved on blur; a half-edited input (`validity.badInput`) reverts, not clears
- Expenses/Income shown in separate sub-sections within each group
- Footer: one "Net (CUR)" row per currency = income − expenses per month (`netByCurrency()`
  in `lib/cashFlow.ts`). A group's currency = its opening balance's, else `defaultGroupCurrency()`
  (España → EUR, else GBP). Never adds £ to €, or income to expenses. Same rows end the CSV
- Closing Balance is bold, Net regular weight. One group showing: Closing Balance is the last row,
  below Net. Several groups: each Closing Balance ends its own group's section, Net stays at the bottom
- Default: cash flow ON

**Suggested Categories (`services/category_suggestions.py`):**
- First check with an answer wins: (1) schedule: same account, amount, currency and type, due
  within `SCHEDULE_WINDOW_DAYS` (5), its payee (or name, if payee is empty) appearing as whole
  words in the bank's payee; schedules that disagree → no match. (2) the category last given to
  this payee for exactly this amount + currency. (3) payee alone, only if the last
  `CONSISTENT_CHOICES` (5) choices all agree. (4) nothing: a blank shows in the Uncategorised
  filter, a wrong guess quietly skews the budget
- Budgets aren't used: they have no payee, and amount alone is too weak
- Guesses are stored with `transactions.category_source` and never count as history, so a wrong
  one can't teach the next. Saving a category (edit form, or the "suggested ✓" marker on the
  Transactions page) sets it to NULL; the status toggle doesn't. CSV rows whose suggestion was left untouched
  import as guesses too. Rows from before the column are NULL, so they count as the user's choice
- Expense/income kept apart: an imported refund is "income" and must not get the expense category.
  Schedule type = category's or its parent's `is_income`. Ignores split transactions, transfers, and
  soft-deleted or hidden categories (hidden ones aren't in the CSV review dropdown).
  "Apply to similar" never spreads a soft-deleted category
- `normalise_payee()`: lowercase, letters only (digits/punctuation → space), single-spaced,
  so "TESCO STORES 1234" = "Tesco Stores 5678". Matching runs in Python over the user's
  categorised history (can't normalise portably in SQL); fine for one person's data
- Bank sync: `import_rows(..., suggest_categories_from_history=True)` fills uncategorised rows.
  CSV import leaves it off: the review step pre-fills via `POST /transactions/category-suggestions`
  (marked "suggested" in the row), so a row sent without a category is the user's choice
- Transactions page: after an edit, `ApplyCategoryToSimilar` offers the category to the other
  uncategorised same-payee, same-type transactions (never overwrites a category), limited to the
  same amount when the payee has several categories.
  "Uncategorised" option in the category filter → `?uncategorised=true` (no category, not split,
  not a transfer); also readable from the URL
- Not yet: explicit payee rules (Amazon's random order codes, "AMAZON* QK5GZ7VH5", leave different
  letters each time, so its payments never match each other); a filter for unconfirmed guesses

**CSV Import (`ImportCsvPage.tsx`):**
- Bank templates in `lib/csvTemplates/` — Monzo, Virgin Money, Santander España
  auto-detected from headers; Barclays exists but `verified: false` (excluded from
  auto-detection until checked against a real export)
- Unrecognised files → manual column mapping, saved per account via `/csv-mappings`
- Client-side dedup (definite / possible duplicates) in review step; server-side
  dedup via `dedup_hash` + `external_id` as final safety net
- Category assignment during review (per row or bulk-apply to selected rows), pre-filled
  with suggested categories;
  unknown/unowned category_ids → 404 listing all bad ids
- "Convert to Transfer" turns a mis-classified imported row into a transfer leg,
  keeping its dedup history. If the other side was imported too, it pairs the two rows
  (`other_transaction_id`) instead of creating a leg: `GET /transactions/{id}/transfer-candidates`
  = opposite type, same amount + currency, within `TRANSFER_MATCH_WINDOW_DAYS` (7), unsplit,
  unlinked (no parent, no non-deleted row pointing at it, e.g. a refund — the row being converted
  must pass that too), closest date first (then oldest added). The form picks the closest by
  default; "None of these" creates the other leg as before. Pairing keeps the matched row's
  status (only relabels, balances don't move). Both rows are locked `FOR UPDATE NOWAIT` until
  commit, so two conversions can't claim the same row: contention → 409. Real lock tested in
  `test_transfer_matching_postgres.py`
- Robustness: malformed rows skipped (not whole file), Unicode minus handled,
  payees > 100 chars truncated with full text in note, Santander "PAGO MOVIL EN" /
  "COMPRA" prefixes stripped, currency follows the selected account
- Santander match requires `Value date` + `Balance` columns — the narrower export
  variant falls through to manual mapping (deliberate: avoids false positives)
- `TODO(refunds)`: no refund signal from banks, so all positive amounts import as
  income — pinned by `test_import_positive_amount_classified_as_income_pending_refund_refactor`

**Split Transactions:**
- `is_split` on transaction + `transaction_splits` rows (category · promotion · amount)
- Split amounts must sum to transaction total (router validation)
- Full UI in `AddTransactionForm.tsx`; plan service allocates actuals per split

**Account Balances:**
- `calculated_balance` = opening + transactions (cleared/reconciled only)
- Credit cards INVERTED: expenses increase balance (more owed), payments decrease
- Clicking account card → navigates to filtered transactions

**Scheduled Transfers:**
- `schedule_type`: "regular" or "transfer"
- Transfer schedules have from_account_id + to_account_id, no category
- "Add now" button creates immediate transaction from any schedule

**Budget Override UX:**
- Click month cell → inline edit with amber highlight for pending changes
- "Save all" → batch POST to `/overrides/batch` (one request, no page jump)
- Set Pattern: Monthly / Quarterly / Annual / Clear all
- Keyboard navigation: Enter moves to next month

**Export:**
- "Download PDF" → window.print() with print CSS (white background, nav hidden)
- "Export CSV" → RFC4180 compliant, formula injection prevention, group sections preserved
- Both on Annual view and Dashboard

**Search & Filter:**
- Payee search on Transactions page (client-side)
- Account filter pre-selects when opening Add Transaction/Transfer
- Account balance shown below account filter when active
- Schedule filter by category_id from URL params
- Status filter readable from URL on Transactions page
- All category_id URL params URL-encoded via URLSearchParams

**Category Dropdowns:**
- `buildCategoryOptions()` in `lib/categories.ts` — parent → children hierarchy
- "— No category —" option for all transaction types (category optional)
- Alphabetical within each level

---

## Transaction Rules

- **expense/income/refund** — category optional (was required, now nullable)
- **transfer** — no category (category_id = NULL), creates two linked rows
- **pending** — excluded from budget actual spend
- **cleared/reconciled** — count toward actual spend
- Plan actual/pending are **net** per category (`_signed_amount()` in `services/plan.py`): income/refunds
  in an expense category lower its spend; expenses in an income category (own or parent's `is_income`)
  lower its income. Can go negative
- Credit card accounts: expenses increase balance, payments decrease
- Transfer rows: disabled Edit button replaced with AddTransferForm edit mode

---

## Schedule Rules

- `schedule_type`: "regular" (has category) or "transfer" (has from/to accounts)
- `next_occurrence` computed via `get_next_occurrence()` in plan service
- 0-based month arithmetic to avoid off-by-one errors
- "Add now" button pre-populates AddTransactionForm, scrolls to form
- `category_is_income` included in ScheduleResponse for correct income/expense type ("Add now"); it and
  catch-up count a category as income if it or its parent is (`income_category_ids()` in
  `services/categories.py`, shared with the plan)
- Plan includes inactive schedules (past months are history), bounded by
  `effective_end_date()` (`services/plan.py`) = min(`end_date`, `deactivated_on`) when inactive.
  `_set_active()` sets `deactivated_on` = today on active → inactive (toggle, PUT or create)
  and clears it on reactivation. `end_date` is the user's data and is never touched, so
  pause → resume loses nothing. `deactivated_on` is read-only (not in Create/Update);
  inactive schedules return `next_occurrence: null`. Server date (UTC)

---

## Plan View Assembly

planned = schedule amounts + budget amounts per category per month:
1. Schedules: amount × occurrences, grouped by category
2. Budgets: override or default_amount, filtered by group
3. Reallocations: adjustments
4. Actual: cleared+reconciled transactions
5. Pending: pending transactions
6. Group resolution: budget group → schedule group → category group → General

---

## Frontend Libraries

- `lib/formatting.ts` — `fmtCurrency()`, `fmtAmount()` (shared Intl.NumberFormat), `fmtMoney()`, `currencySymbol()`
- `lib/budgetGroups.ts` — `GROUP_ORDER`
- `lib/categories.ts` — `sortCategoriesByName()`, `buildCategoryOptions()`
- `lib/currencies.ts` — `CURRENCIES` dropdown list
- `lib/cashFlow.ts` — `aggregateByCategory()`, `computeClosingBalances()` (Annual view cash flow)
- `lib/planTypes.ts` — `AnnualPlan` / `MonthlyPlan` / `PlanRow` response types
- `lib/categorySource.ts` — `CategorySource`, `describeCategorySource()` (suggested marker tooltip)
- `lib/snapshotComparison.ts` — snapshot types, `comparePlans()`, `compareBalances()`, `balanceTotals()`
- `lib/csvExport.ts` — `escapeCsvCell()`, `buildCsvContent()`, `downloadCsv()`
- `lib/annualPlanCache.ts` — session cache, invalidated on mutations/logout
- `lib/axiosConfig.ts` — 401 handler + JWT auto-refresh (past half the token's life). Both ignore
  responses to a token that has since been replaced or removed
- `lib/installedApp.ts` — `isInstalledApp()`: opened from the home screen icon, not a browser tab
- `lib/api.ts` — `getApiBaseUrl()`
- `lib/wait.ts` — `wait(ms)` (own module so tests can mock delays)
- `lib/csvTemplates.ts` + `lib/csvTemplates/` — bank template registry, `detectTemplate()`
- `lib/csvParsing.ts` — shared parsing for mapping preview + import (must stay identical: feeds dedup hash)
- `lib/dedupHash.ts` — client-side dedup hash, mirrors backend `compute_dedup_hash()`

---

## Important Reminders

- sa.Uuid(as_uuid=True) in all migrations
- NOT NULL columns need server_default in migration
- New tables: `op.execute('ALTER TABLE public.x ENABLE ROW LEVEL SECURITY')` in the
  creating migration (Supabase advisor `rls_disabled_in_public`). The Data API roles
  (anon/authenticated) are locked out by `36f77bf75b7b` + `fe459eb10289` (object grants,
  default privileges and schema USAGE, also revoked from PUBLIC); the app is the owner, so RLS doesn't touch
  it. CI (`backend-tests.yml`) runs `tests/test_migrations_rls.py` against Postgres and
  fails on any table without RLS. Locally:
  `POSTGRES_TEST_URL=postgresql://localhost/tidal_migrations_test pytest tests/test_migrations_rls.py`
  (refuses non-local URLs and databases without "test" in the name: it drops the schema)
- ALLOWED_ORIGINS in Railway: no trailing slash
- Migrations: Supabase **session pooler** (`postgres.<ref>@aws-0-eu-west-1.pooler.supabase.com:5432`);
  the direct `db.*` host is IPv6-only and unreachable from home. App uses pooled :6543
- Run migrations BEFORE merging code that needs them — Railway auto-deploys on merge
- Changing the Supabase DB password → also update `DATABASE_URL` in Railway (then Deploy).
  Check with `GET /api/v1/health/db`
- Logging: `app/logging_config.py` makes `app.*` INFO visible (uvicorn only configures its own loggers)
- `from datetime import date as date_` — Pydantic v2 shadowing
- `group` reserved in PostgreSQL — quote as `"group"` in raw SQL
- Supabase "No rows returned" = UPDATE/DELETE succeeded
- Railway free tier cold starts ~30s
- JWT auto-refresh triggers past half the token's life (`iat`/`exp`): last 15 min of 30, or last 15 days of 30
- Credit card balance: expenses increase, income/payments decrease
- URL-encode category_id params via `new URLSearchParams({ category_id: id })`
- category_id nullable on all transaction types (including expense/income)
- Transfer schedules: require from/to accounts, no category

---

## Known Tech Debt

- Annual view: 12 separate plan API calls (N×12 queries)
- N+1 on list_accounts balance calculation
- sessionStorage for annual cache (in-memory only)
- React Query not wired up
- CSV import refund detection (see `TODO(refunds)` above)
- Annual CSV export writes hardcoded totals, not live `=SUM()` formulas
  (needs a careful exception in `escapeCsvCell()` formula-injection protection)
- Currency consolidation (exchange_rate exists, no conversion logic)
- Bank feeds: steps 2–3 still to do (see Bank Feeds above)
- No unique index on `transactions(account_id, external_id)`: bank sync relies on the row
  lock + Python dedup. An index is stronger but existing rows may break it (investigate first)
- Google OAuth
- Password reset: no domain verified with Resend yet, so emails only reach the Resend
  account owner; no rate limiting on `/forgot-password`
- The 30-day "Keep me signed in" token sits in localStorage, so an XSS bug could steal it.
  An httpOnly cookie would be safer, but needs the API on the same site as the frontend
  (Safari blocks third-party cookies between vercel.app and railway.app)
- Per-schedule actual spend tracking

---

## Running the Project

```bash
# Backend
cd backend && source .venv/bin/activate && uvicorn app.main:app --reload

# Frontend
cd frontend && npm run dev

# Tests
cd backend && python -m pytest tests/ -v
cd frontend && npm run test:run

# Daily bank feed sync, by hand (uses DATABASE_URL — careful which database)
cd backend && python -m app.jobs.sync_bank_feeds

# Production migrations (session pooler — see Important Reminders)
DATABASE_URL='postgresql://postgres.msframaqmymeunoqmtjr:PASSWORD@aws-0-eu-west-1.pooler.supabase.com:5432/postgres' alembic upgrade head

# Refresh demo
cd backend && ./scripts/refresh_demo.sh
```

---

*Last updated: January 2027 — 1244 tests · Live at tidal-vert.vercel.app*
