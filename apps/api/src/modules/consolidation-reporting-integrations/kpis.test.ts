import { describe, expect, it } from 'vitest';
import { KPI_CODES, computeKpis, daysInWindow, kpiCsv, outputHash, type KpiInputs } from './kpis.js';

const inputs = (over: Partial<KpiInputs> = {}): KpiInputs => ({
  currentAssets: '1500', currentLiabilities: '600', inventory: '300', totalLiabilities: '900', equity: '1800',
  revenue: '2000', costOfSales: '1200', grossProfit: '800', operatingProfit: '500', netProfit: '400',
  receivables: '400', payables: '240', days: 31, ...over,
});

describe('computeKpis', () => {
  it('works out every ratio from its parts', () => {
    const byCode = Object.fromEntries(computeKpis(inputs()).map((k) => [k.code, k]));
    expect(Object.keys(byCode)).toEqual([...KPI_CODES]);
    expect(byCode.current_ratio).toEqual({ code: 'current_ratio', unit: 'ratio', value: '2.5000', numerator: '1500.0000', denominator: '600.0000' });
    expect(byCode.quick_ratio!.value).toBe('2.0000'); // (1500 - 300) / 600
    expect(byCode.working_capital).toEqual({ code: 'working_capital', unit: 'amount', value: '900.0000', numerator: '900.0000', denominator: null });
    expect(byCode.gross_margin).toMatchObject({ unit: 'percent', value: '40.0000' });
    expect(byCode.operating_margin!.value).toBe('25.0000');
    expect(byCode.net_margin!.value).toBe('20.0000');
    expect(byCode.debt_to_equity!.value).toBe('0.5000');
    expect(byCode.receivable_days).toMatchObject({ unit: 'days', value: '6.2000' }); // 400 / 2000 x 31
    expect(byCode.payable_days!.value).toBe('6.2000'); // 240 / 1200 x 31
  });

  it('gives no value, rather than infinity, when there is nothing to divide by', () => {
    const none = computeKpis(inputs({ currentLiabilities: '0', revenue: '0', costOfSales: '0', equity: '0' }));
    for (const code of ['current_ratio', 'quick_ratio', 'gross_margin', 'net_margin', 'debt_to_equity', 'receivable_days', 'payable_days']) {
      expect(none.find((k) => k.code === code)!.value).toBeNull();
    }
    expect(none.find((k) => k.code === 'working_capital')!.value).toBe('1500.0000');
  });

  it('keeps signs: a loss is a negative margin, negative equity a negative ratio', () => {
    const loss = computeKpis(inputs({ netProfit: '-100', equity: '-450' }));
    expect(loss.find((k) => k.code === 'net_margin')!.value).toBe('-5.0000');
    expect(loss.find((k) => k.code === 'debt_to_equity')!.value).toBe('-2.0000');
  });

  it('gives only the ratios asked for, in their usual order', () => {
    expect(computeKpis(inputs(), ['net_margin', 'current_ratio']).map((k) => k.code)).toEqual(['current_ratio', 'net_margin']);
  });
});

describe('daysInWindow', () => {
  it('counts both ends', () => {
    expect(daysInWindow('2026-12-01', '2026-12-31')).toBe(31);
    expect(daysInWindow('2026-01-01', '2026-12-31')).toBe(365);
    expect(daysInWindow('2028-02-01', '2028-02-29')).toBe(29);
    expect(daysInWindow('2026-12-19', '2026-12-19')).toBe(1);
  });
});

describe('outputHash', () => {
  it('is the same for the same output and differs otherwise', () => {
    expect(outputHash({ a: 1 })).toBe(outputHash({ a: 1 }));
    expect(outputHash({ a: 1 })).not.toBe(outputHash({ a: 2 }));
    expect(outputHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('kpiCsv', () => {
  it('lists each ratio with its parts as exact decimals, and the accounts left out', () => {
    const kpis = computeKpis(inputs(), ['current_ratio', 'working_capital', 'net_margin']);
    const csv = kpiCsv({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', kpis, unclassified: ['2150', '2160'] },
      { report: 'Monthly ratios', company: 'Cedar, Trading' });
    expect(csv.startsWith('\uFEFFReport,Monthly ratios\r\nCompany,"Cedar, Trading"\r\nPeriod,2026-12-01 to 2026-12-31\r\nCurrency,USD\r\n')).toBe(true);
    expect(csv).toContain('Ratio,Value,Unit,Numerator,Denominator\r\nCurrent ratio,2.5000,ratio,1500.0000,600.0000\r\nWorking capital,900.0000,amount,900.0000,\r\nNet margin,20.0000,%,400.0000,2000.0000\r\n');
    expect(csv).toContain('Left out of current ratios (not classified),2150 2160');
  });

  it('leaves the value empty when there is nothing to divide by', () => {
    const csv = kpiCsv({ kpis: computeKpis(inputs({ revenue: '0' }), ['net_margin']), unclassified: [] }, { report: 'R', company: 'C' });
    expect(csv).toContain('Net margin,,%,400.0000,0.0000');
    expect(csv).not.toContain('Left out');
  });

  it('is worded in Arabic for an Arabic reader', () => {
    const kpis = computeKpis(inputs(), ['current_ratio', 'net_margin']);
    const csv = kpiCsv({ fromDate: '2026-12-01', toDate: '2026-12-31', currency: 'USD', kpis, unclassified: ['2150'] }, { report: 'R', company: 'C' }, 'ar');
    expect(csv).toContain('الفترة,2026-12-01 إلى 2026-12-31\r\nالعملة,USD');
    expect(csv).toContain('النسبة,القيمة,الوحدة,البسط,المقام\r\nنسبة التداول,2.5000,نسبة,1500.0000,600.0000\r\nهامش صافي الربح,20.0000,%,400.0000,2000.0000');
    expect(csv).toContain('مستبعدة من نسب التداول لأنها غير مصنفة متداولة أو غير متداولة,2150');
  });
});
