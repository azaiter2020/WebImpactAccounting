/**
 * Figures for the load test (load.test.ts) and the targets they are held to
 * (docs/phase-1/04_PENDING_DECISIONS.md, PD-011): API p95 under 200 ms, journal
 * posting p95 under 500 ms, report generation p95 under 3 s.
 */
export type Kind = 'api' | 'posting' | 'report';

export const TARGET_P95_MS: Record<Kind, number> = { api: 200, posting: 500, report: 3000 };

/** The p-th percentile (0-100) of the samples, nearest rank. */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return Number.NaN;
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export interface Row { name: string; kind: Kind; count: number; errors: number; p50: number; p95: number; p99: number; max: number; target: number; ok: boolean }

/** One row per measured call: its percentiles against its kind's target; any error fails it. */
export function summarize(name: string, kind: Kind, samples: readonly number[], errors: number): Row {
  const p95 = percentile(samples, 95);
  const target = TARGET_P95_MS[kind];
  return {
    name, kind, count: samples.length, errors,
    p50: percentile(samples, 50), p95, p99: percentile(samples, 99), max: samples.length ? Math.max(...samples) : Number.NaN,
    target, ok: errors === 0 && samples.length > 0 && p95 < target,
  };
}

/** A plain-text table of the rows. */
export function table(rows: readonly Row[]): string {
  const ms = (v: number) => (Number.isFinite(v) ? `${Math.round(v)}` : '-');
  const head = ['call', 'kind', 'n', 'errors', 'p50', 'p95', 'p99', 'max', 'target p95', ''];
  const body = rows.map((r) => [r.name, r.kind, String(r.count), String(r.errors), ms(r.p50), ms(r.p95), ms(r.p99), ms(r.max), `< ${r.target}`, r.ok ? 'ok' : 'OVER']);
  const widths = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)));
  return [head, ...body].map((cells) => cells.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd()).join('\n');
}
