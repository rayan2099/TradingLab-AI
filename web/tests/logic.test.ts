import { describe, expect, it, vi } from 'vitest';
vi.mock('server-only', () => ({}));
import { exportCsv } from '../src/lib/export';
import { totalIn } from '../src/lib/fx';
import { CONDITIONS, LIMITS, ranged, simpleSpec, specDiff, stable, type SimpleSpec } from '../src/lib/spec';
import { readFileSync } from 'node:fs';

const spec = {
  tf: '15m',
  conditions: [{ id: 'a', role: 'trigger', type: 'close_above_prior_high', n: 8 }],
  stop: { type: 'signal_low', ticks: 1 },
  target_r: 2,
  max_bars: 12,
} as unknown as SimpleSpec;

describe('strategy rules', () => {
  it('accepts a valid rule set and refuses anything outside the language', () => {
    expect(simpleSpec.safeParse(spec).success).toBe(true);
    for (const bad of [
      { ...spec, tf: '5m' },
      { ...spec, code: 'import os' },
      { ...spec, conditions: [] },
      { ...spec, conditions: [{ ...spec.conditions[0], role: 'confirm' }] },
      { ...spec, conditions: [{ ...spec.conditions[0], n: 1 }] },
      { ...spec, conditions: [{ ...spec.conditions[0], n: 8.5 }] },
      { ...spec, conditions: [{ ...spec.conditions[0], extra: 1 }] },
      { ...spec, conditions: [spec.conditions[0], spec.conditions[0]] },
      { ...spec, stop: { type: 'none' } },
    ])
      expect(simpleSpec.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
  it('has the same conditions and ranges as the Python engine', () => {
    const py = readFileSync('../worker/tradinglab/engine/dsl.py', 'utf8');
    const block = py.slice(py.indexOf('CONDITIONS = {'), py.indexOf('def _check_condition'));
    const engine = Object.fromEntries(
      [...block.matchAll(/"(\w+)": \(\w+, \{(.*?)\}\)/g)].map((m) => [
        m[1],
        Object.fromEntries([...m[2].matchAll(/"(\w+)": \(([\d.]+), ([\d.]+)\)/g)].map((x) => [x[1], [Number(x[2]), Number(x[3])]])),
      ]),
    );
    const web = Object.fromEntries(Object.entries(CONDITIONS).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([p, r]) => [p, r.slice(0, 2)]))]));
    expect(web).toEqual(engine);
  });
  it('lists what changed between two versions', () => {
    const next = {
      ...spec,
      max_bars: 8,
      conditions: [
        { ...spec.conditions[0], n: 10 },
        { id: 'b', role: 'confirm', type: 'strong_close', min: 0.6 },
      ],
    } as unknown as SimpleSpec;
    expect(specDiff(spec, next).map((d) => d.op + (d.field ?? ''))).toEqual(['added', 'changed', 'changedmax_bars']);
    expect(stable({ b: 1, a: [{ d: 1, c: 2 }] })).toBe(stable({ a: [{ c: 2, d: 1 }], b: 1 }));
  });
  it('needs every risk limit', () => {
    const full = { risk_pct: 1, max_position_pct: 20, max_exposure_pct: 50, max_open: 3, max_daily_loss_pct: 3, max_drawdown_pct: 5, max_data_age_min: 20 };
    expect(ranged(LIMITS).safeParse(full).success).toBe(true);
    expect(ranged(LIMITS).safeParse({ ...full, risk_pct: undefined }).success).toBe(false);
    expect(ranged(LIMITS).safeParse({ ...full, risk_pct: 50 }).success).toBe(false);
  });
});

describe('currency totals', () => {
  const items = [
    { amount: 100, currency: 'SAR', label: 'A' },
    { amount: 10, currency: 'USD', label: 'B' },
  ];
  it('uses the newest rate in either direction', () => {
    const rates = [
      { base: 'USD', quote: 'SAR', rate: 3, as_of: '2026-01-01' },
      { base: 'USD', quote: 'SAR', rate: 3.75, as_of: '2026-11-01' },
    ];
    expect(totalIn('SAR', items, rates)).toMatchObject({ total: 137.5, excluded: [] });
    expect(totalIn('USD', items, rates).total).toBeCloseTo(10 + 100 / 3.75);
  });
  it('names what it cannot convert and never assumes one to one', () => {
    expect(totalIn('SAR', items, [])).toMatchObject({ total: 100, excluded: ['B'] });
  });
});

describe('export', () => {
  const row = { id: 'x', symbol: '=HYPERLINK("x")', state: 'rejected', net: -5.5, note: 'a "b", c' };
  it('translates headings and codes, keeps numbers, and defuses formulas', () => {
    const ar = exportCsv([row], 'ar', 'sandbox');
    expect(ar).toContain('"الرمز","الحالة","الصافي","الملاحظة","مساحة العمل"');
    expect(ar).toContain('"مستبعدة","-5.5","a ""b"", c","التجربة المعزولة (بيانات اصطناعية)"');
    expect(ar).toContain(`"'=HYPERLINK(""x"")"`);
    expect(exportCsv([row], 'en', 'work')).toContain('"Symbol","State","Net","Note","Workspace"');
  });
});
