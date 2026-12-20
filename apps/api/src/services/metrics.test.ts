import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import {
  DURATION_BUCKETS, RequestMetrics, businessFamilies, cachedReader, escapeLabel, parseRedisInfo, poolFamilies, queueFamilies, redisFamilies,
  renderFamilies, replicationFamilies, routeLabel, scrapeAllowed, withTimeout,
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

  it('reports business records by status', () => {
    const text = renderFamilies(businessFamilies([
      { kind: 'journals', status: 'POSTED', count: 26 }, { kind: 'journals', status: 'SUBMITTED', count: 1 },
      { kind: 'receivable', status: 'DRAFT', count: 2 }, { kind: 'payable', status: 'POSTED', count: 3 },
      { kind: 'payroll_runs', status: 'POSTED', count: 1 }, { kind: 'production_orders', status: 'RELEASED', count: 2 }, { kind: 'users', status: 'ACTIVE', count: 15 }, { kind: 'tenants', status: 'ACTIVE', count: 9 },
    ]));
    expect(text).toContain('impact_erp_journals{status="POSTED"} 26');
    expect(text).toContain('impact_erp_journals{status="SUBMITTED"} 1');
    expect(text).toContain('impact_erp_invoices{ledger="receivable",status="DRAFT"} 2');
    expect(text).toContain('impact_erp_invoices{ledger="payable",status="POSTED"} 3');
    expect(text).toContain('impact_erp_payroll_runs{status="POSTED"} 1');
    expect(text).toContain('impact_erp_production_orders{status="RELEASED"} 2');
    expect(text).toContain('impact_erp_users{status="ACTIVE"} 15');
    expect(text).toContain('impact_erp_tenants{status="ACTIVE"} 9');
  });

  it('reads at most once per interval, and does not keep a failure', async () => {
    let clock = 0;
    let reads = 0;
    let fail = false;
    const read = cachedReader(async () => {
      reads += 1;
      if (fail) throw new Error('down');
      return reads;
    }, 60_000, () => clock);
    expect(await read()).toBe(1);
    clock = 59_999;
    expect(await read()).toBe(1);
    clock = 60_000;
    expect(await read()).toBe(2);
    clock = 200_000;
    fail = true;
    await expect(read()).rejects.toThrow('down');
    fail = false;
    expect(await read()).toBe(4);
    expect(reads).toBe(4);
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

describe('Redis and replication', () => {
  const INFO = '# Server\r\nredis_version:7.2.4\r\nuptime_in_seconds:3600\r\n\r\n# Clients\r\nconnected_clients:7\r\nblocked_clients:0\r\n'
    + '# Memory\r\nused_memory:1048576\r\nmaxmemory:0\r\n# Stats\r\nevicted_keys:3\r\nrejected_connections:0\r\n'
    + '# Replication\r\nrole:master\r\nconnected_slaves:1\r\n';

  it('reads INFO and reports Redis health', () => {
    const info = parseRedisInfo(INFO);
    expect(info['redis_version']).toBe('7.2.4');
    expect(info['connected_clients']).toBe('7');
    const text = renderFamilies(redisFamilies(info, 0.0012));
    expect(text).toMatch(/^redis_up 1$/m);
    expect(text).toMatch(/^redis_ping_seconds 0\.0012$/m);
    expect(text).toMatch(/^redis_connected_clients 7$/m);
    expect(text).toMatch(/^redis_memory_used_bytes 1048576$/m);
    expect(text).toMatch(/^redis_memory_max_bytes 0$/m);
    expect(text).toMatch(/^# TYPE redis_evicted_keys_total counter$/m);
    expect(text).toMatch(/^redis_evicted_keys_total 3$/m);
    expect(text).toMatch(/^redis_role\{role="master"\} 1$/m);
    expect(text).toMatch(/^redis_connected_replicas 1$/m);
    expect(text).not.toContain('redis_master_link_up');
  });

  it('says whether a Redis replica is linked, and only redis_up 0 when Redis did not answer', () => {
    expect(renderFamilies(redisFamilies(parseRedisInfo('role:slave\nmaster_link_status:down\n'), 0.001))).toMatch(/^redis_master_link_up 0$/m);
    expect(renderFamilies(redisFamilies(null, null))).toBe('# HELP redis_up Whether Redis answered INFO and PING for this scrape.\n# TYPE redis_up gauge\nredis_up 0\n');
  });

  it('reports database replication, leaving out lags nobody reported', () => {
    const primary = renderFamilies(replicationFamilies({ standby: false, replicas: 2, maxReplicaLagSeconds: 0.25, replayDelaySeconds: null }));
    expect(primary).toMatch(/^pg_standby 0$/m);
    expect(primary).toMatch(/^pg_replication_replicas 2$/m);
    expect(primary).toMatch(/^pg_replication_lag_seconds 0\.25$/m);
    expect(primary).not.toContain('pg_replay_delay_seconds');
    const alone = renderFamilies(replicationFamilies({ standby: false, replicas: 0, maxReplicaLagSeconds: null, replayDelaySeconds: null }));
    expect(alone).not.toContain('pg_replication_lag_seconds');
    const standby = renderFamilies(replicationFamilies({ standby: true, replicas: 0, maxReplicaLagSeconds: null, replayDelaySeconds: 4 }));
    expect(standby).toMatch(/^pg_standby 1$/m);
    expect(standby).toMatch(/^pg_replay_delay_seconds 4$/m);
  });

  it('gives up on a stalled read instead of holding the scrape', async () => {
    await expect(withTimeout(new Promise(() => {}), 20, 'Redis PING')).rejects.toThrow('Redis PING took longer than 20 ms');
    await expect(withTimeout(Promise.resolve('PONG'), 20, 'Redis PING')).resolves.toBe('PONG');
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
    expect(text).toMatch(/^impact_erp_business_metrics_up 1$/m);
    expect(text).toMatch(/^impact_erp_tenants\{status="ACTIVE"\} [1-9]\d*$/m);
    expect(text).toMatch(/^impact_erp_users\{status="ACTIVE"\} [1-9]\d*$/m);
    expect(text).toMatch(/^impact_erp_up 1$/m);
  });

  it('reports Redis and database replication', async () => {
    const text = (await app.inject({ method: 'GET', url: '/metrics' })).body;
    expect(text).toMatch(/^redis_up 1$/m);
    expect(text).toMatch(/^redis_ping_seconds \d/m);
    expect(text).toMatch(/^redis_connected_clients [1-9]\d*$/m);
    expect(text).toMatch(/^redis_memory_used_bytes [1-9]\d*$/m);
    expect(text).toMatch(/^redis_role\{role="(master|slave)"\} 1$/m);
    expect(text).toMatch(/^impact_erp_replication_metrics_up 1$/m);
    expect(text).toMatch(/^pg_standby 0$/m);
    expect(text).toMatch(/^pg_replication_replicas \d+$/m);
  });
});
