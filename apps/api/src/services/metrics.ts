import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Prometheus metrics in the text exposition format (version 0.0.4), without a client library.
 *
 * Requests are counted by method, route template and status, and timed in a histogram, so
 * dashboards get rate, errors and duration per endpoint (docs/phase-0/08_DEPLOYMENT_OPERATIONS.md
 * §6.2). The route is the registered template (/api/v1/entities/:entityId/journals), never the
 * URL itself: ids of tenants and records stay out of the metrics, and the series stay few.
 */

/** Upper bounds, in seconds, of the request duration buckets (the API targets p95 < 0.2 s). */
export const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 3, 5, 10] as const;

type Labels = Record<string, string>;

interface RequestSeries {
  labels: Labels;
  count: number;
  sum: number;
  buckets: number[];
}

/** A gauge or counter value to print: name, help, type and its samples. */
export interface Family {
  name: string;
  help: string;
  type: 'counter' | 'gauge' | 'histogram';
  samples: { labels?: Labels; value: number; suffix?: string }[];
}

/** Escapes a label value: backslash, double quote and newline. */
export function escapeLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function labelText(labels: Labels | undefined): string {
  const entries = Object.entries(labels ?? {});
  return entries.length ? `{${entries.map(([k, v]) => `${k}="${escapeLabel(v)}"`).join(',')}}` : '';
}

function numberText(value: number): string {
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return '+Inf';
  if (value === -Infinity) return '-Inf';
  return String(value);
}

/** The text of metric families, each with its HELP and TYPE lines. */
export function renderFamilies(families: Family[]): string {
  const lines: string[] = [];
  for (const family of families) {
    lines.push(`# HELP ${family.name} ${family.help.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`);
    lines.push(`# TYPE ${family.name} ${family.type}`);
    for (const sample of family.samples) {
      lines.push(`${family.name}${sample.suffix ?? ''}${labelText(sample.labels)} ${numberText(sample.value)}`);
    }
  }
  return lines.join('\n') + '\n';
}

/** Request counts and durations, by method, route template and status. */
export class RequestMetrics {
  private readonly series = new Map<string, RequestSeries>();

  record(method: string, route: string, status: number, seconds: number): void {
    const labels = { method, route, status: String(status) };
    const key = `${method} ${route} ${status}`;
    let entry = this.series.get(key);
    if (!entry) {
      entry = { labels, count: 0, sum: 0, buckets: DURATION_BUCKETS.map(() => 0) };
      this.series.set(key, entry);
    }
    entry.count += 1;
    entry.sum += seconds;
    DURATION_BUCKETS.forEach((bound, i) => {
      if (seconds <= bound) entry.buckets[i]! += 1;
    });
  }

  families(): Family[] {
    const all = [...this.series.values()].sort((a, b) =>
      `${a.labels['route']} ${a.labels['method']} ${a.labels['status']}`.localeCompare(`${b.labels['route']} ${b.labels['method']} ${b.labels['status']}`));
    return [
      {
        name: 'http_requests_total', help: 'HTTP requests answered, by method, route template and status.', type: 'counter',
        samples: all.map((s) => ({ labels: s.labels, value: s.count })),
      },
      {
        name: 'http_request_duration_seconds', help: 'Time to answer HTTP requests, by method, route template and status.', type: 'histogram',
        samples: all.flatMap((s) => [
          ...DURATION_BUCKETS.map((bound, i) => ({ suffix: '_bucket', labels: { ...s.labels, le: String(bound) }, value: s.buckets[i]! })),
          { suffix: '_bucket', labels: { ...s.labels, le: '+Inf' }, value: s.count },
          { suffix: '_sum', labels: s.labels, value: Number(s.sum.toFixed(6)) },
          { suffix: '_count', labels: s.labels, value: s.count },
        ]),
      },
    ];
  }
}

/** The route a request matched, as registered; 'unmatched' when none did (a 404). */
export function routeLabel(template: string | undefined): string {
  return template && template.length > 0 ? template : 'unmatched';
}

export interface PoolSnapshot { total: number; idle: number; waiting: number; max: number }

/** Connections of each database pool: in use, idle, waiting for one, and the most it opens. */
export function poolFamilies(pools: Record<string, PoolSnapshot>): Family[] {
  const names = Object.keys(pools).sort();
  return [
    {
      name: 'pg_pool_connections', help: 'Database pool connections by state: active (in use), idle, waiting (requests queued for one).', type: 'gauge',
      samples: names.flatMap((pool) => {
        const p = pools[pool]!;
        return [
          { labels: { pool, state: 'active' }, value: p.total - p.idle },
          { labels: { pool, state: 'idle' }, value: p.idle },
          { labels: { pool, state: 'waiting' }, value: p.waiting },
        ];
      }),
    },
    {
      name: 'pg_pool_max_connections', help: 'The most connections each database pool opens.', type: 'gauge',
      samples: names.map((pool) => ({ labels: { pool }, value: pools[pool]!.max })),
    },
  ];
}

export interface QueueSnapshot {
  name: string; queued: number; active: number; deferred: number; failed: number; oldestReadySeconds: number | null;
}

/** Background job queues: jobs by state, failed jobs kept, and how long the oldest ready job has waited. */
export function queueFamilies(queues: QueueSnapshot[]): Family[] {
  const sorted = [...queues].sort((a, b) => a.name.localeCompare(b.name));
  return [
    {
      name: 'queue_depth', help: 'Background jobs waiting or running, by queue and state.', type: 'gauge',
      samples: sorted.flatMap((q) => (['queued', 'active', 'deferred'] as const).map((state) => ({ labels: { queue_name: q.name, state }, value: q[state] }))),
    },
    {
      name: 'queue_failed_jobs', help: 'Failed background jobs kept in each queue.', type: 'gauge',
      samples: sorted.map((q) => ({ labels: { queue_name: q.name }, value: q.failed })),
    },
    {
      name: 'queue_oldest_ready_seconds', help: 'How long the oldest job ready to run has waited, by queue (0 when none waits).', type: 'gauge',
      samples: sorted.map((q) => ({ labels: { queue_name: q.name }, value: q.oldestReadySeconds ?? 0 })),
    },
  ];
}

/**
 * Whether the scrape may read the metrics: always when no token is configured; otherwise only
 * with "Authorization: Bearer <token>". Compared in constant time.
 */
export function scrapeAllowed(configured: string | undefined, authorization: string | undefined): boolean {
  if (!configured) return true;
  const given = /^Bearer (.+)$/.exec(authorization ?? '')?.[1] ?? '';
  // Hashing first gives equal lengths, which timingSafeEqual needs.
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(given), digest(configured));
}

/** One row of the business counts: which records, their status, how many. */
export interface BusinessCount { kind: string; status: string; count: number }

/**
 * Counts of business records by status, read from the database (so they cover the API and the
 * worker, and survive restarts). Platform-wide: no tenant label, so no tenant ids in the metrics.
 */
export const BUSINESS_COUNTS_SQL = `
  SELECT 'journals' AS kind, status, count(*)::int AS count FROM journal_header GROUP BY status
  UNION ALL SELECT 'receivable', status, count(*)::int FROM ar_invoice GROUP BY status
  UNION ALL SELECT 'payable', status, count(*)::int FROM ap_invoice GROUP BY status
  UNION ALL SELECT 'payroll_runs', status, count(*)::int FROM payroll_run GROUP BY status
  UNION ALL SELECT 'users', status, count(*)::int FROM "user" GROUP BY status
  UNION ALL SELECT 'tenants', status, count(*)::int FROM tenant GROUP BY status`;

export function businessFamilies(rows: BusinessCount[]): Family[] {
  const of = (kind: string) => rows.filter((r) => r.kind === kind).sort((a, b) => a.status.localeCompare(b.status));
  const invoices = [...of('receivable'), ...of('payable')];
  return [
    {
      name: 'impact_erp_journals', help: 'Journals by status (POSTED counts every posted journal; SUBMITTED and APPROVED wait for someone).', type: 'gauge',
      samples: of('journals').map((r) => ({ labels: { status: r.status }, value: r.count })),
    },
    {
      name: 'impact_erp_invoices', help: 'Customer (receivable) and supplier (payable) invoices by status.', type: 'gauge',
      samples: invoices.map((r) => ({ labels: { ledger: r.kind, status: r.status }, value: r.count })),
    },
    {
      name: 'impact_erp_payroll_runs', help: 'Payroll runs by status.', type: 'gauge',
      samples: of('payroll_runs').map((r) => ({ labels: { status: r.status }, value: r.count })),
    },
    {
      name: 'impact_erp_users', help: 'User accounts by status.', type: 'gauge',
      samples: of('users').map((r) => ({ labels: { status: r.status }, value: r.count })),
    },
    {
      name: 'impact_erp_tenants', help: 'Tenants by status.', type: 'gauge',
      samples: of('tenants').map((r) => ({ labels: { status: r.status }, value: r.count })),
    },
  ];
}

/**
 * Reads at most once per `ttlMs`: a scrape every few seconds must not count the tables each
 * time. A failed read is not cached, and the caller is told so.
 */
export function cachedReader<T>(read: () => Promise<T>, ttlMs: number, now: () => number = Date.now) {
  let cached: { at: number; value: T } | null = null;
  return async (): Promise<T> => {
    if (cached && now() - cached.at < ttlMs) return cached.value;
    const value = await read();
    cached = { at: now(), value };
    return value;
  };
}
