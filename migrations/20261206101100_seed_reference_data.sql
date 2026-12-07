-- Migration: Seed Reference Data
-- Version: 20261206101100
-- Created: 2026-12-06

-- UP migration

-- Seed currencies
INSERT INTO currency (code, name_en, name_ar, symbol, minor_units, precision, is_active, is_base) VALUES
  ('USD', 'US Dollar', 'دولار أمريكي', '$', 2, 4, true, false),
  ('LBP', 'Lebanese Pound', 'ليرة لبنانية', 'ل.ل.', 0, 4, true, true),
  ('EUR', 'Euro', 'يورو', '€', 2, 4, true, false),
  ('GBP', 'British Pound', 'جنيه إسترليني', '£', 2, 4, true, false),
  ('SAR', 'Saudi Riyal', 'ريال سعودي', 'ر.س', 2, 4, true, false),
  ('AED', 'UAE Dirham', 'درهم إماراتي', 'د.إ', 2, 4, true, false),
  ('KWD', 'Kuwaiti Dinar', 'دينار كويتي', 'د.ك', 3, 6, true, false),
  ('QAR', 'Qatari Riyal', 'ريال قطري', 'ر.ق', 2, 4, true, false),
  ('BHD', 'Bahraini Dinar', 'دينار بحريني', 'ب.د', 3, 6, true, false),
  ('OMR', 'Omani Rial', 'ريال عماني', 'ر.ع', 3, 6, true, false),
  ('JOD', 'Jordanian Dinar', 'دينار أردني', 'د.أ', 3, 6, true, false),
  ('EGP', 'Egyptian Pound', 'جنيه مصري', 'ج.م', 2, 4, true, false),
  ('TRY', 'Turkish Lira', 'ليرة تركية', '₺', 2, 4, true, false),
  ('CHF', 'Swiss Franc', 'فرنك سويسري', 'CHF', 2, 4, true, false),
  ('CNY', 'Chinese Yuan', '人民币', '¥', 2, 4, true, false),
  ('JPY', 'Japanese Yen', 'ين ياباني', '¥', 0, 4, true, false)
ON CONFLICT (code) DO UPDATE SET
  name_en = EXCLUDED.name_en,
  name_ar = EXCLUDED.name_ar,
  symbol = EXCLUDED.symbol,
  minor_units = EXCLUDED.minor_units,
  precision = EXCLUDED.precision,
  is_active = EXCLUDED.is_active,
  is_base = EXCLUDED.is_base;

-- Seed default plans
INSERT INTO plan (id, name, description, features, limits, price_monthly_cents) VALUES
  ('STARTER', 'Starter', 'Basic accounting for small businesses',
   '{"accounting":true,"ar":true,"ap":true}',
   '{"users":5,"entities":1}', 0),
  ('PROFESSIONAL', 'Professional', 'Full ERP for growing businesses',
   '{"accounting":true,"ar":true,"ap":true,"inventory":true,"assets":true,"projects":true}',
   '{"users":25,"entities":5}', 29900),
  ('ENTERPRISE', 'Enterprise', 'Complete ERP for large organizations',
   '{"all":true}', '{"users":-1,"entities":-1}', 99900)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  features = EXCLUDED.features,
  limits = EXCLUDED.limits,
  price_monthly_cents = EXCLUDED.price_monthly_cents;

-- Seed system roles
INSERT INTO role (id, name, description, is_system) VALUES
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0001', 'platform_operator', 'Platform operations', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0002', 'tenant_admin', 'Tenant administration', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0003', 'finance_director', 'Finance director/controller', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0004', 'chief_accountant', 'Chief accountant', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0005', 'general_accountant', 'General accountant', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0006', 'ap_clerk', 'AP clerk', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0007', 'ar_clerk', 'AR clerk', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0008', 'cashier', 'Cashier/treasury', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0009', 'procurement_officer', 'Procurement officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0010', 'sales_officer', 'Sales officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0011', 'warehouse_operator', 'Warehouse operator', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0012', 'payroll_officer', 'Payroll officer', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0013', 'auditor', 'Auditor/read-only', true),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaa0014', 'executive', 'Executive', true)
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  description = EXCLUDED.description,
  is_system = EXCLUDED.is_system;

-- Seed all permissions
INSERT INTO permission (module, action, description) VALUES
  -- Platform
  ('platform','tenant.configure','Manage tenant settings'),
  ('platform','tenant.lifecycle','Manage tenant lifecycle'),
  ('platform','user.manage','Manage platform users'),
  -- Organization
  ('organization','entity.create','Create legal entities'),
  ('organization','entity.read','Read legal entities'),
  ('organization','entity.update','Update legal entities'),
  ('organization','entity.delete','Delete legal entities'),
  ('organization','period.manage','Manage fiscal periods'),
  ('organization','period.close','Close fiscal periods'),
  ('organization','period.reopen','Reopen fiscal periods'),
  ('organization','branch.create','Create branches'),
  ('organization','branch.read','Read branches'),
  ('organization','branch.update','Update branches'),
  ('organization','branch.delete','Delete branches'),
  ('organization','dimension.create','Create dimensions'),
  ('organization','dimension.read','Read dimensions'),
  ('organization','dimension.update','Update dimensions'),
  ('organization','dimension.delete','Delete dimensions'),
  -- Identity
  ('identity','user.create','Create users'),
  ('identity','user.read','Read users'),
  ('identity','user.update','Update users'),
  ('identity','user.delete','Delete users'),
  ('identity','role.assign','Assign roles'),
  ('identity','permission.manage','Manage permissions'),
  ('identity','role.create','Create roles'),
  ('identity','role.read','Read roles'),
  ('identity','role.update','Update roles'),
  ('identity','role.delete','Delete roles'),
  -- Accounting
  ('accounting','coa.manage','Manage chart of accounts'),
  ('accounting','journal.create','Create journal entries'),
  ('accounting','journal.read','Read journal entries'),
  ('accounting','journal.update','Update journal entries'),
  ('accounting','journal.delete','Delete journal entries'),
  ('accounting','journal.submit','Submit journal for approval'),
  ('accounting','journal.approve','Approve journal entries'),
  ('accounting','journal.post','Post journal entries'),
  ('accounting','journal.reverse','Reverse journal entries'),
  ('accounting','period.close','Close accounting periods'),
  ('accounting','period.reopen','Reopen accounting periods'),
  ('accounting','report.view','View financial reports'),
  ('accounting','report.export','Export financial reports'),
  ('accounting','postingrule.create','Create posting rules'),
  ('accounting','postingrule.read','Read posting rules'),
  ('accounting','postingrule.update','Update posting rules'),
  ('accounting','postingrule.delete','Delete posting rules'),
  -- AR
  ('ar','customer.create','Create customers'),
  ('ar','customer.read','Read customers'),
  ('ar','customer.update','Update customers'),
  ('ar','invoice.create','Create invoices'),
  ('ar','invoice.read','Read invoices'),
  ('ar','invoice.approve','Approve invoices'),
  ('ar','receipt.create','Create receipts'),
  ('ar','receipt.allocate','Allocate receipts'),
  -- AP
  ('ap','supplier.create','Create suppliers'),
  ('ap','supplier.read','Read suppliers'),
  ('ap','supplier.update','Update suppliers'),
  ('ap','invoice.create','Create supplier invoices'),
  ('ap','invoice.read','Read supplier invoices'),
  ('ap','invoice.approve','Approve supplier invoices'),
  ('ap','payment.create','Create payments'),
  ('ap','payment.release','Release payments'),
  ('cash','account.manage','Manage cash accounts'),
  ('accounting','reconcile','Reconcile subledgers'),
  ('inventory','item.create','Create inventory items'),
  ('inventory','item.read','Read inventory items'),
  ('inventory','warehouse.manage','Manage warehouses'),
  ('inventory','warehouse.read','Read warehouses'),
  ('inventory','movement.create','Create inventory movements'),
  ('inventory','reconcile','Reconcile inventory'),
  ('sales','order.create','Create sales orders'),
  ('purchase','order.create','Create purchase orders'),
  ('assets','category.manage','Manage asset categories'),
  ('assets','asset.create','Create fixed assets'),
  ('assets','asset.read','Read fixed assets'),
  ('assets','depreciation.run','Run fixed asset depreciation'),
  ('tax','transaction.create','Create tax transactions'),
  ('tax','report.read','Read tax reports'),
  ('payroll','employee.manage','Manage payroll employees'),
  ('payroll','run.create','Create payroll runs'),
  ('projects','project.manage','Manage projects'),
  ('projects','project.read','Read projects'),
  ('budget','manage','Manage budgets'),
  ('consolidation','group.manage','Manage consolidation groups'),
  ('consolidation','group.read','Read consolidation groups'),
  ('consolidation','run.create','Create consolidation runs'),
  ('consolidation','elimination.manage','Manage consolidation eliminations'),
  ('report','definition.manage','Manage report definitions'),
  ('report','schedule.manage','Manage report schedules'),
  ('report','run.create','Run reports'),
  ('integration','webhook.manage','Manage integration webhooks'),
  ('integration','import.create','Create data imports'),
  ('integration','export.create','Create data exports'),
  -- Master Data
  ('masterdata','currency.create','Create currencies'),
  ('masterdata','currency.read','Read currencies'),
  ('masterdata','currency.update','Update currencies'),
  ('masterdata','currency.delete','Delete currencies'),
  ('masterdata','exchangerate.create','Create exchange rates'),
  ('masterdata','exchangerate.read','Read exchange rates'),
  ('masterdata','exchangerate.update','Update exchange rates'),
  ('masterdata','exchangerate.delete','Delete exchange rates'),
  ('masterdata','taxcode.create','Create tax codes'),
  ('masterdata','taxcode.read','Read tax codes'),
  ('masterdata','taxcode.update','Update tax codes'),
  ('masterdata','taxcode.delete','Delete tax codes')
ON CONFLICT (module, action) DO UPDATE SET
  description = EXCLUDED.description;

-- Assign all permissions to system roles
INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
SELECT r.id, p.id, 'GLOBAL', '00000000-0000-0000-0000-000000000000', r.id, NOW()
FROM role r
CROSS JOIN permission p
WHERE r.is_system = true
ON CONFLICT DO NOTHING;

-- DOWN migration
-- DOWN
-- Reference data will be cleaned up when tables are dropped
-- No specific rollback needed for seed data