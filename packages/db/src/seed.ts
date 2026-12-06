import { Pool } from 'pg';
import { createCurrencyCode } from '@impact-erp/domain';

function getPool() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
  });
}

async function seedReferenceData(): Promise<void> {
  const pool = getPool();
  const client = await pool.connect();

  try {
    console.log('🌱 Seeding reference data...');

    await client.query('BEGIN');

    // Seed currencies
    await client.query(`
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
        ('JPY', 'Japanese Yen', 'ين ياباني', '¥', 0, 4, true, false),
        ('CHF', 'Swiss Franc', 'فرنك سويسري', 'CHF', 2, 4, true, false)
      ON CONFLICT (code) DO UPDATE SET
        name_en = EXCLUDED.name_en,
        name_ar = EXCLUDED.name_ar,
        symbol = EXCLUDED.symbol,
        minor_units = EXCLUDED.minor_units,
        precision = EXCLUDED.precision,
        is_active = EXCLUDED.is_active,
        is_base = EXCLUDED.is_base
    `);
    console.log('  ✅ Currencies seeded');

    // Seed default plans
    await client.query(`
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
        price_monthly_cents = EXCLUDED.price_monthly_cents
    `);
    console.log('  ✅ Plans seeded');

    // Seed system roles
    await client.query(`
      INSERT INTO role (id, name, description, is_system) VALUES
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1', 'platform_operator', 'Platform operations', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2', 'tenant_admin', 'Tenant administration', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa3', 'finance_director', 'Finance director/controller', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa4', 'chief_accountant', 'Chief accountant', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa5', 'general_accountant', 'General accountant', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa6', 'ap_clerk', 'AP clerk', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa7', 'ar_clerk', 'AR clerk', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa8', 'cashier', 'Cashier/treasury', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa9', 'procurement_officer', 'Procurement officer', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa10', 'sales_officer', 'Sales officer', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa11', 'warehouse_operator', 'Warehouse operator', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa12', 'payroll_officer', 'Payroll officer', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa13', 'auditor', 'Auditor/read-only', true),
        ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa14', 'executive', 'Executive', true)
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        description = EXCLUDED.description,
        is_system = EXCLUDED.is_system
    `);
    console.log('  ✅ System roles seeded');

    // Seed all permissions
    await client.query(`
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
        -- Identity
        ('identity','user.create','Create users'),
        ('identity','user.read','Read users'),
        ('identity','user.update','Update users'),
        ('identity','user.delete','Delete users'),
        ('identity','role.assign','Assign roles'),
        ('identity','permission.manage','Manage permissions'),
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
        ('ap','payment.release','Release payments')
      ON CONFLICT (module, action) DO UPDATE SET
        description = EXCLUDED.description
    `);
    console.log('  ✅ Permissions seeded');

    // Assign all permissions to system roles
    await client.query(`
      INSERT INTO role_permission (role_id, permission_id, scope_type, scope_id, granted_by, granted_at)
      SELECT r.id, p.id, 'GLOBAL', NULL, r.id, NOW()
      FROM role r
      CROSS JOIN permission p
      WHERE r.is_system = true
      ON CONFLICT DO NOTHING
    `);
    console.log('  ✅ Role-permission assignments seeded');

    await client.query('COMMIT');
    console.log('✅ Reference data seeding completed successfully');
  } catch (error) {
    await getPool().query('ROLLBACK');
    console.error('❌ Seeding failed:', error);
    throw error;
  } finally {
    await getPool().end();
  }
}

function getPool() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required');
  }
  return new Pool({
    connectionString: databaseUrl,
    max: 10,
  });
}

async function main(): Promise<void> {
  try {
    await seedReferenceData();
    console.log('✅ Seeding completed successfully');
  } catch (error) {
    console.error('❌ Seeding failed:', error);
    process.exit(1);
  }
}

main().catch(error => {
  console.error('❌ Seeding failed:', error);
  process.exit(1);
});