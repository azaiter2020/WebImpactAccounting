# Lebanese rules: checklist for the reviewers

[العربية](REVIEWER_CHECKLIST.ar.md)

Prepared 29 December 2026, updated 30 December 2026.

We are preparing an accounting and payroll system for companies in Lebanon. The rates and rules below were collected on 26 December 2026 from public sources (PwC, Deloitte, NSSF memos, budget summaries, press). They were **not** read from the law itself, and no professional has checked them.

On 30 December 2026 we compared the payroll answers with a payroll system in use at a Lebanese company. Part B says where it agrees or differs. It shows what one employer does, not what the law says.

**What we ask of you**

- Answer **Yes** if the line is right today. If not, write the correct rule.
- Give the law, decree or circular, and the date it takes effect.
- If a rule depends on the company (size, activity, type), say how.
- Start with the "Doubtful" tables: our sources disagree there, or we found none.

Amounts are in Lebanese pounds (LBP) unless stated. Our sources for each line are in `LEBANON_RULES_PUBLIC_SOURCES.md`, sent with this checklist.

| Part | For | Lines |
|---|---|---|
| A | Accountant (CPA) | A1 to A33 |
| B | Payroll specialist or labour lawyer | B1 to B27 |
| C | IFRS specialist or auditor | C1 to C4 |

---

## Part A. Accountant (CPA)

### Doubtful: please answer these first

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| A1 | Which exchange rate must be used for VAT on invoices in foreign currency? | The law refers to the Sayrafa rate until a unified rate is set. We assume 89,500 per USD. | |
| A2 | Which rate applies to foreign-currency balances at year end, for income tax? | 89,500 for 2023 and 2024; "market rate at 31 December" for 2025 and 2026. | |
| A3 | What is the monthly penalty for paying VAT late? | Sources say 1.5% or 3%. | |
| A4 | What tax is withheld on loan interest paid to a non-resident? | Sources say 8.5% or 10%. Resident: 10%. | |
| A5 | Is tax withheld on payments to **residents** (services, rent, contractors, royalties)? At what rates? | Our early notes list 7.5% on services and royalties, 10% on rent and 2% on construction. We could not confirm them, so the system has no such codes. | |
| A6 | From what turnover can a company register for VAT voluntarily? | 1,000,000,000. | |
| A7 | Has the VAT rate changed from 11%? | 11%. A rise to 12% was approved by Cabinet in February 2026 but, as far as we found, not enacted. | |
| A8 | What is the fixed stamp duty in 2026, and on which documents? | 100,000 on contracts with no amount; 20,000 on unpaid invoices (2024 amounts). | |
| A9 | Which text sets the general chart of accounts, and is it mandatory? | One source gives Law 27 of 1980, another Decree 4665 of 1983. | |
| A10 | Is electronic invoicing mandatory? For whom, and from when? | Our notes mention a phased start. We found no dates. | |
| A11 | Must accounting or invoicing software be certified or declared to the Ministry? | Not known. | |
| A12 | Are advance payments of income tax due during the year? When, and how much? | Our early notes say three instalments. Not confirmed. | |

### VAT

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| A13 | From what turnover must a company register? | 5,000,000,000 over one to four consecutive quarters. Importers and exporters always. | |
| A14 | How often is the return filed, and when is it due? | Quarterly, online, within one month after the quarter (20 days before Law 40/2026). | |
| A15 | Which supplies are zero-rated, with input VAT recovered? | Exports, services used outside Lebanon, free-zone supplies, international transport. | |
| A16 | Which supplies are exempt, with input VAT not recovered? | Medical, education, insurance, banking, sale of built property, residential rent, public transport, basic foods, books, medicines, precious metals. | |
| A17 | On which purchases is input VAT not recovered? | From 2026: water, electricity, telecoms, internet, fuel, and passenger cars or leases above USD 30,000 (taxis, car hire and hotels excepted). | |
| A18 | How does a company with both taxable and exempt sales share its input VAT? | Not automatic in the system. | |
| A19 | Does a resident buyer account for VAT on services from abroad (reverse charge)? | Yes. | |
| A20 | What is the penalty for filing late? | 10% of the tax per month, at most 100%. | |

### Invoices and records

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| A21 | What must an invoice show? | Number, date, names and addresses, VAT numbers, description, quantity, price, VAT rate and amount, total. | |
| A22 | Must an invoice be in Arabic? Is Arabic with English accepted? | We print either language. | |
| A23 | May invoice numbers have gaps? What must be done with a cancelled invoice? | Not confirmed. | |
| A24 | Must the VAT amount also be shown in LBP on a foreign-currency invoice? | Invoices to consumers in LBP, VAT included. VAT always declared in LBP. | |
| A25 | How long must accounting records be kept? | 10 years. | |

### Income tax and withholding

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| A26 | Corporate income tax | 17%. Branch of a foreign company: 17% plus 10% on deemed distribution. | |
| A27 | Withholding on payments to non-residents | Services, royalties and technical fees 8.5%; materials and equipment 3.4%. | |
| A28 | Withholding on dividends, and on bank interest | Dividends 10%; deposits and treasury bills 7%. | |
| A29 | Tax on gains from selling fixed assets | 15%. | |
| A30 | When is the corporate return due? | 31 May for SAL and SARL; 31 March for partnerships. | |
| A31 | When is withheld tax declared and paid, and on which form? | Not confirmed. | |
| A32 | How many years can a tax loss be carried forward? | 5 years in our early notes. Not confirmed. | |

### Chart of accounts and tax forms

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| A33 | Please mark up our draft chart of accounts (`DRAFT_CHART_OF_ACCOUNTS.csv`, 132 accounts, sent with this checklist): account numbers, Arabic names, and missing accounts. Which accounts feed each VAT and income tax form? | A draft with the common accounts, not taken from an official text. | |

---

## Part B. Payroll specialist or labour lawyer

### Doubtful: please answer these first

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| B1 | Is the employee's 3% NSSF contribution deducted before salary tax is calculated? | No. We found no source. The payroll system we compared with does not seem to deduct it either: its yearly tax form shows no such deduction, but we did not see its calculation. | |
| B2 | Is the transport allowance included in pay for NSSF contributions? | No. This was our own decision; we found no legal source. The payroll system we compared with also leaves it out, up to 800,000 a day, and counts only the part above. | |
| B3 | What is the transport allowance per working day? | From October 2026, the price of 5 litres of petrol for each day attended, at least 500,000 and at most 800,000 (Decree 4021, from press reports). Before that, 450,000. Please confirm the start date and how the price is averaged. The payroll system we compared with pays 800,000. | |
| B4 | What family allowances does the NSSF pay? | Spouse 2,100,000 and each child 1,155,000 a month, for at most 5 children. A rise to 3,000,000 and 1,600,000 was announced; we found no decree, and the payroll system we compared with had not applied it in December 2026. | |
| B5 | How much sick leave is due from 4 to 6 years of service? | One and a half months on full pay, then one and a half on half pay. Some sources say one and one. | |
| B6 | Is end-of-service pay exempt from salary tax in 2026? | Exempt when paid from 15 February 2024 to 31 December 2025. Nothing found for 2026. | |
| B7 | Is each employee's salary tax rounded? | Up to the next 10,000. One source only; the payroll system we compared with does the same. | |
| B8 | How is the hourly wage worked out for overtime? | Monthly basic pay divided by 208 hours (48 hours x 52 weeks / 12). Our own calculation; the payroll system we compared with also uses 208. | |
| B9 | What rate is due for work on a Sunday or public holiday? | 150%, as for any overtime. Our early notes say 200%; the payroll system we compared with has only 150%. | |
| B10 | Is the new pension system (Law 319 of 2023) in force? | No, as of late 2026. The payroll system we compared with still used 8.5% end of service in December 2026. | |

### Salary tax

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| B11 | Yearly tax bands, after family deductions | See the table below. From 1 January 2025; the payroll system we compared with uses the same bands from March 2024. Which date is right? | |
| B12 | Yearly family deductions | Employee 450,000,000; spouse not working 225,000,000; each child 45,000,000, at most 5; at most 900,000,000 in total. | |
| B13 | Which rate converts salaries paid in USD, for tax and for NSSF? | 89,500 for both. | |
| B14 | When is salary tax paid and declared? | Within 15 days after each quarter. Yearly forms R5, R6 and R7 by 28 February. | |
| B15 | What pay is exempt from salary tax? | Transport allowance; marriage, birth and death grants given to all staff. The payroll system we compared with taxes those grants. Which is right? | |

Tax bands for B11:

| Yearly taxable pay above | Up to | Rate | Correct? |
|---|---|---|---|
| 0 | 360,000,000 | 2% | |
| 360,000,000 | 900,000,000 | 4% | |
| 900,000,000 | 1,800,000,000 | 7% | |
| 1,800,000,000 | 3,600,000,000 | 11% | |
| 3,600,000,000 | 7,200,000,000 | 15% | |
| 7,200,000,000 | 13,500,000,000 | 20% | |
| 13,500,000,000 | no limit | 25% | |

### Social security (NSSF)

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| B16 | Sickness and maternity | Employer 8%, employee 3%, on at most 120,000,000 a month. | |
| B17 | Family allowances | Employer 6%, on at most 28,000,000 a month (from 1 May 2026). | |
| B18 | End of service | Employer 8.5%, no limit. | |
| B19 | How often are contributions declared, and when are they due? | Monthly for 10 or more employees, quarterly below. | |
| B20 | End-of-service pay | One month of the last wage per year of service. When leaving early: 50% up to 5 years, 65% up to 10, 75% up to 15, 85% up to 20. The employer pays any shortfall. | |

### Labour law

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| B21 | Minimum monthly wage | 28,000,000 from 1 August 2025. | |
| B22 | Annual leave | 15 days on full pay after 12 months. The payroll system we compared with gives 17 days from 5 years, 19 from 10 and 21 from 15. Is that required? | |
| B23 | Sick leave, full pay then half pay | 3 months to 2 years: half a month each. 2 to 4 years: 1 and 1. 6 to 10 years: 2 and 2. Over 10 years: 2.5 and 2.5. | |
| B24 | Maternity leave | 10 weeks on full pay, paid by the employer. | |
| B25 | Notice to end a contract | Under 3 years: 1 month. 3 to under 6: 2. 6 to under 12: 3. 12 or more: 4. | |
| B26 | Probation | At most 3 months. | |
| B27 | Which public holidays must a private employer give on full pay? | 1 May and 22 November by law; others follow the yearly public list. | |

---

## Part C. IFRS specialist or auditor

| No. | Question | What we have now | Your answer, reference and date |
|---|---|---|---|
| C1 | How should a Lebanese company choose its functional currency, USD or LBP? What evidence should it keep? | Each company sets its own currency. It cannot be changed once documents exist. | |
| C2 | Do companies reporting in LBP have to apply IAS 29 (hyperinflation) for 2026? From which year? | The system does not restate for inflation. | |
| C3 | Which exchange rate should be used for the year-end balances in the accounts, and may it differ from the tax rate (A2)? | The company enters the rate it uses. | |
| C4 | Should "fresh" dollars and older bank dollars be kept in separate accounts and valued differently? | They can be kept in separate bank accounts. Nothing is valued differently automatically. | |

---

## Sign-off

| Part | Name | Qualification and licence number | Date | Signature |
|---|---|---|---|---|
| A | | | | |
| B | | | | |
| C | | | | |

Anything we did not ask that a company in Lebanon must do:

&nbsp;
