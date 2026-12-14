import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  DURATION_BUCKETS, RequestMetrics, escapeLabel, poolFamilies, queueFamilies, renderFamilies, routeLabel, scrapeAllowed,
} from './metrics.js';
import { TestData, call, integrationEnabled, login, startApp, type TestTenant } from '../test/fixtures.js';

describe('Prometheus text', () => {
  it('prints HELP, TYPE and samples, with label values escaped', () => {
    expect(escapeLabel('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd');
    expect(renderFamilies([
      { name: 'x_total', help: 'Things.', type: 'counter', samples: [{ value: 2 }, { labels: { k: 'say "hi"' }, value: 1.5 }] },
    ])).toBe('# HELP x_total Things.\n# TYPE x_total counter\nx_total 2\nx_total{k="say \\"hi\\""} 1.5\n');
  });

  it('counts requests and fills cumulative duration buckets', () => {
    const metrics = new RequestMetrics();
    metrics.record('GET', '/api/v1/entities/:entityId/journals', 200, 0.004);
    metrics.record('GET', '/api/v1/entities/:entityId/journals', 200, 0.15);
    metrics.record('GET', '/api/v1/entities/:entityId/journals', 500, 12);
    const text = renderFamilies(metrics.families());
    const ok = 'method="GET",route="/api/v1/entities/:entityId/journals",status="200"';
    expect(text).toContain(`http_requests_total{${ok}} 2`);
    expect(text).toContain('http_requests_total{method="GET",route="/api/v1/entities/:entityId/journals",status="500"} 1');
    expect(text).toContain(`http_request_duration_seconds_bucket{${ok},le="0.005"} 1`);
    expect(text).toContain(`http_request_duration_seconds_bucket{${ok},le="0.1"} 1`);
    expect(text).toContain(`http_request_duration_seconds_bucket{${ok},le="0.2"} 2`);
    expect(text).toContain(`http_request_duration_seconds_bucket{${ok},le="+Inf"} 2`);
    expect(text).toContain(`http_request_duration_seconds_sum{${ok}} 0.154`);
    expect(text).toContain(`http_request_duration_seconds_count{${ok}} 2`);
    // A request slower than every bound counts only in +Inf.
    expect(text).toContain(`le="${DURATION_BUCKETS.at(-1)}"} 0`);
    expect(text.match(/^# TYPE /gm)).toHaveLength(2);
  });

  it('labels a request that matched no route as unmatched', () => {
    expect(routeLabel(undefined)).toBe('unmatched');
    expect(routeLabel('')).toBe('unmatched');
    expect(routeLabel('/health')).toBe('/health');
  });

  it('reports pools and queues', () => {
    const pools = renderFamilies(poolFamilies({ app: { total: 7, idle: 3, waiting: 1, max: 20 } }));
    expect(pools).toContain('pg_pool_connections{pool="app",state="active"} 4');
    expect(pools).toContain('pg_pool_connections{pool="app",state="waiting"} 1');
    expect(pools).toContain('pg_pool_max_connections{pool="app"} 20');
    const queues = renderFamilies(queueFamilies([{ name: 'report_run', queued: 3, active: 1, deferred: 0, failed: 2, oldestReadySeconds: null }]));
    expect(queues).toContain('queue_depth{queue_name="report_run",state="queued"} 3');
    expect(queues).toContain('queue_failed_jobs{queue_name="report_run"} 2');
    expect(queues).toContain('queue_oldest_ready_seconds{queue_name="report_run"} 0');
  });

  it('lets any scrape in without a token, and only the right bearer token with one', () => {
    expect(scrapeAllowed(undefined, undefined)).toBe(true);
    const token = 'scrape-token-0123456789';
    expect(scrapeAllowed(token, `Bearer ${token}`)).toBe(true);
    expect(scrapeAllowed(token, undefined)).toBe(false);
    expect(scrapeAllowed(token, token)).toBe(false);
    expect(scrapeAllowed(token, `Bearer ${token}x`)).toBe(false);
    expect(scrapeAllowed(token, 'Bearer ')).toBe(false);
  });
});

describe.skipIf(!integrationEnabled)('the /metrics endpoint', () => {
  let app: FastifyInstance;
  let data: TestData;
  let T: TestTenant;
  let token: string;

  beforeAll(async () => {
    app = await startApp();
    data = new TestData();
    T = await data.tenant('metrics');
    token = (await login(app, (await data.user('metrics-admin', { tenant: T, role: 'tenant_admin' })).email)).accessToken;
  });

  afterAll(async () => {
    await app?.close();
    await data?.cleanup();
  });

  it('counts requests by route template, never by the ids in the URL', async () => {
    expect((await call(app, 'GET', `/entities/${T.entityId}/accounts`, { token })).status).toBe(200);
    expect((await call(app, 'GET', `/entities/${T.entityId}/accounts`)).status).toBe(401);
    await app.inject({ method: 'GET', url: '/no/such/route' });

    const res = await app.inject({ method: 'GET', url: '/metrics' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/plain; version=0\.0\.4/);
    const text = res.body;
    expect(text).toMatch(/^http_requests_total\{method="GET",route="\/api\/v1\/entities\/:entityId\/accounts",status="200"\} [1-9]/m);
    expect(text).toMatch(/^http_requests_total\{method="GET",route="\/api\/v1\/entities\/:entityId\/accounts",status="401"\} [1-9]/m);
    expect(text).toMatch(/^http_requests_total\{method="GET",route="unmatched",status="404"\} [1-9]/m);
    expect(text).not.toContain(T.entityId);
    expect(text).not.toContain(T.tenantId);
    // The scrape itself is not counted.
    expect(text).not.toContain('route="/metrics"');
  });

  it('reports the database pools and the job queues', async () => {
    const text = (await app.inject({ method: 'GET', url: '/metrics' })).body;
    expect(text).toMatch(/^pg_pool_max_connections\{pool="app"\} 20$/m);
    expect(text).toMatch(/^pg_pool_connections\{pool="system",state="idle"\} \d+$/m);
    expect(text).toMatch(/^queue_depth\{queue_name="report_run",state="queued"\} \d+$/m);
    expect(text).not.toContain('__pgboss');
    expect(text).toMatch(/^impact_erp_queue_metrics_up 1$/m);
    expect(text).toMatch(/^impact_erp_up 1$/m);
  });
});
