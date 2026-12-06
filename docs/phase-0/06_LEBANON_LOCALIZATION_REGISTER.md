# 06_LEBANON_LOCALIZATION_REGISTER.md — Impact Erp Lebanon Localization Register

**Status:** Phase 0 discovery — **REQUIRES PROFESSIONAL LEGAL/TAX REVIEW**  
**Source:** `03_ACCOUNTING_AND_FINANCIAL_DESIGN.md §3.9`, `04_PHASE_0_DISCOVERY_AND_GATES.md §4.6, §4.8`  
**Date:** 2026-12-06

---

## ⚠️ CRITICAL DISCLAIMER

> **This register documents REQUIREMENTS DISCOVERY ONLY. It does NOT constitute legal, tax, or accounting advice.**
>
> **NO RULE OR RATE IN THIS DOCUMENT IS AUTHORIZED FOR IMPLEMENTATION** until:
> 1. Authoritative source verified (official gazette, ministry circular, central bank directive)
> 2. Reviewed and signed off by qualified Lebanese tax/accounting professional
> 3. Approved by product owner with documented acceptance of risk
>
> **Encoding assumptions as rules is explicitly forbidden** by Phase 0 gates (`04_PHASE_0_DISCOVERY_AND_GATES.md §4.6`).

---

## 1. Register Structure

Each requirement entry follows this schema:

| Field | Description |
|-------|-------------|
| **ID** | Unique identifier (LEB-XXX) |
| **Category** | VAT, Income Tax, Withholding, Payroll/NSSF, Invoicing, Reporting, FX, Record Keeping, Other |
| **Requirement** | Plain-language description of the rule/obligation |
| **Source** | Authoritative reference (Law #, Decree #, Circular #, Ministry Decision, BDL Circular) |
| **Effective Date** | When the rule takes effect |
| **Status** | `DISCOVERED` \| `SOURCE_VERIFIED` \| `PROFESSIONAL_REVIEWED` \| `APPROVED` \| `BLOCKED` \| `OUT_OF_SCOPE` |
| **Reviewer** | Name/credentials of professional who reviewed |
| **Review Date** | Date of professional sign-off |
| **Implementation Notes** | Technical considerations, edge cases, configuration approach |
| **Risk/Blocker** | Any uncertainty, contradiction, or dependency |

---

## 2. Value Added Tax (VAT) — Law 379/2001 + Amendments

| ID | Category | Requirement | Source | Effective | Status |
|----|----------|-------------|--------|-----------|--------|
| LEB-VAT-001 | VAT | Standard VAT rate: 11% (increased from 10% per Law 2022) | Law 379/2001 Art. 14; Law 2022 | 2022 | 🟡 DISCOVERED |
| LEB-VAT-002 | VAT | Registration threshold: LBP 100,000,000 annual turnover | Law 379/2001 Art. 39 | — | 🟡 DISCOVERED |
| LEB-VAT-003 | VAT | Voluntary registration allowed below threshold | Law 379/2001 Art. 40 | — | 🟡 DISCOVERED |
| LEB-VAT-004 | VAT | Filing frequency: Monthly (by 20th of following month) | Law 379/2001 Art. 48 | — | 🟡 DISCOVERED |
| LEB-VAT-005 | VAT | VAT invoice requirements: sequential numbering, buyer/seller VAT numbers, date, description, VAT amount shown separately | Law 379/2001 Art. 31-33; Decree 10446/2002 | — | 🟡 DISCOVERED |
| LEB-VAT-006 | VAT | Credit note requirements: reference original invoice, VAT adjustment | Law 379/2001 Art. 34 | — | 🟡 DISCOVERED |
| LEB-VAT-007 | VAT | Exempt supplies: financial services, healthcare, education, residential rent, certain agricultural products | Law 379/2001 Art. 18-20 | — | 🟡 DISCOVERED |
| LEB-VAT-008 | VAT | Zero-rated supplies: exports, international transport, diplomatic missions | Law 379/2001 Art. 17 | — | 🟡 DISCOVERED |
| LEB-VAT-009 | VAT | Input VAT recovery: only for taxable supplies; partial exemption apportionment required | Law 379/2001 Art. 22-25 | — | 🟡 DISCOVERED |
| LEB-VAT-010 | VAT | Reverse charge on imported services | Law 379/2001 Art. 16 | — | 🟡 DISCOVERED |
| LEB-VAT-011 | VAT | VAT return form: TVA-1 (monthly declaration) | Ministry of Finance Circular | — | 🟡 DISCOVERED |
| LEB-VAT-012 | VAT | Annual VAT reconciliation: TVA-2 | Ministry of Finance Circular | — | 🟡 DISCOVERED |
| LEB-VAT-013 | VAT | Penalties: late filing, late payment, inaccurate returns | Law 379/2001 Art. 52-55 | — | 🟡 DISCOVERED |
| LEB-VAT-014 | VAT | Electronic invoicing: mandatory for certain taxpayers (phased) | Law 2022; Ministry Decisions | Phased | 🟡 DISCOVERED |
| LEB-VAT-015 | VAT | VAT grouping for related companies: conditions and application | Law 379/2001 Art. 41 | — | 🟡 DISCOVERED |

---

## 3. Corporate Income Tax — Law 144/2001 + Amendments

| ID | Category | Requirement | Source | Effective | Status |
|----|----------|-------------|--------|-----------|--------|
| LEB-CIT-001 | Income Tax | Standard corporate tax rate: 17% (reduced from 22% per 2023 budget) | Law 144/2001 Art. 10; Budget Law 2023 | 2023 | 🟡 DISCOVERED |
| LEB-CIT-002 | Income Tax | Minimum tax on turnover: 0.3% (when tax < minimum) | Law 144/2001 Art. 11 | — | 🟡 DISCOVERED |
| LEB-CIT-003 | Income Tax | Fiscal year: calendar year (Jan 1 - Dec 31) unless approved otherwise | Law 144/2001 Art. 14 | — | 🟡 DISCOVERED |
| LEB-CIT-004 | Income Tax | Filing deadline: May 31 of following year (or 5 months after year-end) | Law 144/2001 Art. 45 | — | 🟡 DISCOVERED |
| LEB-CIT-005 | Income Tax | Advance payments: 3 installments (July, October, January) based on prior year | Law 144/2001 Art. 46 | — | 🟡 DISCOVERED |
| LEB-CIT-006 | Income Tax | Deductible expenses: must be incurred wholly and exclusively for business | Law 144/2001 Art. 7-9 | — | 🟡 DISCOVERED |
| LEB-CIT-007 | Income Tax | Non-deductible: fines, penalties, private expenses, excessive remuneration | Law 144/2001 Art. 8 | — | 🟡 DISCOVERED |
| LEB-CIT-008 | Income Tax | Thin capitalization: debt-to-equity ratio limits (3:1 for related parties) | Law 144/2001 Art. 8 bis | — | 🟡 DISCOVERED |
| LEB-CIT-009 | Income Tax | Transfer pricing: arm's length principle; documentation requirements | Law 144/2001 Art. 8 ter; OECD guidelines | — | 🟡 DISCOVERED |
| LEB-CIT-010 | Income Tax | Tax losses: carry forward 5 years; no carry back | Law 144/2001 Art. 12 | — | 🟡 DISCOVERED |
| LEB-CIT-011 | Income Tax | Depreciation rates: straight-line per asset class (Ministry schedule) | Law 144/2001 Art. 9; Decree | — | 🟡 DISCOVERED |
| LEB-CIT-012 | Income Tax | Investment incentives: IDAL Law 360/2001 (zones, sectors) | Law 360/2001 | — | 🟡 DISCOVERED |

---

## 4. Withholding Tax (WHT)

| ID | Category | Requirement | Source | Effective | Status |
|----|----------|-------------|--------|-----------|--------|
| LEB-WHT-001 | Withholding | WHT on dividends: 10% (resident), 10% (non-resident) | Law 144/2001 Art. 32 | — | 🟡 DISCOVERED |
| LEB-WHT-002 | Withholding | WHT on interest: 10% (resident), 10% (non-resident) | Law 144/2001 Art. 32 | — | 🟡 DISCOVERED |
| LEB-WHT-003 | Withholding | WHT on royalties: 7.5% (resident), 10% (non-resident) | Law 144/2001 Art. 32 | — | 🟡 DISCOVERED |
| LEB-WHT-004 | Withholding | WHT on technical/consulting services: 7.5% (resident) | Law 144/2001 Art. 32 | — | 🟡 DISCOVERED |
| LEB-WHT-005 | Withholding | WHT on rent: 10% (resident) | Law 144/2001 Art. 32 | — | 🟡 DISCOVERED |
| LEB-WHT-006 | Withholding | WHT on contractor payments: 2% (construction), 7.5% (services) | Law 144/2001 Art. 32 | — | 🟡 DISCOVERED |
| LEB-WHT-007 | Withholding | WHT on non-resident payments: treaty rates may apply (Lebanon has ~40 treaties) | Tax Treaties | — | 🟡 DISCOVERED |
| LEB-WHT-008 | Withholding | Filing: Monthly by 15th of following month (Form WHT-1) | Ministry Circular | — | 🟡 DISCOVERED |
| LEB-WHT-009 | Withholding | Annual reconciliation: by March 31 (Form WHT-2) | Ministry Circular | — | 🟡 DISCOVERED |

---

## 5. Payroll & Social Security (NSSF) — Law 13957/1963 + Amendments

| ID | Category | Requirement | Source | Effective | Status |
|----|----------|-------------|--------|-----------|--------|
| LEB-NSSF-001 | Payroll/NSSF | Employer contribution: 23.5% (sickness/maternity 8%, family allowances 6%, end-of-service 8.5%) | Law 13957/1963; Decrees | — | 🟡 DISCOVERED |
| LEB-NSSF-002 | Payroll/NSSF | Employee contribution: 12% (sickness/maternity 3%, family 3%, end-of-service 6%) | Law 13957/1963; Decrees | — | 🟡 DISCOVERED |
| LEB-NSSF-003 | Payroll/NSSF | Contribution ceiling: 4x minimum wage (adjusted annually) | NSSF Decisions | Annual | 🟡 DISCOVERED |
| LEB-NSSF-004 | Payroll/NSSF | Minimum wage: LBP 18,000,000/month (2024) — subject to change | Ministry of Labor | 2024 | 🟡 DISCOVERED |
| LEB-NSSF-005 | Payroll/NSSF | Filing: Monthly by 15th of following month | NSSF Regulations | — | 🟡 DISCOVERED |
| LEB-NSSF-006 | Payroll/NSSF | End-of-service indemnity: 1 month salary per year of service (after 1 year) | Labor Law | — | 🟡 DISCOVERED |
| LEB-NSSF-007 | Payroll/NSSF | Annual leave: 15 working days minimum (after 1 year) | Labor Law | — | 🟡 DISCOVERED |
| LEB-NSSF-008 | Payroll/NSSF | Sick leave: per NSSF certification | NSSF Regulations | — | 🟡 DISCOVERED |
| LEB-NSSF-009 | Payroll/NSSF | Maternity leave: 10 weeks (paid by NSSF) | NSSF Regulations | — | 🟡 DISCOVERED |
| LEB-NSSF-010 | Payroll/NSSF | Transportation allowance: mandatory (amount per decree) | Labor Law; Decrees | — | 🟡 DISCOVERED |
| LEB-NSSF-011 | Payroll/NSSF | Overtime: 150% normal rate (weekdays), 200% (weekends/holidays) | Labor Law | — | 🟡 DISCOVERED |
| LEB-NSSF-012 | Payroll/NSSF | Payroll tax (IR on salaries): progressive rates 2%-25% | Law 144/2001 Art. 56 | — | 🟡 DISCOVERED |
| LEB-NSSF-013 | Payroll/NSSF | Family allowances: per NSSF schedule (spouse, children, parents) | NSSF Regulations | — | 🟡 DISCOVERED |

---

## 6. Invoicing & Document Requirements

| ID | Category | Requirement | Source | Effective | Status |
|----|----------|-------------|--------|-----------|--------|
| LEB-INV-001 | Invoicing | Invoice must be in Arabic or bilingual (Arabic/English) | Law 379/2001; Commercial Code | — | 🟡 DISCOVERED |
| LEB-INV-002 | Invoicing | Sequential numbering per legal entity (no gaps) | Law 379/2001 Art. 31 | — | 🟡 DISCOVERED |
| LEB-INV-003 | Invoicing | Required fields: seller/buyer name, address, VAT #, date, description, qty, unit price, VAT rate, VAT amount, total | Law 379/2001 Art. 31-33 | — | 🟡 DISCOVERED |
| LEB-INV-004 | Invoicing | Simplified invoice allowed for retail (< LBP 500,000) | Decree 10446/2002 | — | 🟡 DISCOVERED |
| LEB-INV-005 | Invoicing | Export invoice: "Export" marked, zero-rated VAT, customs reference | Law 379/2001 Art. 17 | — | 🟡 DISCOVERED |
| LEB-INV-006 | Invoicing | Credit/debit note: reference original invoice, reason, VAT adjustment | Law 379/2001 Art. 34 | — | 🟡 DISCOVERED |
| LEB-INV-007 | Invoicing | Electronic invoicing: phased mandate (B2G, large taxpayers first) | Law 2022; Ministry Decisions | Phased | 🟡 DISCOVERED |
| LEB-INV-008 | Invoicing | Fiscal printer / certified software requirement for POS | Ministry Decisions | — | 🟡 DISCOVERED |
| LEB-INV-009 | Invoicing | Document retention: 10 years (tax), 5 years (commercial) | Law 144/2001; Commercial Code | — | 🟡 DISCOVERED |

---

## 7. Foreign Exchange & Currency Treatment — CRITICAL COMPLEXITY

| ID | Category | Requirement | Source | Effective | Status |
|----|----------|-------------|--------|-----------|--------|
| LEB-FX-001 | FX | Multiple exchange rates coexist: Official (BDL), Sayrafa, Market/Parallel | BDL Circulars; Market practice | 2019-present | 🟡 DISCOVERED |
| LEB-FX-002 | FX | Official BDL rate: LBP 1,507.5/USD (frozen since 1997) — used for limited official transactions | BDL Circular | 1997 | 🟡 DISCOVERED |
| LEB-FX-003 | FX | Sayrafa platform rate: BDL-managed, varies daily — used for certain bank transactions | BDL Circulars | 2021 | 🟡 DISCOVERED |
| LEB-FX-004 | FX | Market/Parallel rate: freely traded, significant premium — used for most commercial transactions | Market | 2019 | 🟡 DISCOVERED |
| LEB-FX-005 | FX | Customs valuation rate: separate BDL rate for import duties | BDL Circulars | — | 🟡 DISCOVERED |
| LEB-FX-006 | FX | Tax reporting: which rate for VAT? Which for Income Tax? Which for NSSF? | **UNRESOLVED — REQUIRES PROFESSIONAL GUIDANCE** | — | 🔴 BLOCKED |
| LEB-FX-007 | FX | Financial reporting (IFRS): functional currency determination in hyperinflationary economy | IAS 21, IAS 29 | — | 🔴 BLOCKED |
| LEB-FX-008 | FX | Hyperinflation accounting (IAS 29): Lebanon meets criteria since 2020? | IAS 29; IASB guidance | 2020 | 🔴 BLOCKED |
| LEB-FX-009 | FX | Revaluation of non-monetary assets: which rate? | **UNRESOLVED** | — | 🔴 BLOCKED |
| LEB-FX-010 | FX | Bank accounts: LBP accounts vs USD "fresh" accounts vs "lollar" accounts | BDL Circulars | 2019 | 🟡 DISCOVERED |
| LEB-FX-011 | FX | Crypto/digital asset treatment for tax | **UNRESOLVED** | — | 🟡 DISCOVERED |

> **FX DECISIONS ARE THE HIGHEST RISK ITEM.** No implementation until professional sign-off on rate selection per purpose (tax, accounting, customs, payroll, reporting).

---

## 8. Statutory Reporting & Filing Calendar

| ID | Category | Requirement | Frequency | Due Date | Status |
|----|----------|-------------|-----------|----------|--------|
| LEB-RPT-001 | Reporting | VAT Return (TVA-1) | Monthly | 20th of following month | 🟡 DISCOVERED |
| LEB-RPT-002 | Reporting | VAT Annual Reconciliation (TVA-2) | Annual | January 31 | 🟡 DISCOVERED |
| LEB-RPT-003 | Reporting | Corporate Tax Return | Annual | May 31 | 🟡 DISCOVERED |
| LEB-RPT-004 | Reporting | Corporate Tax Advance Payments | Quarterly | Jul 15, Oct 15, Jan 15 | 🟡 DISCOVERED |
| LEB-RPT-005 | Reporting | WHT Monthly Return | Monthly | 15th of following month | 🟡 DISCOVERED |
| LEB-RPT-006 | Reporting | WHT Annual Reconciliation | Annual | March 31 | 🟡 DISCOVERED |
| LEB-RPT-007 | Reporting | NSSF Monthly Declaration | Monthly | 15th of following month | 🟡 DISCOVERED |
| LEB-RPT-008 | Reporting | Payroll Tax (IR) Monthly | Monthly | 15th of following month | 🟡 DISCOVERED |
| LEB-RPT-009 | Reporting | Annual Financial Statements (Arabic, Lebanese GAAP/IFRS) | Annual | 6 months after year-end | 🟡 DISCOVERED |
| LEB-RPT-010 | Reporting | General Assembly Filing (Commercial Register) | Annual | Within 6 months | 🟡 DISCOVERED |
| LEB-RPT-011 | Reporting | Transfer Pricing Documentation | Annual | With tax return | 🟡 DISCOVERED |
| LEB-RPT-012 | Reporting | Beneficial Ownership Register | Annual / On change | Per Central Bank | 🟡 DISCOVERED |

---

## 9. Record Keeping & Audit Requirements

| ID | Category | Requirement | Source | Status |
|----|----------|-------------|--------|--------|
| LEB-REC-001 | Record Keeping | Accounting books: 10 years | Law 144/2001 Art. 49 | 🟡 DISCOVERED |
| LEB-REC-002 | Record Keeping | VAT records/invoices: 10 years | Law 379/2001 Art. 49 | 🟡 DISCOVERED |
| LEB-REC-003 | Record Keeping | Payroll/NSSF records: 10 years | NSSF Regulations | 🟡 DISCOVERED |
| LEB-REC-004 | Record Keeping | Customs/import records: 10 years | Customs Code | 🟡 DISCOVERED |
| LEB-REC-005 | Record Keeping | Electronic records: must be readable, accessible, unalterable | Law 81/2018 (Electronic Transactions) | 🟡 DISCOVERED |
| LEB-REC-006 | Record Keeping | Audit trail: all changes logged with user, timestamp, before/after | Best practice; tax audit requirement | 🟡 DISCOVERED |
| LEB-REC-007 | Record Keeping | Language: Arabic or bilingual for tax authorities | Tax Administration Practice | 🟡 DISCOVERED |

---

## 10. Chart of Accounts — Lebanese Template

| ID | Category | Requirement | Source | Status |
|----|----------|-------------|--------|--------|
| LEB-COA-001 | COA | Lebanese standard COA structure (Ministry of Finance / OCF guidelines) | Ministry of Finance; Order of CPAs | 🟡 DISCOVERED |
| LEB-COA-002 | COA | Account numbering: typically 6-8 digits, hierarchical | Practice | 🟡 DISCOVERED |
| LEB-COA-003 | COA | Mandatory accounts for VAT, NSSF, Tax, Customs | Tax Administration | 🟡 DISCOVERED |
| LEB-COA-004 | COA | Bilingual account names (Arabic/English) required | Practice | 🟡 DISCOVERED |

> **Note:** No single "official" COA is mandated by law. The Order of CPAs in Lebanon publishes recommended structures. Template to be developed and professionally validated.

---

## 11. Industry-Specific Requirements

| ID | Category | Requirement | Applicable To | Status |
|----|----------|-------------|---------------|--------|
| LEB-IND-001 | Industry | Banking/Financial: BDL circulars, Basel III, specific COA | Banks, financial institutions | 🟡 DISCOVERED |
| LEB-IND-002 | Industry | Insurance: Insurance Control Commission regulations | Insurance companies | 🟡 DISCOVERED |
| LEB-IND-003 | Industry | Construction: retention, progress billing, VAT on long-term contracts | Construction | 🟡 DISCOVERED |
| LEB-IND-004 | Industry | Real Estate: VAT on commercial vs residential, property tax | Real estate | 🟡 DISCOVERED |
| LEB-IND-005 | Industry | Free Zones (Tripoli, Beirut Port): tax exemptions, customs | Free zone entities | 🟡 DISCOVERED |
| LEB-IND-006 | Industry | IDAL-promoted projects: tax holidays, reduced rates | IDAL-approved projects | 🟡 DISCOVERED |

---

## 12. Government Integrations & Portals

| ID | Category | Integration | Purpose | Status |
|----|----------|-------------|---------|--------|
| LEB-GOV-001 | Integration | Ministry of Finance (VAT) Portal | VAT filing, payments, certificates | 🟡 DISCOVERED |
| LEB-GOV-002 | Integration | Ministry of Finance (Income Tax) Portal | CIT filing, payments | 🟡 DISCOVERED |
| LEB-GOV-003 | Integration | NSSF Portal (Daman) | Contribution declarations, payments | 🟡 DISCOVERED |
| LEB-GOV-004 | Integration | BDL Sayrafa Platform | FX rate retrieval, transactions | 🟡 DISCOVERED |
| LEB-GOV-005 | Integration | Customs Administration (NAVIGATE) | Import/export declarations | 🟡 DISCOVERED |
| LEB-GOV-006 | Integration | Commercial Register (Ministry of Justice) | Entity registration, certificates | 🟡 DISCOVERED |
| LEB-GOV-007 | Integration | Electronic Invoicing Platform (when mandatory) | Invoice submission, validation | 🟡 DISCOVERED |
| LEB-GOV-008 | Integration | Central Bank (BDL) Circulars Feed | Regulatory updates | 🟡 DISCOVERED |

---

## 13. Status Summary

| Status | Count | Description |
|--------|-------|-------------|
| 🟡 **DISCOVERED** | 85+ | Requirement identified from public sources; **not verified** |
| 🟢 **SOURCE_VERIFIED** | 0 | Authoritative source document located and confirmed |
| 🔵 **PROFESSIONAL_REVIEWED** | 0 | Qualified Lebanese CPA/tax advisor reviewed and signed off |
| 🟢 **APPROVED** | 0 | Product owner accepted for implementation |
| 🔴 **BLOCKED** | 6 | Critical dependency unresolved (mainly FX, IAS 29) |
| ⚪ **OUT_OF_SCOPE** | 0 | Explicitly excluded from MVP |

---

## 14. Professional Review Tracker

| Review Area | Professional Required | Candidate | Status | Target Date |
|-------------|----------------------|-----------|--------|-------------|
| VAT Law & Compliance | Lebanese CPA / Tax Advisor | | ❌ Not started | |
| Corporate Income Tax | Lebanese CPA / Tax Advisor | | ❌ Not started | |
| Withholding Tax | Lebanese CPA / Tax Advisor | | ❌ Not started | |
| NSSF / Payroll / Labor Law | Lebanese Payroll Specialist / Labor Lawyer | | ❌ Not started | |
| FX & Hyperinflation (IAS 21/29) | IFRS Specialist + Lebanese Banking Expert | | ❌ Not started | |
| Invoicing & E-Invoicing | Lebanese CPA / Tax Advisor | | ❌ Not started | |
| Statutory Reporting Forms | Lebanese CPA | | ❌ Not started | |
| Chart of Accounts Template | Order of CPAs Representative | | ❌ Not started | |

> **Each review must produce:** Signed review document, list of corrections, approved configuration values, open questions.

---

## 15. Implementation Approach (Post-Review)

### 15.1 Country Pack Structure

```
localization/lebanon/
├── config/
│   ├── vat-rates.yaml           # Verified rates + effective dates
│   ├── wittholding-rates.yaml   # Verified WHT rates + conditions
│   ├── nssf-rates.yaml          # Verified contributions + ceilings
│   ├── payroll-tax-brackets.yaml # Verified progressive rates
│   ├── fx-rate-sources.yaml     # **PROFESSIONALLY APPROVED** hierarchy
│   ├── coa-template.yaml        # Validated Lebanese COA
│   ├── invoice-rules.yaml       # Mandatory fields, numbering, language
│   └── filing-calendar.yaml     # Due dates, forms, portals
├── rules/
│   ├── vat-determination.ts     # Tax code → rate, recoverability
│   ├── wittholding-determination.ts # Payment type → WHT rate
│   ├── payroll-calculation.ts   # **EXTERNAL VALIDATION REQUIRED**
│   └── fx-revaluation.ts        # **PROFESSIONAL POLICY REQUIRED**
├── forms/
│   ├── tvA-1.yaml               # VAT return mapping
│   ├── tvA-2.yaml               # Annual VAT reconciliation
│   ├── cit-return.yaml          # Corporate tax return
│   ├── wht-monthly.yaml         # WHT monthly
│   ├── wht-annual.yaml          # WHT annual
│   └── nssf-monthly.yaml        # NSSF declaration
├── reports/
│   ├── vat-report.tsx           # VAT return preview
│   ├── tax-report.tsx           # Tax provision report
│   └── payroll-register.tsx     # Payroll register for NSSF
└── test-cases/
    ├── vat-scenarios.yaml       # Approved test cases
    ├── payroll-scenarios.yaml   # Approved test cases
    └── fx-scenarios.yaml        # Approved test cases
```

### 15.2 Versioning & Governance

- **Country Pack Version:** Semantic version (e.g., `lebanon@1.2.0`)
- **Rule Effective Dating:** All rates/rules have `effectiveFrom` / `effectiveTo`
- **Change Management:** Regulatory changes → new version → regression test → staged rollout
- **Audit Trail:** Every calculation retains rule version, rate source, effective date

---

## 16. Open Blockers Requiring Owner Decision

| Blocker | Impact | Decision Needed |
|---------|--------|-----------------|
| **FX Rate Selection for Tax** | VAT, CIT, WHT, NSSF calculations all depend on this | Engage Lebanese tax advisor to define rate per tax type |
| **IAS 29 Hyperinflation** | Financial statements may require restatement; functional currency choice | Engage IFRS specialist + Lebanese auditor |
| **Electronic Invoicing Mandate** | Timeline affects MVP scope for invoicing module | Monitor Ministry decisions; decide build vs integrate |
| **Payroll Calculation Engine** | Complex NSSF, tax, benefits rules; high liability if wrong | Decide: build in-core vs integrate certified Lebanese payroll engine |
| **Chart of Accounts Template** | No single legal mandate; professional practice varies | Commission Order of CPAs to validate template |
| **Government Portal APIs** | Availability, stability, authentication method unknown | Technical spike on each portal; fallback to manual filing |

---

## 17. Source Documents to Obtain

| Document | Source | Priority |
|----------|--------|----------|
| Law 379/2001 (VAT) + all amendments | Official Gazette | 🔴 Critical |
| Law 144/2001 (Income Tax) + all amendments | Official Gazette | 🔴 Critical |
| Law 13957/1963 (NSSF) + decrees | Official Gazette | 🔴 Critical |
| Labor Law + amendments | Official Gazette | 🔴 Critical |
| BDL Circulars (FX, Sayrafa, Banking) | BDL Website | 🔴 Critical |
| Ministry of Finance VAT Circulars | MoF Website | 🔴 Critical |
| NSSF Regulations & Contribution Tables | NSSF Website | 🔴 Critical |
| Official VAT Return Forms (TVA-1, TVA-2) | MoF | 🟠 High |
| Official CIT Return Form | MoF | 🟠 High |
| Official WHT Forms | MoF | 🟠 High |
| Official NSSF Declaration Forms | NSSF | 🟠 High |
| Lebanese COA Guide (Order of CPAs) | OCF | 🟠 High |
| Tax Treaty Texts (for WHT treaty rates) | MoF / OECD | 🟡 Medium |
| E-Invoicing Technical Specifications | MoF (when published) | 🟡 Medium |

---

*This register is a living document. Every entry must progress from DISCOVERED → SOURCE_VERIFIED → PROFESSIONAL_REVIEWED → APPROVED before implementation. BLOCKED items require explicit owner decision to proceed, defer, or exclude.*