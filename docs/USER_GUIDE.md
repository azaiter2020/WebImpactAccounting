# Using Impact ERP

For the people who work in the system every day. Names in **bold** are what you see on the screen.
Setting up the server is a separate guide: [SERVER_SETUP.md](SERVER_SETUP.md).

- [Finding your way](#finding-your-way)
- [Who does what](#who-does-what)
- [Setting up a company](#setting-up-a-company)
- [Starting balances](#starting-balances)
- [Selling](#selling)
- [Buying](#buying)
- [Stock](#stock)
- [Bank](#bank)
- [Journals](#journals)
- [Payroll and fixed assets](#payroll-and-fixed-assets)
- [Closing the month](#closing-the-month)
- [Correcting a mistake](#correcting-a-mistake)
- [When something is refused](#when-something-is-refused)

## Finding your way

- Sign in with your email and password. If you have more than one company, choose where to work.
- The menu shows only the screens your role may open. **Search screens…** finds a screen by name.
- **العربية** switches the screens to Arabic; **English** switches back.
- **Two-step sign-in**, in the menu under your name, adds a security key or an authenticator app. Turn it
  on if you post, approve or pay. Keep the recovery codes somewhere safe.
- **Approvals** lists what is waiting for you.

## Who does what

One person prepares and another approves. The system refuses to let you post an invoice or approve a
journal that you prepared yourself, even if your role allows both. So a company needs **at least two
people**.

| Role | Main work |
|---|---|
| **Administrator** | Everything in the company, including users and settings |
| **Finance director** | Posts customer and supplier invoices, approves journals and requisitions, closes periods |
| **Chief accountant** | Approves journals, runs depreciation, posts stock counts, works through the close checklist |
| **Accountant** | Prepares journals, and posts them once approved |
| **AR clerk** | Customers, customer invoices, receipts |
| **AP clerk** | Suppliers, supplier invoices, payments |
| **Cashier** | Receipts, cash accounts and transfers, bank reconciliation, releasing payment runs |
| **Sales officer** | Customers, quotations, price lists, sales orders |
| **Procurement officer** | Suppliers, requisitions, purchase orders |
| **Warehouse operator** | Items, goods in and out, stock counts, requisitions |
| **Production manager** | Production orders, requisitions |
| **Payroll officer** | Employees, preparing payroll runs |
| **Executive** | Reads the reports, approves requisitions |
| **Auditor** | Reads everything, changes nothing |

A person can have more than one role. Outside auditors are added under **External auditors**, with an end
date.

## Setting up a company

The administrator does this once, in this order.

1. **Legal entities**: add the company, with its base currency. Every report is in that currency, so be
   sure before you start.
2. **Fiscal years**: create the year. Its periods come with it.
3. **Chart of accounts**: start from a template or load your own, then adjust it. The Lebanese chart is a
   draft: have your accountant confirm it first.
4. **Currencies** and **Exchange rates**: choose the currencies you trade in and record their rates. You can
   record a rate either way round, for example 1 USD = 89,500 LBP.
5. **Tax codes**: add the taxes you charge and withhold.
6. **Document numbering**: say how invoices, orders and receipts are numbered.
7. **Cash**: add each bank and cash account.
8. **Users**: add people and give them roles. Each gets an email to choose a password.
9. **Customers**, **Suppliers** and **Inventory**: add your customers, suppliers, items and warehouses.

## Starting balances

Use **Opening balances** to bring in what the company has on the day it starts. You need two people.

1. Choose the **Opening date**, usually the last day before you start, and the **Clearing account**. New
   companies on the Lebanese chart have account 471 for this. Use the same account every time.
2. Load one CSV file for each kind: **Unpaid customer invoices**, **Unpaid supplier invoices**, **Stock** and
   **Fixed assets**. The screen lists the columns and offers a sample file.
3. Fix any problems it shows, then choose **Save for posting**.
4. Someone else opens the file, checks it and chooses **Post**.
5. Enter the other balances (bank, loans, capital) as a journal against the same clearing account.

When everything is posted, **Left on the clearing account** says **Zero: everything is in**.

Two limits to know before you start:

- Customers with a credit balance and suppliers with a debit balance cannot be loaded. Leave them out and
  ask your accountant how to enter them.
- A posted file cannot be undone in one step. Check it carefully before posting.

## Selling

1. **Quotations** (optional): prepare an offer. When the customer agrees, choose
   **Customer accepted: make the sales order**.
2. **Sales orders**: record what the customer ordered. An order posts nothing to the ledger.
3. Deliver: the warehouse records an **Issue** against the order in **Inventory**.
4. **Invoice this order** on the order makes a draft invoice. For a sale with no order, use **New invoice**
   under **Customer invoices**.
5. Someone else opens the draft and chooses **Post the invoice**. Only then does the customer owe it.
6. **Receipts**: when the customer pays, choose **New receipt**, enter the amount, and say how much goes to
   each invoice (**Allocate oldest first** fills this in for you). Then **Record and post**. It posts at once, with no second
   person.

A customer on sales hold gets no deliveries. An invoice above the customer's credit limit needs someone
allowed to override the limit.

**Receivables ageing** shows who is late, and **Payment reminders** prints the letters.

## Buying

1. **Requisitions** (optional): ask for what you need and choose **Submit for approval**. Once approved, the
   buyer chooses **Make purchase order**.
2. **Purchase orders**: record what you order.
3. Receive: the warehouse records a **Receipt** against the order in **Inventory**.
4. **Supplier invoices**: enter the invoice and match its lines to the goods received. Attach the supplier's
   copy.
5. Someone else opens the draft and chooses **Post the invoice**.
6. Pay, in one of two ways:
   - **Payments** pays one supplier. It posts at once.
   - **Payment runs** pays many together. One person lists the invoices; another chooses
     **Release payments**.

Money that staff spend goes through **Expense claims** and **Employee advances**.

## Stock

Everything is under **Inventory**, with **Record movement**.

| To record | Choose |
|---|---|
| Goods arriving | **Receipt** |
| Goods leaving, to a customer or for your own use | **Issue** |
| Moving between warehouses | **Transfer** |
| A customer bringing goods back | **Customer return**, then credit the invoice |
| Sending goods back | **Return to supplier** |
| Damage, loss or a correction | **Adjustment** |

Stock is valued at its average cost. For a full count, the warehouse enters what it counted and an
accountant posts the differences.

## Bank

Under **Bank reconciliation**, choose **Enter a statement** for each statement the bank sends. Then, for each
line:

- **Match** it to the receipt, payment or transfer in the books, or
- **Book it** if the books don't have it yet, such as bank charges or interest.

What is left on either side is what you and the bank disagree on. Attach the bank's copy.

## Journals

Use a journal for what no other screen covers, such as accruals and corrections.

1. **New journal**: enter the lines. Debits must equal credits.
2. **Save as draft**, attach the evidence, then **Submit for approval**.
3. Someone else chooses **Approve**, or **Send back** with a reason.
4. **Post**. A journal changes the books only once it is posted.

For an entry that repeats, use **Recurring journals**. For a cost paid in advance, use
**Prepayments & deferrals**. For an accrual, set **Reverses itself on** and the system reverses it that day.

## Payroll and fixed assets

Both are under **Assets, payroll & projects**.

- **Payroll:** set up each employee's salary and pay items once. Each month choose **New payroll run**, check
  each person's pay, then **Submit for approval**. Someone else chooses **Approve and post**. The Lebanese
  payroll rules come from public sources, so have a payroll specialist confirm them before the first real run.
- **Fixed assets:** an administrator adds the assets; the chief accountant then uses **Run depreciation** once a month. A posted run cannot be changed.

## Closing the month

Open **Periods** and choose **Checklist** for the month. Work down the list; each step says what is missing
and links to the screen that fixes it:

1. **Subledger reconciliation**
2. **Bank reconciliation**
3. **Inventory valuation and counts**
4. **Depreciation run**
5. **FX revaluation**, if you hold foreign currency. It drafts a journal that must be approved and posted.
6. **Accruals and deferrals**
7. **Tax review and provision**
8. **Trial balance review**
9. **Financial statement preview**

Then choose **Close** on the period. First post every journal that belongs in it, because none can be posted
in it once it is closed.

A closed period can be reopened with **Request reopening**, a reason and someone's approval. A period you
**Lock** is much harder to open: it needs the external auditor's approval too.

The reports are under **Reports**: **Trial balance**, **Balance sheet**, **Profit and loss**, **Cash flow** and
others. You can print them or save them as PDF.

## Correcting a mistake

A draft can be changed, and a draft invoice can be deleted. What is posted stays on the record, so you correct it with a second
document:

| What is wrong | What to do |
|---|---|
| A posted invoice | Open it and choose **Credit this invoice**, then enter it again if needed |
| A posted journal | Open it and choose **Reverse**; the reversal needs approval too |
| A stock quantity | Record an **Adjustment** |
| Someone's password | The administrator chooses **Reset password** under **Users** |

## When something is refused

- **You prepared it yourself.** Ask someone else to post or approve it.
- **The period is closed or not open.** Check the date, or ask for the period to be opened.
- **There is no exchange rate.** Record one under **Exchange rates** for that date or earlier.
- **A screen is missing from your menu.** Your role doesn't include it. Ask your administrator.
- **"Part of this screen could not be loaded".** Choose **Try again**. If it continues, tell your administrator.

**Audit trail** shows who changed what, and when.
