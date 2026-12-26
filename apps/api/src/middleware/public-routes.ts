/**
 * The routes anyone may call, without a token (security verification AUTHZ-01).
 * route-guards.test.ts checks these are the only routes with no permission check
 * besides a signed-in person's own account; the API description marks them as
 * needing no token.
 */
export const PUBLIC_ROUTES: readonly string[] = [
  // Signing in and recovering access: no account yet, or no token.
  'POST /api/v1/login', 'POST /api/v1/refresh', 'POST /api/v1/logout',
  'POST /api/v1/password/forgot', 'POST /api/v1/password/reset', 'POST /api/v1/email/confirm',
  // Probes, metrics (a scrape token of their own) and the API description.
  'GET /health', 'GET /health/ready', 'GET /health/startup', 'GET /metrics',
  'GET /docs', 'GET /docs/json', 'GET /docs/yaml', 'GET /docs/static/*', 'GET /docs/static/index.html', 'GET /docs/static/swagger-initializer.js',
];
