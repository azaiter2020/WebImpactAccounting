import { z } from 'zod';
import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';

// Load the repo-root .env before validating. Resolved relative to this module (src/config or
// dist/config) so it works from any working directory. Existing env vars take precedence.
// Bundled builds (the worker image) have no module URL; containers get real env vars.
if (import.meta.url) {
  loadDotenv({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)) });
}

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().default(3001),
  HOST: z.string().default('0.0.0.0'),

  // Privileged owner connection: migrations, background jobs, auth lookups, platform admin.
  DATABASE_URL: z.string().url(),
  // RLS-restricted role (no SUPERUSER/BYPASSRLS) used for all tenant requests.
  DATABASE_APP_URL: z.string().url(),
  REDIS_URL: z.string().url(),

  JWT_SECRET: z.string().min(32),
  // During a key change: the key before JWT_SECRET. Tokens it signed are still accepted until they expire
  // (the refresh token's lifetime, JWT_REFRESH_EXPIRY); new tokens use JWT_SECRET. Remove it afterwards.
  JWT_SECRET_PREVIOUS: z.string().min(32).optional(),
  JWT_ACCESS_EXPIRY: z.string().default('15m'),
  JWT_REFRESH_EXPIRY: z.string().default('7d'),
  JWT_ISSUER: z.string().default('impact-erp'),
  JWT_AUDIENCE: z.string().default('impact-erp-api'),

  ENCRYPTION_KEK: z.string().min(32),

  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  // WebAuthn (security keys, passkeys; modules/identity/webauthn.ts). A key is bound to
  // the site it was registered on: WEBAUTHN_RP_ID is that domain (default: CORS_ORIGIN's
  // host name) and WEBAUTHN_ORIGINS the web addresses allowed to use it, comma-separated
  // (default: CORS_ORIGIN). Changing the domain later makes registered keys unusable.
  WEBAUTHN_RP_ID: z.string().min(1).optional(),
  WEBAUTHN_RP_NAME: z.string().min(1).default('Impact Accounting System'),
  WEBAUTHN_ORIGINS: z.string().min(1).optional(),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  /** Requests per window: by address when signed out (signing in, above all), and per session for renewing it. */
  RATE_LIMIT_MAX: z.coerce.number().default(100),
  /** The same for each signed-in user. One screen can make over 30 requests; never less than RATE_LIMIT_MAX. */
  RATE_LIMIT_USER_MAX: z.coerce.number().default(600),
  RATE_LIMIT_WINDOW_MS: z.coerce.number().default(60000),
  /** Proxies whose X-Forwarded-For is believed: a hop count or addresses/CIDRs (utils/rate-limit-key.ts). Unset: none. */
  TRUST_PROXY: z.string().optional(),
  // Set in production: /metrics then answers only "Authorization: Bearer <token>".
  METRICS_TOKEN: z.string().min(16).optional(),

  // Where attached files are kept (services/file-storage.ts). Default: storage/attachments
  // at the repo root (ignored by git). Back it up with the database.
  ATTACHMENT_DIR: z.string().min(1).optional(),
  // directory (the default): files in ATTACHMENT_DIR. s3: an S3-compatible bucket (AWS S3,
  // MinIO); S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY are then required.
  ATTACHMENT_STORAGE: z.enum(['directory', 's3']).default('directory'),
  // Default https://s3.<S3_REGION>.amazonaws.com; for MinIO e.g. http://localhost:9000.
  S3_ENDPOINT: z.string().url().optional(),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(3).max(63).optional(),
  S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  // true: bucket in the path (MinIO and most on-prem stores); false: in the host name (AWS).
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).optional(),
  S3_PREFIX: z.string().default('attachments/'),

  // The API description and its page (/docs, /docs/json). Unset: on, except in production.
  // Read as the words true or false (z.coerce.boolean would read "false" as true).
  SWAGGER_ENABLED: z.enum(['true', 'false']).optional(),

  // Email (services/email.ts). MAIL_TRANSPORT: smtp sends through SMTP_URL; log writes
  // each email to the log instead (the default in development); none leaves emails
  // queued (the default in test and production until SMTP is set up).
  MAIL_TRANSPORT: z.enum(['none', 'log', 'smtp']).optional(),
  // Webhooks (consolidation-reporting-integrations/webhooks.ts) go only to public HTTPS
  // addresses. true also allows http and private or local addresses: for development only,
  // and refused when NODE_ENV is production.
  WEBHOOK_ALLOW_PRIVATE: z.enum(['true', 'false']).optional(),
  // e.g. smtps://user:password@smtp.example.com:465 (TLS is verified).
  SMTP_URL: z.string().url().optional(),
  MAIL_FROM: z.string().default('Impact Accounting System <no-reply@impact-erp.local>'),
  // Where links in emails point; defaults to CORS_ORIGIN (the web app).
  APP_URL: z.string().url().optional(),

  // Exchange-rate feed (modules/platform/rate-feed.ts): the registered provider to
  // load shared rates from each weekday: 'ecb' (European Central Bank reference
  // rates). Unset or 'none': no feed.
  EXCHANGE_RATE_FEED_PROVIDER: z.string().optional(),

  // PDFs (services/pdf.ts) are printed by a headless Chromium or Edge. Unset: the usual
  // install places are tried (Edge or Chrome on Windows, /usr/bin/chromium in the image).
  PDF_BROWSER_PATH: z.string().optional(),
  // true starts the browser without its sandbox: only for a host that cannot run the
  // container with docker/seccomp-chromium.json. The pages it prints have scripts off
  // and no network either way.
  PDF_BROWSER_NO_SANDBOX: z.enum(['true', 'false']).optional(),
});

/** Whether the API description is served: as set, or by default everywhere but production. */
export function swaggerEnabled(setting: 'true' | 'false' | undefined, nodeEnv: 'development' | 'test' | 'production'): boolean {
  return setting === undefined ? nodeEnv !== 'production' : setting === 'true';
}

/** The values in .env.example. That file is public: with these keys anyone can sign tokens. */
const EXAMPLE_SECRETS = [
  'your-super-secret-jwt-key-change-in-production-minimum-32-chars',
  'your-encryption-key-change-in-production-minimum-32-chars',
];

/** The secrets still at a value from .env.example, which production must not start with. */
export function exampleSecrets(env: { NODE_ENV: string; JWT_SECRET: string; JWT_SECRET_PREVIOUS?: string | undefined; ENCRYPTION_KEK: string }) {
  if (env.NODE_ENV !== 'production') return [];
  return (['JWT_SECRET', 'JWT_SECRET_PREVIOUS', 'ENCRYPTION_KEK'] as const).filter((name) => EXAMPLE_SECRETS.includes(env[name] ?? ''));
}

export type Env = Omit<z.infer<typeof EnvSchema>, 'SWAGGER_ENABLED'> & { SWAGGER_ENABLED: boolean };

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (cachedEnv) return cachedEnv;

  const result = EnvSchema.superRefine((env, ctx) => {
    for (const name of exampleSecrets(env)) {
      ctx.addIssue({ code: 'custom', path: [name], message: 'Still the public example value from .env.example: set a secret of your own' });
    }
    if (env.ATTACHMENT_STORAGE !== 's3') return;
    for (const name of ['S3_BUCKET', 'S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'] as const) {
      if (!env[name]) ctx.addIssue({ code: 'custom', path: [name], message: 'Required when ATTACHMENT_STORAGE is s3' });
    }
  }).safeParse(process.env);
  if (!result.success) {
    console.error('❌ Invalid environment variables:', result.error.flatten().fieldErrors);
    process.exit(1);
  }

  cachedEnv = { ...result.data, SWAGGER_ENABLED: swaggerEnabled(result.data.SWAGGER_ENABLED, result.data.NODE_ENV) };
  return cachedEnv;
}

export const env = getEnv();