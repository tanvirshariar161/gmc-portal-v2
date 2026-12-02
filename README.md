# GMCA Tax System · Version 3 prototype

Version 3 starts from version 2 as it is live (https://dbngku-etszb.slsblx.com) and changes three things: a rebuilt GMCA Tax Officer workspace, every amount in US dollars, and the "GMCA Tax System" name beside the logo. It runs entirely in the browser with fictional seeded data. Every external system (NDI, Immigration, Corporate Registry, DK Bank) is simulated.

Versions 1 (`apps/portal`) and 2 (`apps/portal-v2`) are unchanged and can run at the same time.

## Run

```bash
cd apps/portal-v3
npm install
npm run dev        # http://localhost:5176  (version 1 uses 5174, version 2 5175)
npm test           # calculation, currency, permissions, payments, submission
npm run build      # typecheck + production build
```

Data lives in this browser's `localStorage` (`gmca-v3:db`). To return to the seeded state, sign in as the tax administrator and use **Reset data** under *Integration settings*.

## Deploy

Not deployed yet. Version 2's Blocks deployment (`tanvirshariar161/gmc-portal-v2`) stays as it is; version 3 would need its own release repository and Blocks deployment, set up the same way (`Dockerfile` runs the tests, builds and serves `dist` with nginx on port 8080).

## Sample accounts

### Demo mode

Taxpayers see the portal on a fixed day, shown as *Today* beside the overview heading: individual taxpayers on **3 April 2027** (the 2026 return is due 30 April 2027) and corporate tax payers on **3 August 2027** (July 2027 payroll to declare, June unpaid, the 2026 corporate return due 30 November 2027). GMCA staff see the real date. The days are set in `src/services/clock.ts` (`DEMO_DAY`).

Every input is filled in so the demo runs without typing: the sign-in form (Karma Dorji), one-time codes (filled in when the simulated SMS arrives), registration details and passwords, relief claims, new income sources and balance-sheet rows, the corporate return figures, messages, requests, officer adjustments and admin forms. Required document uploads attach a sample file by themselves (shown as *Sample demo document*); remove it to upload a real file. CSV imports have **Use a sample file**.

Sign in with email and password. Every seeded account uses the password `Gmca@2026`; the sign-in page lists the accounts under *Sample accounts* and fills them in for you. Bhutanese citizens then approve the sign-in in the Bhutan NDI app: the page shows a QR code, the simulated wallet scans it after 1.4 seconds and approves 0.7 seconds later. Setting the NDI integration to *no match* or *unavailable* shows the declined and unavailable states. Foreign nationals and corporate tax payers have no NDI identity, so they enter a 6-digit one-time code instead. The SMS is simulated: it appears on the page about a second later (with a *Fill in* link); codes expire after 5 minutes and allow 3 tries. Registering as a citizen or foreign national takes the ID (Citizenship ID, or work permit / passport), date of birth and the mobile number registered with NDI or the Immigration System. All three must match the record, and the one-time code goes to the registered number, so knowing someone's ID and date of birth isn't enough. Only after the code is verified are the details shown, read-only; the taxpayer just sets a password and then signs in with their ID number (or email) and that password. Samples: CID 10000000004, 18 Jun 1996, +975 17 110 004; work permit WP-DEMO-2026-0003, 1 Dec 1984, +975 77 220 003. A company registration ends with a one-time code check on the representative's phone. A password alone never opens a taxpayer's records. To change account, sign out.

| Account | Person | What to show |
|---|---|---|
| Citizen taxpayer | Karma Dorji | Continue the 2026 return: employer income ($5,000 a month: $60,000 for the year, TDS $3,000, net $56,400) and a $10,000 freelance source are filled in, leaving $1,000 to pay. **Pay my tax** opens the simulated DK Bank page (connecting, approve, confirming) and the return is submitted once the bank confirms. Add income with **Sync statement from DK Bank** (simulated: rent and interest, statement attached) or **Bank statement upload**, claim a relief, declare assets, investments (a document per row) and liabilities, review the calculation, submit, open the Acknowledgement Certificate. In Tax history, open the 2025 return read-only with its certificate, Notice of Assessment and payment receipt. |
| Foreign taxpayer | Anika Rao | Signs in with a one-time code. Happy path: nothing filed yet. Start the 2026 return: employer pay (₹1,000,000 a month: $120,000 for the year, TDS $6,000, net $112,800) and TDS are filled in, with no additional income or assets step for foreign nationals. Review, then **Pay my tax** ($2,900) through DK Bank and the return is submitted. |
| Corporate Tax Payer | Pema Wangchuk | Signs in with a one-time code. Start the July 2027 declaration, change an employee's pay currency or import pay from a CSV saved in Excel (download the template, edit, upload, review, apply). See the total split by pay currency, then either submit and pay through DK Bank, or say you've already paid in DK Bank and upload the receipt. Pay June 2027 (still outstanding). Add a foreign employee (the form is filled in with Priya Sharma, WP-DEMO-2027-0005, verified by the simulated Immigration System). File the 2026 corporate return (due 30 November 2027; sample figures of $1,000,000 chargeable profit, one asset and one investment with its certificate attached are filled in) and see the recorded 5% incentive applied: $50,000 tax. |
| GMCA Tax Officer | Ugyen Tshering | Covers Gelephu Green Energy (Kinley Wangmo covers Mindful Valley Hospitality). **My work** opens on one case for the demo's happy path: Kezang Choden's 2026 return, assigned and not started ($30,000 chargeable, $1,000 tax, paid with the return). Sonam Choden, Chimi Dema and Tashi Namgay are already assessed as filed. Beside it: his own to-dos (add, tick, link to a case), private notes and unread messages; a four-step guide explains checking versus assessing. **A case** shows three steps. *1 Check the return*: a checking list where the platform ticks what it can verify (identity, completeness, employer TDS declarations, the recalculated tax) and the officer confirms the rest, marks each document, notes issues, or **Asks the taxpayer** for documents with a due date (s.64). *2 Make the assessment*: accept the return as filed, or assess with adjustments to chargeable income or the TDS credit (s.72(2)); the tax is recalculated and the notice preview shows return against assessment, the payment date (one month, s.85) and the objection date (s.76(3)). *3 Notice issued*. Try Kezang: start checking, accept each document and confirm each check, finish checking, accept the return as filed and issue the notice. Each case has internal notes, messages with a colleague and with the taxpayer, a "remind me" to-do and its history. **Follow-ups** lists every request by due date with late ones first; send a reminder or give more time. **Messages** holds conversations with colleagues and taxpayers; taxpayers never see officer conversations. |
| Taxpayer answering GMCA | Sonam Choden | Signs in with Bhutan NDI. Answers requests with a message and documents, and replies to her officer under *Messages* (*Conversations with GMCA*). The Notice of Assessment states the payment date and her right to object. |
| GMCA Tax Administrator | Deki Pelden | Set tax rules for any financial year (*Add financial year*, type a year such as 2030, edit, publish), edit reliefs and taxpayer classes, record or revoke an incentive, add an exchange rate, switch integrations to *no match / unavailable / always fail*, read the audit log. *Officer assignments*: assign a tax officer to each organization (one officer can cover several); open unassigned cases move with it. Organizations come from company registration or from **Import CSV** (download the template; rows with problems are listed and left out; an optional tax officer email assigns the officer). The first representative who registers with an imported UEN takes the organization over. Every rule page (tax configuration, classification, reliefs, incentives, currencies) has **Download Workbook Template**: the rules, including unpublished edits, applied to a demo taxpayer and company with live formulas, so changing a yellow cell shows the effect. No access to users and roles. |
| GMCA System Admin | Tandin Wangdi | Two modules only. *Users*: the account table, with **Create user** opening a form for name, email, role and job title; change staff roles, deactivate accounts. *Roles*: the role table and the permissions each role has. The platform keeps at least one active system admin and one active tax administrator. |

Seeded records for registration: citizen CID `10000000004`, date of birth 18 Jun 1996, mobile +975 17 110 004; work permit `WP-DEMO-2026-0003` (1 Dec 1984, +975 77 220 003) or passport `DEMO-TH-5521` (25 Mar 1993, +975 77 220 004); company `GMC-UEN-2026-0003`; sole proprietorship `GMC-SP-2026-0004`.

## Architecture

```
src/
  domain/        types (shared model), store (versioned localStorage DB + audit/notify),
                 permissions (role + record-level checks), seed (built by running the real services)
  services/      calc (tax engine), currency, integrations (adapter interfaces + seeded providers),
                 individual, employer (directory, monthly TDS, corporate), assessment, payments,
                 documents, registration, admin
  features/      auth, individual, employer, gmca (tax officer), admin, shared (payments, documents,
                 certificates, messages, information requests)
  shared/gmc/    design-system components carried over from version 1
```

- **Services own the rules.** Every write goes through a service op `(db, actor, …)` inside `transact`. The op checks permissions, validates input and writes audit entries. A failed op leaves the stored state untouched. Pages never compute tax or convert currency themselves.
- **Integration boundary.** `IdentityVerificationProvider`, `ImmigrationVerificationProvider`, `CompanyRegistryProvider` and `PaymentProvider` have seeded implementations only. Real adapters can replace them without changes to the UI.
- **Reproducible calculations.** Each return or declaration stores a calculation snapshot with the rule set version it used. Publishing new rules creates a new version, and submitted snapshots keep the version they were filed with.
- **Separate statuses.** Submission (draft/submitted), assessment (not assigned to completed), payment (unpaid, pending, partially paid, paid, failed) and document review are each tracked on their own.
- **Checking, then assessing.** `services/checklist.ts` builds each return's checking list from records already on the platform; items needing judgement wait for the officer. `services/assessment.ts` runs the two stages: checking (with information requests, reminders and responses) ends in `CHECKED`; only then can the officer add adjustments (to chargeable income or the TDS credit) and issue the notice. The tax is recalculated with the rule set the return was filed under. A calculation never becomes an assessment on its own, and the taxpayer's declaration is never edited.
- **Officer workspace.** `services/officerWork.ts` works out each case's stage and next step, so the work list needs no upkeep; officers' own to-dos and private notes live beside it. `services/chat.ts` holds conversations: officer-only (STAFF) or with a taxpayer (TAXPAYER); a taxpayer can see and reply only in their own.
- **Persistence.** Storage is replaceable: swap `domain/store.ts` for an API client to move to a server (NestJS/PostgreSQL per `PRODUCT.md`, or SELISE Blocks as in version 1).

Long guidance under a page or section heading sits behind an info icon before the heading; short guidance stays visible.

## Rules from GMCA sources

- **Individual bands** follow the GMC Income Tax Act 2025 (US$ 10,000 / 30,000 / 60,000 / 100,000 / 200,000 / 500,000 at 0% to 15%), in US dollars as below. These are the values version 1 recorded from the Act; verify them against the Act text.
- **Monthly TDS** follows GMCA's TDS note. The rate applies to the whole month's pay, and each bracket includes its upper limit (US$ 1,000 / 3,000 / 25,000, in US dollars as below).
- **Amounts in US dollars.** The GMC Income Tax Act 2025 (s.62A) denominates tax computations in US dollars, so the reporting currency is USD. Act bands: 0% to $10,000, 5% to $30,000, 7% to $60,000, 9% to $100,000, 11% to $200,000, 13% to $500,000, then 15%; monthly TDS 0% up to $1,000, 2% up to $3,000, 5% up to $25,000, then 10%. Pay in other currencies converts at round demo rates (Nu 100 = $1, ₹100 = $1, S$1 = $0.75, ฿100 = $3, €1 = $1.20). GMCA's TDS note converts at US$1 = Nu 96.35; add that rate under Currencies to use it.
- **Filing deadline.** YA returns (income year + 1) are due 30 April. The date is configurable under Tax configuration and shown as "days left" on the taxpayer overview.
- **Rules per financial year.** Each rule set has the year it applies from; it applies until a later year has its own. Publishing for a year with no rules of its own creates that year's first version (for example `FY2028.1`).

## Demo assumptions (not GMCA rules)

All of these are configurable by the tax administrator.

- **Easy numbers.** Rates are round US dollars per unit: Nu 100 = $1, ₹100 = $1, S$1 = $0.75, ฿100 = $3, €1 = $1.20, A$1 = $0.60. Salaries are round too ($5,000, $20,000, ₹1,000,000) and mostly sit in the 5% TDS band, so TDS, the 1% health contribution, net pay, monthly totals and the tax due all come out round. Whole amounts show without decimals.
- **Assets and liabilities.** Citizens and companies list what they owned and owed on 31 December, using the asset and liability types in the tax item catalogue. Investments are asset types marked as investments. The figures are declared for information and don't change the tax.
- **Payment evidence.** A declaration paid in DK Bank before submitting counts as paid at once; GMCA verifies the uploaded receipt later.

- Reporting currency USD, shown with a $ sign; ngultrum shows as "Nu" and other currencies their ISO code. Illustrative exchange rates for BTN, INR, SGD, THB, EUR and AUD. GBP has no rate, to show the *conversion pending* state. Conversion uses the rate in force at the end of the income or payroll period. Rounding is half-up to the cent.
- Health contribution is 1% for all employees. No social security (clean wage policy).
- Rates come from **taxpayer classes** (Admin → Tax classification). Individuals match on citizenship and GMCA-recorded residency; businesses on entity type. The first enabled match applies, and every taxpayer must resolve before a rule set can be published. Seeded: non-resident 0% flat, resident and not-determined on the Act bands, company and sole proprietorship 15% flat. A "non-citizen 0% to 2030" class (from secondary sources) is seeded switched off. Nationality alone never changes the treatment unless GMCA turns that class on.
- The approved incentive for Gelephu Green Energy is 5%; incentives override the class rate.
- The **tax item catalogue** classifies income (taxable, exempt, final withholding; GMC or foreign source), expenses (deductible, partly, not, capitalised), assets (capital allowance with rate and method, full write-off, none) and liabilities (deductible when paid, interest deductible with optional EBITDA limit, no effect). Individual income items are the categories on the return. Expense, asset and liability items are configuration only until the corporate return gets schedules.
- Relief limits and evidence examples are illustrative. Carry-forward of excess TDS is *not configured*.
- Financial year equals the calendar year. The information-request response period defaults to 14 days (the Act asks for a reasonable time, s.64; GMCA to confirm). No penalties or interest.
- History before FY2026 is demonstration data. It does not imply legacy migration.

## Open questions for GMCA

Individual: tax bands and formula, financial year and deadlines, income categories and taxable/exempt treatment, residency definition, reliefs (limits, evidence, approval), TDS reconciliation and carry-forward, amendments.
Employer: monthly deadline, taxable remuneration definition, TDS formula, health contribution rate and scope, joiners, leavers and partial months.
Currency: reporting currency, rate source, conversion date rule, rounding, corrections.
Corporate: schedules, allowable expenses and adjustments, deadlines, incentive effective-date handling.
Assessment and payments: officer assignment and permission matrix, service levels, penalties, interest and refunds, DK Bank API and reconciliation, official notice and certificate formats, document retention.
Platform: branding, SSO, hosting (on-premises in Bhutan, TashiCell Gelephu preferred), email and SMS, KPIs and export formats.

## Known limits of the prototype

- Single-browser storage. There is no server, so data isn't shared between people or devices.
- Uploads over 400 KB keep their metadata only, so browser storage doesn't fill up. Seeded documents have no file content.
- "Download (PDF)" uses the browser's print dialog.
- Sign-in is local to this browser: one sample password for every account and a simulated NDI wallet. A real deployment uses the GMC identity service and a live NDI verifier.
- Dev-only shortcut: `?demo-as=<userId>` signs in on the dev server (for screenshots and automated checks). It skips the NDI step and is disabled in production builds.
