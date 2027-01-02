# Setting up the pilot company

[العربية](PILOT_SETUP.ar.md)

The company fills in **Pilot company setup.xlsx**. You then load it into Impact Accounting System in the order below.
**Pilot company setup - example.xlsx** shows a filled-in file for an invented company.

The workbook holds salaries and bank details. Keep it off shared folders, and never put a password in it.

## Before you start

- The server is running and the operator can sign in (see [SERVER_SETUP.md](../SERVER_SETUP.md)).
- The IFRS specialist has confirmed the currency of the books. It cannot be changed once documents exist.
- The company's accountant has confirmed the chart of accounts. The Lebanese chart is a draft until then.
- At least two people can sign in. The system does not let anyone approve their own work.
- On the **Check** sheet, both amounts that must be zero say **OK**, and the totals match the old books.
- On the **Questions** sheet, goods with an expiry date or lot number says **no**. The system does not track
  these yet.

If the company has several legal entities, use one workbook for each and repeat the steps.

## Making the files

The green sheets are loaded as files. Save each one you need on its own:

1. Open the sheet in Excel and choose **File**, **Save As**, then **CSV UTF-8 (Comma delimited)**.
2. Excel saves only the sheet you are looking at. Give each file the name of its sheet.
3. Open the first file in Notepad. The column names must have commas between them. If they have semicolons, the
   system refuses the file: in the Windows **Region** settings, under **Additional settings**, set **List separator** to a
   comma and **Decimal symbol** to a point, then save the sheets again.

Do not open a CSV file in Excel and save it again. Excel drops the zeros at the start of codes and barcodes. Make
corrections in the workbook, then save the sheet as CSV again.

## Setting up the company

The administrator does this, in this order. The user guide explains each screen.

| Step | From the workbook |
|---|---|
| **1. Tenants** | The operator adds the company and invites its first administrator, from **People** |
| **2. Legal entities** | **Questions**: names, tax numbers and currency of the books |
| **3. Fiscal years** and **Periods** | **Questions**: open the month of the opening date and the first month of use. If they fall in different years, create both years |
| **4. Chart of accounts** | **Questions**: the Lebanese chart, another template, or the company's own file |
| **5. Currencies** and **Exchange rates** | **Questions**: other currencies, with their rates on the opening date |
| **6. Tax codes** | The VAT rates the company charges, if it is registered |
| **7. Document numbering** | **Questions**: on the line **Customer invoices**, choose **Edit** and set the next invoice number |
| **8. Cash** | **Bank and cash**: add each account. Leave the balances for later |
| **9. Users** | **People**: leave the password empty, and each person gets an email to choose one |
| **10. Customers** | Choose **Import** and load **Customers**. Pick the receivable account for rows that name none: 411 in the Lebanese chart |
| **11. Suppliers** | The same with **Suppliers**. The payable account is 401 |
| **12. Inventory** | Choose **Set the accounts**, add the **Warehouses**, then load **Items** |
| **13. Fixed assets** and **Payroll** | Under Fixed assets, add the **Asset categories**. Under Payroll, set the accounts, then add the pay items and **Employees** |
| **14. FX revaluation** | Only with foreign currencies: set the accounts and record the approved policy |

Warehouses, asset categories, employees, bank accounts and users are typed in: they have no file to load.

## Loading the starting balances

You need two people: one loads, the other posts. A posted file cannot be undone in one step, so check it first.

1. Under **Opening balances**, choose **Load a file**. Set the **Opening date** from the **Questions** sheet and the
   **Clearing account**, which is 471 in the Lebanese chart. Use the same two for every file.
2. Load **Customer invoices**, **Supplier invoices**, **Stock** and **Fixed assets**, one at a time. Fix any problem in the
   workbook, save the sheet again and reload it. Then choose **Save for posting**.
3. Compare the total of each file with the **Check** sheet.
4. The second person opens each file, checks it and chooses **Post**.
5. Under **Journals**, choose **Import** and load **Other balances**. It is saved as a draft. Choose **Submit for approval**.
6. The second person chooses **Approve**. Then **Post** the journal.

## Checking that it is right

- **Opening balances**: **Left on the clearing account** says **Zero: everything is in**.
- **Trial balance** on the opening date: every account matches the old books.
- What customers owe and what is owed to suppliers match the **Check** sheet.
- **Inventory**: the quantities match the count.
- The company's accountant has looked at the trial balance and agrees with it.

Once all of this is right, close the month of the opening date and start work in the first month.
