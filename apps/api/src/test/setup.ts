import { config } from 'dotenv';
import { fileURLToPath } from 'node:url';

// Tests fire many requests from one address; don't let the rate limiter interfere.
process.env['RATE_LIMIT_MAX'] = '1000000';
process.env['LOG_LEVEL'] = process.env['LOG_LEVEL'] ?? 'error';

// Same .env the API loads (repo root). Variables already set (e.g. in CI) win.
config({ path: fileURLToPath(new URL('../../../../.env', import.meta.url)) });
