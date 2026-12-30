# Lebanese tax, social security and labour rules: from public sources

[العربية](LEBANON_RULES_PUBLIC_SOURCES.ar.md) (for reviewers, without the internal codes; change both when a value changes)

**Status: NOT REVIEWED BY A CPA OR PAYROLL SPECIALIST.** These values were collected on 2026-12-26, at the owner's request, from public sources: PwC Worldwide Tax Summaries (reviewed 1 Jul 2026), Deloitte Lebanon Highlights 2026, Institut des Finances citizen budgets, NSSF memos on cnss.gov.lb, and Lebanese news and law-firm summaries. The Ministry of Finance site and the Official Gazette refused automated reading, so no value here was read from the law itself. Have each line checked against the Arabic texts before relying on it (PD-007).

The app holds these as company data (tax codes, payroll items, leave entitlements), never in its logic, so each can be corrected without a release. Confidence: **H** two or more current sources agree, or a primary text (NSSF memo) was read; **M** one current source; **L** old, inferred or conflicting.

**Compared with practice, 2026-12-30.** The payroll values were also compared with the settings of a payroll system in use at a Lebanese company, with months run up to December 2026. Lines marked **P** say what it does. That shows how one employer applies the rules; it is not a legal source or a professional's review, and no confidence grade was raised because of it.

All amounts are LBP unless stated.

## 1. Exchange rate used by the tax and NSSF rules

| Item | Value | Effective / reference | Conf. |
|---|---|---|---|
| BDL official rate | 89,500 per USD | 31 Jan / 1 Feb 2024 (BDL Circular 167) | H |
| USD salaries, for salary tax | 89,500 | 1 Apr 2024, MoF Decision 302 | M-H |
| USD salaries, for NSSF | 89,500 | 1 Feb 2024, NSSF memo 740 | M-H |
| VAT on foreign-currency invoices | law says "Sayrafa rate until a unified rate is set"; the unified rate is 89,500 | Decree 11230 (27 Apr 2023) | H text, L application |
| Year-end revaluation for tax | 89,500 at 31 Dec 2023 and 2024; "market rate at 31 December" for 2025 and 2026 | Law 330/2024, MoF Decision 338/2025 | M |

The app never chooses an exchange rate by itself (PD-005): the company enters the rate it uses.

## 2. VAT

| Item | Value | Reference | Conf. |
|---|---|---|---|
| Standard rate | 11% (10% from 2002 to 2017) | Law 64/2017; VAT Law 379/2001 Art. 25 | H |
| Proposed 12% | approved by Cabinet Feb 2026, **not enacted** (IMF, 18 Sep 2026) | none | H |
| Reduced rates | none; 11% or 0% | | H |
| Zero-rated, input VAT recoverable | exports of goods, services used outside Lebanon, free-zone supplies, international transport | VAT Law Arts. 19-21 | M-H |
| Exempt, input VAT not recoverable | medical, education, insurance, banking and finance, sale of built property, residential rent, non-profit, public passenger transport; unprocessed farm produce, bread, flour, meat, fish, milk, rice, sugar, books, medicines, precious metals | VAT Law Arts. 16-17 (pre-2024 consolidated list) | M |
| Input VAT blocked from 2026 | water, electricity, telecoms, internet, fuel; passenger cars and car leases above USD 30,000 (taxis, car hire and hotels excepted) | Law 40/2026 Art. 30 | M |
| Mandatory registration | turnover above 5,000,000,000 over 1-4 consecutive quarters; importers and exporters always | VAT Art. 3 as amended by Law 324/2024 Art. 14 | H |
| Voluntary registration | above 1,000,000,000 | VAT Art. 3(2) | L-M |
| Return | quarterly (calendar quarters), electronic | MoF Decision 149/1 | M-H |
| Filing and payment deadline | one month after the quarter (was 20 days) | Law 40/2026 | M-H |
| Invoices to consumers | in LBP, VAT included; VAT always declared in LBP | MoF Notice 114 | M |
| Reverse charge | resident receiving a service from a non-resident self-assesses VAT | VAT Art. 40(2) | M |
| Late filing | 10% of the tax per month, at most 100% | Tax Procedures Law Art. 109 (Law 324/2024 Art. 74) | M |
| Late payment | 1.5% or 3% a month: **sources disagree** | Law 324/2024 Art. 77 | L |

## 3. Business taxes

| Item | Value | Reference | Conf. |
|---|---|---|---|
| Corporate income tax (SAL, SARL) | 17% | Income Tax Law | H |
| Branch of a foreign company | 17% plus 10% on deemed distribution | | H |
| Individuals and partnerships, business profits | up to 540M 4%; 540M-1.44bn 7%; 1.44-3.24bn 12%; 3.24-6.24bn 16%; 6.24-13.5bn 21%; above 25% (a year) | Budget Law 2024, from 1 Jan 2024 | H |
| Withholding, non-resident services, royalties, technical fees | 8.5% (was 7.5%) | Budget Law 2024, from Q2 2024 (Decision 791) | H |
| Withholding, non-resident sale of materials and equipment | 3.4% (was 2.25%) | same | M |
| Dividends | 10% | Decisions 322/323 (2023) | H |
| Interest on deposits and treasury bills | 7% | from 31 Jul 2022 | M |
| Interest on loans | 10% resident; non-resident 8.5% or 10%: **sources disagree** | | L |
| Capital gains on fixed assets | 15% | | H |
| Stamp duty, proportional | 0.4% of the stated amount | | H |
| Stamp duty, fixed | 100,000 on contracts with no amount; 20,000 on unpaid invoices (2024 amounts; 2026 not confirmed) | Budget Law 2024 | M |
| Built property tax | up to 1.2bn 4%; 1.2-2.4bn 6%; 2.4-3.6bn 8%; 3.6-6bn 11%; above 14% | from 2024 | H |
| Corporate return | 31 May of the next year (SAL, SARL); 31 March (partnerships) | | H / M |
| Penalties | not filing 10% a month (max 100%); late payment 2% a month, 3% for withholding and VAT | | M |

## 4. Salary tax (employment income)

Annual brackets, on taxable pay after the family deductions; the rate applies to each slice. From 1 Jan 2025 (Law 324/2024 Art. 49, MoF Decision 959); no change found in the 2025 or 2026 budgets.

| Rate | Annual taxable pay up to | Monthly (annual / 12) |
|---|---|---|
| 2% | 360,000,000 | 30,000,000 |
| 4% | 900,000,000 | 75,000,000 |
| 7% | 1,800,000,000 | 150,000,000 |
| 11% | 3,600,000,000 | 300,000,000 |
| 15% | 7,200,000,000 | 600,000,000 |
| 20% | 13,500,000,000 | 1,125,000,000 |
| 25% | above | above |

Confidence H (Deloitte 2026, Ramco, This is Beirut agree; PwC still shows the 2022 brackets, 18M to 675M, which are out of date). P: the same brackets and family deductions, but used from March 2024, not January 2025.

Family deductions (a year; from 16 Feb 2024, Law 324/2024 Art. 49; confidence M-H):

| Item | A year | A month |
|---|---|---|
| Employee | 450,000,000 | 37,500,000 |
| Non-working spouse | 225,000,000 | 18,750,000 |
| Each child, at most 5 | 45,000,000 | 3,750,000 |
| Most in total | 900,000,000 | 75,000,000 |

Other points:
- Taxable: salary, wages, bonuses, allowances, indemnities and benefits. Exempt: the transport allowance; end-of-service pay paid from 15 Feb 2024 to 31 Dec 2025 (Decision 1311/1; 2026 not found); marriage, birth and death grants given to all staff (M). P: those grants are taxed, so **this point is open**.
- Whether the employee's 3% NSSF contribution reduces taxable pay: **not found** (the app does not deduct it before tax unless the company says so). P: apparently not deducted; its yearly form takes only the family deductions off taxable pay (its calculation was not seen).
- Rounding: each employee's tax rounded up to the next 10,000 (Decision 1195, 25 Nov 2024; M, one source). P: the same, from March 2024.
- Pensions: half the rates.
- Returns: withholding paid quarterly, within 15 days after the quarter (H); annual R5 (salaries), R6 (statements), R7 (leavers) by 28 February (M).

## 5. NSSF (social security)

| Branch | Employer | Employee | Monthly ceiling | Reference | Conf. |
|---|---|---|---|---|---|
| Sickness and maternity | 8% | 3% | 120,000,000 (from late Aug 2025; 140M from 1 Aug 2025 before that) | Decree 887 of 14 Aug 2025; NSSF memo 805 of 22 Aug 2025 | H |
| Family and education allowances | 6% | none | 28,000,000 (from 1 May 2026; was 18M) | Decree 2923 of 24 Apr 2026; NSSF memo 831 | H |
| End of service | 8.5% | none | no ceiling | Social Security Law | H |

- Transport allowance and the NSSF base: no source found. **Owner's decision, 2026-12-26:** the transport allowance is left out of the NSSF base (pay item LB-TRANSPORT, in_gross_base = false). To be confirmed by a CPA. P: also left out of NSSF, salary tax and end of service, up to 800,000 a day; only the part above that counts.
- Family allowances paid to employees (NSSF memo 831, from 1 May 2026): spouse 2,100,000 a month, each child 1,155,000, at most 5 children (H). An increase to 3,000,000 and 1,600,000 was agreed in Sept-Oct 2026; its decree was not confirmed (L). P: still 2,100,000 and 1,155,000 in December 2026.
- Declarations: monthly for 10 or more employees, quarterly below (M). Late payment: 0.5 per thousand a day (M).
- End-of-service indemnity: one month of the last wage per year of service; reduced to 50% (5 years or less), 65% (5-10), 75% (10-15), 85% (15-20) when an employee leaves work early; the employer pays any shortfall over the contributions. The pension reform (Law 319/2023) was not in force as of late 2026 (M; P: still 8.5% end of service in December 2026). Shown as an estimate (salary on file × full months / 12, and the early-leaving share) when a contract is ended in a company using the Lebanese payroll items; nothing is posted.

## 6. Labour law (Labour Code of 23 Sep 1946)

| Item | Value | Reference | Conf. |
|---|---|---|---|
| Annual leave | 15 days on full pay after 12 months' service; parts of at least 6 days | Art. 39 | H |
| Seniority scale (guidance, not law) | 15 / 17 / 19 / 21 days at 1-5 / 5-10 / 10-15 / over 15 years | Ministry of Labour guidance; P: the same scale | M |
| Sick leave (full / half pay) | 3 mo-2 yrs: 0.5 / 0.5 month; 2-4: 1 / 1; 4-6: 1.5 / 1.5 (or 1: sources disagree); 6-10: 2 / 2; over 10: 2.5 / 2.5 | Art. 40; shown as guidance (the 4-6 step marked disputed) when sick leave is recorded in a company using the Lebanese payroll items | M-H |
| Maternity | 10 weeks on full pay, paid by the employer; recorded as Maternity leave, shown as guidance | Art. 28 (Law 267 of 2014) | H |
| Paternity | none in force | | H |
| Bereavement | 2 days | Art. 38 | M |
| Working week | at most 48 hours; weekly rest of at least 36 hours | Arts. 31, 36 | H |
| Overtime | +50%; loaded as pay item LB-OVERTIME (paid by the hour at 150% of the hourly basic, 208 hours a month = 48 x 52 / 12, derived) with hours typed on each run. P: also 208 hours and 150%, with no higher rate for Sundays or holidays | Art. 33 | H |
| Minimum wage | 28,000,000 a month from 1 Aug 2025 (was 18,000,000); loaded as the company's minimum monthly wage, which payroll runs flag basic pay below (never refuse) | Decree 699 (number from one source) | H amount |
| Transport allowance, from October 2026 | the price of 5 litres of petrol for each day attended, at the average official price; at least 500,000, at most 800,000. The press reports it as published, from the Labour Minister; the Official Gazette issue and exact start day were not seen. P: 800,000 a day from October 2026 | Decree 4021 | M |
| Transport allowance, before that | 450,000 a working day from 15 Feb 2024 | Decree 12966 | H |
| Notice | up to 3 years: 1 month; 3-6: 2; 6-12: 3; 12 or more: 4 (read as full years: under 3, 3 to under 6, 6 to under 12); shown as guidance when a contract is ended in a company using the Lebanese payroll items | Art. 50 | H |
| Probation | at most 3 months | Art. 74 | H |
| Public holidays | 1 May and 22 Nov are the legal ones; employers follow the yearly public-sector list (fixed dates, both Easters, Eid al-Fitr and al-Adha, Hijri new year, Ashura, the Prophet's birthday); set yearly by memorandum | Decree 15215/2005 | M |

## 7. Chart of accounts

Law No. 27 of 1980 makes the unified Lebanese chart of accounts mandatory for commercial entities other than banks, and tax returns are filed in its format; IFRS statements are also required since 1996 (World Bank ROSC). Its class list and accounts could not be read from an authoritative source. The app's Lebanese template stays a DRAFT (PD-006).

## Sources

- PwC Worldwide Tax Summaries, Lebanon: https://taxsummaries.pwc.com/lebanon (corporate: withholding-taxes, other-taxes, tax-administration; individual: taxes-on-personal-income, deductions, other-taxes, significant-developments)
- Deloitte, Lebanon Highlights 2026: https://www.deloitte.com/content/dam/assets-shared/docs/services/tax/2026/dttl-tax-lebanonhighlights-2026.pdf
- Institut des Finances, Citizen Budget 2024 and 2026: https://www.institutdesfinances.gov.lb/sites/default/files/2024-12/Citizen%20Budget%202024-ENG.pdf, https://institutdesfinances.gov.lb/sites/default/files/2026-04/Citizen%20Budget%202026-Apr26-En-final_0.pdf
- NSSF memos: https://www.cnss.gov.lb/2025/08/
- NSSF family ceiling and allowances (memo 831): https://www.tayyar.org/news/Lebanon/721290/, https://www.almodon.com/economy/2026/05/05/
- Ramco, Lebanon payroll compliance: https://www.ramco.com/payce/payroll-compliance-lebanon
- lookuptax, Lebanon VAT: https://lookuptax.com/docs/country/lebanon-vat-guidelines-indirect-tax
- IMF, 18 Sep 2026: https://www.imf.org/en/news/articles/2026/09/18/pr26297-lebanon-imf-staff-concludes-visit-to-lebanon
- Invest in Lebanon, taxes and deadlines: https://investinlebanon.gov.lb/en/business_support_unit/faqs/taxes_and_deadlines
- WageIndicator, Lebanon labour law: https://wageindicator.org/ar-lb/work-in-lebanon/labour-law/annual-leave-and-holidays
- Lebanese legislation, end-of-service indemnity: https://lebaneselegislation.com/en/topic/end-of-service-indemnity/
- An-Nahar, allowances (Sept-Oct 2026): https://www.annahar.com/lebanon/352184/, https://www.annahar.com/lebanon/353344/
- Transport allowance, Decree 4021 (Oct 2026): https://www.lebanon24.com/news/lebanon/1584383/, https://www.lcncitizens24news.com/2026/10/blog-post_976.html
- World Bank ROSC, accounting and auditing: https://documents1.worldbank.org/curated/en/377841468266433013/pdf/350940LEB0Accounting0rosc1aa1lbn.pdf
