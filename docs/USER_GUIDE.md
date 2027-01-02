# Using Impact Accounting System (IAS)

[العربية](USER_GUIDE.ar.md)

For the people who work in the system every day. Names in **bold** are what you see on the screen.
Setting up the server is a separate guide: [SERVER_SETUP.md](SERVER_SETUP.md).

- [Finding your way](#finding-your-way)
- [Who does what](#who-does-what)
- [Setting up a company](#setting-up-a-company)
- [Starting balances](#starting-balances)
- [Leads and follow-ups](#leads-and-follow-ups)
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
- **Settings**, at the end of the menu, shows every setting you may open as an icon: company, currencies and taxes,
  people and access, records, and your own account. **View by** shows them by category, as extra large, large or
  small icons, or as a list with details.
- **العربية** switches the screens to Arabic; **English** switches back.
- **Dark theme**, in the menu under your name, turns the screens dark; **Light theme** turns them back.
  Printed documents stay on white paper.
- **Two-step sign-in**, in the menu under your name, adds a security key or an authenticator app. Turn it
  on if you post, approve or pay. Keep the recovery codes somewhere safe.
- **Approvals** lists what is waiting for you: journals, invoices, requisitions, payment runs and more.
- Each browser tab signs in on its own. If a new tab says **Sign in to use this screen**, sign in there too.
- Opening, adding or changing something happens in a window over the page. Close it with the cross or Esc, or
  **Cancel** in a form. You are then back where you were. The cross and Esc ask first if you have typed anything.
- The number of a journal, on any screen, opens the journal in a window over that screen. **Open in Journals** takes
  you to it on the journals screen, where it is approved, posted or reversed.
- Buttons that post, approve or pay ask you to confirm before anything happens.

## Who does what

One person prepares and another approves. The system refuses to let you post an invoice or approve a
journal that you prepared yourself, even if your role allows both. So a company needs **at least two
people**.

| Role | Main work |
|---|---|
| **Tenant administration** | Everything in the company, including users and settings |
| **Finance director/controller** | Posts customer and supplier invoices, approves journals, requisitions and payroll, puts customers and suppliers on hold, closes periods |
| **Chief accountant** | Approves journals and payroll, pays the salaries, puts customers and suppliers on hold, runs depreciation, posts stock counts, works through the close checklist |
| **General accountant** | Prepares journals, and posts them once approved |
| **AR clerk** | Customers, customer invoices, receipts |
| **AP clerk** | Suppliers, supplier invoices, payments |
| **Cashier/treasury** | Receipts, cash accounts and transfers, bank reconciliation, releasing payment runs, paying back expense claims |
| **Sales officer** | Leads, opportunities and follow-ups, customers, quotations, price lists, sales orders |
| **Procurement officer** | Suppliers, requisitions, purchase orders |
| **Warehouse operator** | Items, goods in and out, stock counts, requisitions |
| **Production manager** | Production orders, requisitions |
| **Payroll officer** | Employees, preparing payroll runs |
| **Executive** | Reads the reports, approves requisitions |
| **Auditor/read-only** | Reads everything, changes nothing |

This guide calls the person with **Tenant administration** the administrator. A person can have more than one role. Outside auditors are added under **External auditors**, with an end
date.

If no ready-made role fits, the administrator makes one under **Roles and permissions**:

1. Choose **New role**, or **Copy** next to the role that is closest, and give it a name.
2. Open each part of the product and choose **None**, **See only** or **Everything**, or tick the permissions one by one.
   Ticking an action also ticks seeing the records it works on.
3. Decide on the sensitive fields. Each has its own permission: what stock costs, customers' credit limits, suppliers' bank
   details, what employees are paid, and employees' social security numbers and bank accounts. Seeing and changing are
   separate. Stock costs can only be hidden or shown.
4. Choose **Save role**, then give the role to people under **Users**.

A change to a role applies at once to everyone who holds it. Ready-made roles cannot be changed. Someone who may read
journals and the ledger still sees the amounts posted there, whatever fields are hidden elsewhere.

## Setting up a company

The administrator does this once, in this order.

1. **Legal entities**: add the company, with its base currency. Every report is in that currency, so be
   sure before you start.
2. **Fiscal years**: create the year. Its periods come with it, but closed to posting: under **Periods**, choose
   **Open** for the month you start in and for the month of your opening balances.
3. **Chart of accounts**: start from a template or load your own, then adjust it. The Lebanese chart is a
   draft: have your accountant confirm it first.
4. **Currencies** and **Exchange rates**: choose the currencies you trade in and record their rates. You can
   record a rate either way round, for example 1 USD = 89,500 LBP. Record a **Closing** rate for each month end,
   and tick **An official published rate** if it is one: revaluation accepts only official rates unless your policy
   says otherwise.
5. **Tax codes**: add the taxes you charge and withhold. Then under **Default accounts**, choose **Change** and set the sales,
   purchase and tax accounts, the tax codes, and the inventory and cost of sales accounts. Invoices fill them in by themselves.
6. **Document numbering**: any number or code left empty is filled in when you save: items, projects, invoices,
   orders and the rest. Choose **Edit** on a line to set its prefix, whether its numbers restart every fiscal year
   or every month, and the number they start with. **Restart all documents** sets them all at once. The date of the
   document decides the year or month it is numbered in. To type the numbers yourself, choose **Edit**, then
   **Stop numbering automatically**.
7. **Cash**: add each bank and cash account.
8. **Users**: add people and give them roles. Leave the password empty and they get an email to choose their own.
9. **Customers** and **Suppliers**: add them, each with its account in the chart.
10. **Inventory**: choose **Set the accounts**, then add warehouses and items. A new
    stock item takes the inventory and cost of sales accounts from **Default accounts**. To give an item its own sales, purchase or tax
    account or tax code, choose **Accounts** on its line.
11. **Fixed assets**: add the asset categories. **Payroll**: choose **Set the accounts** and add the pay items.
12. **FX revaluation**, if you trade in a foreign currency: choose **Set the accounts** and
    **Record the approved policy**.

## Starting balances

Use **Opening balances** to bring in what the company has on the day it starts. You need two people.

1. Choose **Load a file**. Set the **Opening date**, usually the last day before you start, and the **Clearing account**. New
   companies on the Lebanese chart have account 471 for this. Use the same account every time.
2. Load one CSV file for each kind: **Unpaid customer invoices**, **Unpaid supplier invoices**, **Stock** and
   **Fixed assets**. The screen lists the columns and offers a sample file.
3. Fix any problems it shows, then choose **Save for posting**.
4. Someone else opens the file, checks it and chooses **Post**.
5. Enter the other balances (bank, loans, capital) as a journal against the same clearing account.

When everything is posted, **Left on the clearing account** says **Zero: everything is in**.

A customer who paid in advance or paid too much goes in the same file as the invoices, on a row of its own with a
negative amount, such as -300. Give it a number and the date of the payment. Do the same for money you paid a supplier
in advance. After posting you find it under **Receipts** or **Payments**, with the amount on account. You can then use
it on an invoice or refund it.

A posted file cannot be undone in one step. Check it carefully before posting.

## Leads and follow-ups

For people who might buy from you, before there is anything to invoice. Nothing here posts to the ledger.

1. **Leads**: choose **New lead** for a company or person who is not a customer yet.
2. Open the lead and use **Record a call or note** for what was said, and **Plan a follow-up** for what to do
   next. Whoever it is given to is reminded in the app on the morning it is due.
3. **New opportunity** records what they might buy, its expected value and its stage. **Opportunities** adds up
   the open ones by stage.
4. When it is time for a quotation, choose **Make a customer** on the lead: a new customer, or one you have
   already. The opportunities and the history go with it. After that the lead itself can't be changed.
5. On the opportunity, **New quotation** starts one for that customer. Quotations made before can be added too.
6. Choose **Change** and set the stage to **Won** or **Lost**. A lost one needs the reason. Winning an opportunity
   does not make an order: accept the quotation for that.

**Follow-ups** lists what is still to do. It starts with your own; untick **Only mine** to see everyone's.
Calls and follow-ups with a customer open from the customer's line under **Customers**.

Leads and opportunities are never deleted: mark them lost. A lost one can be opened again by changing its stage.
The administrator and the sales officer make changes; the finance director, executives and auditors can read.

## Selling

1. **Quotations** (optional): prepare an offer. When the customer agrees, choose
   **Customer accepted: make the sales order**.
2. **Sales orders**: record what the customer ordered. An order posts nothing to the ledger.
3. Deliver: the warehouse records an **Issue** against the order in **Inventory**.
4. **Invoice this order** on the order makes a draft invoice. For a sale with no order, use **New invoice**
   under **Customer invoices**. See "Goods on an invoice" below for selling goods that way.
5. Someone else opens the draft and chooses **Post the invoice**. Only then does the customer owe it.
   For an invoice in another currency, choose **Use it** beside the recorded rate, or type the agreed one.
6. **Receipts**: when the customer pays, choose **New receipt**, enter the amount, and say how much goes to
   each invoice (**Allocate oldest first** fills this in for you). Then **Record and post**. It posts at once, with no second
   person.

A customer on sales hold gets no new orders, deliveries or posted invoices. The finance director or chief
accountant puts the hold on, or lifts it, from the customer's line under **Customers**. An invoice above the customer's credit limit needs someone
allowed to override the limit.

**Receivables ageing** shows who is late, and **Payment reminders** prints the letters.

## Buying

1. **Requisitions** (optional): ask for what you need and choose **Submit for approval**. Once approved, the
   buyer chooses **Make purchase order**. Requisitions waiting for you are also under **Approvals**.
2. **Purchase orders**: record what you order.
3. Receive: the warehouse records a **Receipt** against the order in **Inventory**.
4. **Supplier invoices**: enter the invoice and match its lines to the goods received. For goods nobody recorded
   as received, see "Goods on an invoice" below. Attach the supplier's copy.
5. Someone else opens the draft and chooses **Post the invoice**.
6. Pay, in one of two ways:
   - **Payments** pays one supplier. It posts at once.
   - **Payment runs** pays many together. One person lists the invoices; another chooses
     **Release payments**.

Money that staff spend goes through **Expense claims** and **Employee advances**. Someone else approves a claim,
then the cashier chooses **Pay back**.

## Goods on an invoice

A line of a customer or supplier invoice can name an item: finished goods, raw materials, other stock items or
services. One invoice can mix them.

1. Choose the **Item** on the line. Its account and tax code fill in: the item's own, or the company's from
   **Default accounts**. You can still choose others. For a stock item, a warehouse list appears under it, with the quantity in each.
   If you have only one warehouse, it is already chosen.
2. On a customer invoice, choose the warehouse the goods leave from. On a supplier invoice, choose the one they go into.
3. When someone else posts the invoice, the goods move and their cost is recorded. Nothing moves while it is a draft.

Choose **Delivered separately** or **Received separately** when the warehouse records the movement in **Inventory**.
Never do both, or the goods are counted twice. An invoice made from a sales order, or matched to goods received, moves
no goods.

An invoice cannot be posted if the warehouse holds less than it sells. When a customer brings goods back, record a
**Customer return** against the invoice line, then credit the invoice.

## Stock

Everything else is under **Inventory**, with **Record movement**.

| To record | Choose |
|---|---|
| Goods arriving | **Receipt** |
| Goods leaving, to a customer or for your own use | **Issue** |
| Moving between warehouses | **Transfer** |
| A customer bringing goods back | **Customer return**, then credit the invoice |
| Sending goods back | **Return to supplier** |
| Damage, loss or a correction | **Adjustment** |

Record movements in date order: once an item has a movement in a warehouse on the 10th, you cannot add one there
dated the 5th.

Stock is valued at its average cost. For a full count, the warehouse chooses **New stock count** and enters what it
counted. The chief accountant then chooses **Post the count**.

## Bank

Under **Bank reconciliation**, choose **Enter a statement** for each statement the bank sends. Then, for each
line:

- **Match** it to the receipt, payment or transfer in the books, or to the salaries, a payroll payment to the
  authorities or a fixed asset bought or sold, or
- **Book it** if the books don't have it yet, such as bank charges or interest.

What is left on either side is what you and the bank disagree on. Attach the bank's copy.

## Journals

Use a journal for what no other screen covers, such as accruals and corrections.

1. **New journal**: enter the lines. Debits must equal credits.
2. **Save as draft**, attach the evidence, then **Submit for approval**.
3. Someone else chooses **Approve**, or **Send back** with a reason.
4. **Post**. A journal changes the books only once it is posted.

For an entry that repeats, use **Recurring journals**. For a cost paid in advance, use
**Prepayments & deferrals**. For an accrual, tick **Reverse automatically (accrual)** and check the
date under **Reverses itself on**.

## Payroll and fixed assets

Each has its own screen in the menu, under **Operations**: **Payroll** and **Fixed assets**.

- **Payroll:** set up each employee's salary and pay items once. Each month choose **New payroll run**, check
  each person's pay, then **Submit for approval**. The finance director or chief accountant chooses **Approve and post**. Once the
  salaries have left the bank, the chief accountant opens the run and chooses **Pay net pay**; the payroll officer cannot.
  What is paid to the authorities is recorded under **Paid to the authorities**, with **Record a payment**, also by the
  chief accountant. The cashier then matches each payment to its line on the bank statement. The Lebanese payroll
  rules come from public sources, so have a payroll specialist confirm them before the first real run.
- **Fixed assets:** an administrator adds the assets; the chief accountant then uses **Run depreciation** once a month. A posted run cannot be changed.
  For an asset depreciated by units of production, open it and use **Record units** before the month's run.

## Closing the month

Open **Periods** and choose **Checklist** for the month. Work down the list and mark each
step **Done**. If a step does not apply, choose **Not applicable** and say why; for example, the first month has no
bank statement to reconcile. Each step says what is missing:

1. **Subledger reconciliation**
2. **Bank reconciliation**
3. **Inventory valuation and counts**
4. **Depreciation run**
5. **FX revaluation**, if you hold foreign currency. The finance director or chief
   accountant chooses **Run the revaluation**. It drafts a journal; the general accountant submits it for approval.
6. **Accruals and deferrals**
7. **Tax review and provision**
8. **Trial balance review**
9. **Financial statement preview**

Then the finance director chooses **Close** on the period. First post every journal that belongs in it, because none can be posted
in it once it is closed.

A closed period can be reopened with **Request reopening** and a reason. Two people must approve it, one as finance
director and one as controller (the chief accountant). The person who asks cannot be one of them, so when the finance
director asks, the administrator approves in their place. A period you
**Lock** is much harder to open: it needs the external auditor's approval too.

Before the last month of the year ends, add the next year under **Fiscal years** with **New fiscal year**, then choose
**Open** for its first month under **Periods**. Until then nothing dated in the new year can be posted, and the
**Overview** says so.

The reports are under **Reports**: **Trial balance**, **Balance sheet**, **Profit and loss**, **Cash flow** and
others. Choose **Print** for paper or, in the print window, a PDF. **Export CSV** gives a file for a spreadsheet.

## Correcting a mistake

A draft can be changed, and a draft invoice can be deleted. What is posted stays on the record, so you correct it with a second
document:

| What is wrong | What to do |
|---|---|
| A posted invoice | Open it and choose **Credit this invoice**. Someone else posts the credit note. Enter the invoice again if needed |
| A posted journal | Open it and choose **Reverse**; the reversal needs approval too |
| A stock quantity | Record an **Adjustment** |
| Someone's password | The administrator chooses **Reset password** under **Users** |

## When something is refused

- **You prepared it yourself.** Ask someone else to post or approve it.
- **An invoice is not in the trial balance.** It is still a draft. Ask someone else to choose **Post the invoice**, and check
  that the report's dates include the invoice's. The trial balance lists how many invoices are still drafts.
- **The period is closed or not open.** Check the date, or ask for the period to be opened.
- **No fiscal period covers the date.** Check the date. If it is right, the year has to be added under **Fiscal years**.
- **There is no exchange rate.** Record one under **Exchange rates** for that date or earlier.
- **The movement is out of date order.** Use the date of the item's last movement in that warehouse, or a later one.
- **A screen is missing from your menu.** Your role doesn't include it, or your company doesn't have that part of the product.
  Ask your administrator.
- **A figure shows "Hidden" or a dash, or is missing.** Your role may not see that field. Ask your administrator.
- **"Part of this screen could not be loaded".** Choose **Try again**. If it continues, tell your administrator.

**Audit trail** shows who changed what, and when.
