# Impact Accounting System: progress

Where the application stands, what was decided on the way, and what is left. Updated 2027-01-01.
Older detail per task is in [the task register](phase-1/02_TASK_REGISTER.md).

## Status in short

Every screen in the menu works, in English and Arabic, in light and dark, on a desktop and on a phone. What is left needs
a person or a company outside the code: a pilot company, professional review of the Lebanese rules, a server, and a few product
decisions.

## Completed in the last round

| Work | Pull request |
|---|---|
| Testing a webhook always answers with how the address replied | #38 |
| The overview says when the fiscal calendar has run out, with a link to add the next year; the refusals say where to fix it | #37 |
| Customer relations, first version: leads, opportunities, calls and follow-ups, linked to customers and quotations | #36 |
| Automatic numbering of documents and records, set under Document numbering | #34 |
| Dark theme, chosen in the menu under the user's name or on the sign-in page; documents stay on white paper | #29 |
| Wide tables no longer widen the whole page on a phone (14 screens) | #29 |
| Darker grey text on print pages; row headings on payslip totals; two labels still English in Arabic | #29 |
| Total units and units used, for assets depreciated by units of production | #30 |
| Consolidation screen: forms that queued jobs nothing could run are replaced by links to the working screens | #30 |
| Asset movement schedule refreshes after an asset changes | #30 |
| Pilot company setup workbook, steps and training plan, English and Arabic | #26, #27, #28 |

Before that: the ledger, receivables, payables, cash and bank, inventory, manufacturing, assets, payroll, projects, budgets,
reports, period close, audit trail, users and roles, and opening balances. See the task register.

## Decisions taken without asking

| Decision | Reason |
|---|---|
| The next fiscal year is not created automatically | Its dates and periods are the company's to confirm; the overview asks for it instead |
| Leads and opportunities are marked lost, never deleted | The history stays, as it does elsewhere in the application |
| A lead must become a customer before it gets a quotation | Quotations are made to customers, with a currency and terms |
| Winning an opportunity does not make a sales order | Accepting the quotation already does, with its lines and prices |
| Follow-up reminders are in the app only, each morning | No new email goes out without being asked for |
| Customer relations is switched on and off with receivables | It works on customers and quotations |
| Light stays the default theme; the browser's own dark setting is not followed | Nobody's screen changes unless they choose it |
| The theme is kept in a cookie per browser, not on the account | No database change needed |
| Printing is always light | Ink, and documents that go to customers |
| Units used can be recorded only in open periods not depreciated yet | The API already refuses the others |
| The generic import and export queue has no screen | No importer or exporter exists behind it; each list has its own that works |
| Lines in the task register still marked `IN_PROGRESS` were left so | Closing them needs the sign-off the register asks for |

## Issues found and resolved

All were found by opening every page signed in, on a disposable copy of the development data, and pressing every button.

- Testing a webhook could say "Make a signing secret for it first" when it had one, if the background sender picked the test up first. An automatic check failed once because of it.
- On 1 January, with no 2027 year added, the overview still called December "Current period" and nothing said why documents were refused.
- The line under the overview's greeting ended in a stray dot for people who cannot see reports.
- An asset depreciated by units of production could not be registered or depreciated from the screens.
- Import and export on the Consolidation screen accepted a job and then always failed.
- On a phone, 14 screens scrolled sideways as a whole.
- "Unclosed earnings" on the equity statement, and the month on the overview, were English in Arabic.

## Tests

Run on 2027-01-01, on the code of this document's pull request.

| Check | Result |
|---|---|
| API tests, against PostgreSQL 17 and Redis | 1,682 passed; the load test is off by default |
| Web unit tests | 1,042 passed |
| Browser tests, English and Arabic, light and dark | 273 passed |
| Lint, types, architecture boundaries, web-to-API addresses, licences, scripts | Passed |
| Production builds of the API and the web app | Passed |
| Every page opened signed in as administrator, in light on a desktop and in dark and Arabic on a phone; the customer pages also as sales officer | No error, no sideways scrolling, no pale text |
| Every button pressed as administrator (384) and as chief accountant (286), before customer relations was added | No crash; refusals were all correct rules |
| Buttons pressed on customer relations, journals, overview and fiscal years as administrator (92), and on the sales screens as sales officer (67) | No crash; refusals were all correct rules |

Not tested: a real server with a real domain, mailbox and backups; many people at once; a screen reader used by a person who
relies on one. The Arabic wording has not been read by an Arabic-speaking accountant.

## Remaining, and what each needs

| Item | Needs |
|---|---|
| Consolidated figures for a group (G-28) | Decisions: translation rates for members in other currencies, mapping between charts, partly owned companies |
| Posting rules for documents (T-038, T-039) | A decision that they are wanted: documents post correctly today from the accounts set on customers, suppliers, items and categories |
| Emergency access for platform operators (T-031) | A decision, since it changes who can see a company's data |
| Lot and expiry tracking | The pilot company's answer; a database change |
| Point-in-time database recovery (T-045) | A server; nightly backups with a tested restore exist |
| Lebanese tax, payroll and labour rules | Review by a Lebanese accountant and a payroll specialist; they come from public sources and are marked unreviewed |
| Going live | A pilot company, a server with a domain, a mailbox and off-server backups |

## Assumptions to review

- Lebanese rates and forms follow the public sources listed in [the sources document](lebanon/LEBANON_RULES_PUBLIC_SOURCES.md).
- Total units are whatever the company counts (kilometres, hours, pieces); the application stores the number, not its unit.
- The product is called Impact Accounting System (IAS), decided on 2027-01-01. On screens the full name is used, because IAS also stands for the International Accounting Standards the reports follow. Names inside the system (database, containers, packages) keep `impact-erp`.
