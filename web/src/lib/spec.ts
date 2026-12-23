import { z } from 'zod';

/** Mirrors worker/tradinglab/engine/dsl.py. The worker validates again before every run. */
export const CONDITIONS = {
  close_above_prior_high: { n: [2, 200, 8] },
  volume_ratio_min: { n: [2, 200, 10], min: [0.1, 20, 1.5] },
  context_above_average: { n: [2, 100, 5] },
  context_below_average: { n: [2, 100, 5] },
  strong_close: { min: [0, 1, 0.6] },
  drop_from_recent: { n: [2, 200, 6], pct: [0.05, 50, 0.8] },
  above_average: { n: [2, 200, 20] },
  calm_range: { n: [2, 100, 10], max_pct: [0.01, 50, 1] },
} as const satisfies Record<string, Record<string, [number, number, number]>>;
export type ConditionType = keyof typeof CONDITIONS;

const condition = z
  .object({
    id: z.string().regex(/^[a-z0-9_]{1,40}$/),
    role: z.enum(['trigger', 'confirm', 'context']),
    type: z.enum(Object.keys(CONDITIONS) as [ConditionType]),
  })
  .catchall(z.number())
  .superRefine((c, ctx) => {
    const limits = CONDITIONS[c.type] as Record<string, readonly [number, number, number]>;
    for (const [k, [lo, hi]] of Object.entries(limits)) {
      const v = (c as Record<string, unknown>)[k];
      if (typeof v !== 'number' || v < lo || v > hi || (k === 'n' && !Number.isInteger(v))) ctx.addIssue({ code: 'custom', message: `${c.type}.${k}` });
    }
    for (const k of Object.keys(c)) if (!['id', 'role', 'type'].includes(k) && !(k in limits)) ctx.addIssue({ code: 'custom', message: k });
  });
export const simpleSpec = z.strictObject({
  tf: z.enum(['5m', '15m', '1h']).refine((x) => x === '15m', 'only 15m sessions are supported'),
  conditions: z
    .array(condition)
    .min(1)
    .max(12)
    .refine((c) => c.some((x) => x.role === 'trigger') && new Set(c.map((x) => x.id)).size === c.length),
  stop: z.union([
    z.strictObject({ type: z.literal('signal_low'), ticks: z.number().min(0).max(1000) }),
    z.strictObject({ type: z.literal('atr'), n: z.number().int().min(2).max(100), mult: z.number().min(0.1).max(20) }),
  ]),
  target_r: z.number().min(0.1).max(50),
  max_bars: z.number().int().min(1).max(1000),
});
export type SimpleSpec = z.infer<typeof simpleSpec>;
export type Spec = SimpleSpec | { tf: string; combine: 'any' | 'all' | 'regime'; components: { key: string; spec: SimpleSpec }[]; [k: string]: unknown };

type Diff = { op: string; condition?: unknown; from?: unknown; to?: unknown; field?: string };
export function specDiff(a: Spec, b: Spec): Diff[] {
  if ('combine' in a || 'combine' in b) return [{ op: 'combined' }];
  const A = new Map(a.conditions.map((c) => [c.id, c]));
  const B = new Map(b.conditions.map((c) => [c.id, c]));
  const eq = (x: unknown, y: unknown) => stable(x) === stable(y);
  return [
    ...[...A].filter(([k]) => !B.has(k)).map(([, c]) => ({ op: 'removed', condition: c })),
    ...[...B].filter(([k]) => !A.has(k)).map(([, c]) => ({ op: 'added', condition: c })),
    ...[...A].filter(([k, c]) => B.has(k) && !eq(c, B.get(k))).map(([k, c]) => ({ op: 'changed', from: c, to: B.get(k) })),
    ...(['stop', 'target_r', 'max_bars'] as const).filter((f) => !eq(a[f], b[f])).map((f) => ({ op: 'changed', field: f, from: a[f], to: b[f] })),
  ];
}
export const stable = (x: unknown): string =>
  Array.isArray(x)
    ? `[${x.map(stable).join(',')}]`
    : x && typeof x === 'object'
      ? `{${Object.keys(x)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + stable((x as Record<string, unknown>)[k]))
          .join(',')}}`
      : JSON.stringify(x);

export const LIMITS = {
  risk_pct: [0.01, 5],
  max_position_pct: [1, 100],
  max_exposure_pct: [1, 100],
  max_open: [1, 100],
  max_daily_loss_pct: [0.1, 50],
  max_drawdown_pct: [0.5, 50],
  max_data_age_min: [1, 1440],
} as const;
export const CRITERIA = { min_trades: [1, 100000], max_drawdown_pct: [0.5, 100], confidence: [0.5, 0.999], min_net_return_pct: [0, 1000] } as const;
export const ranged = (r: Record<string, readonly [number, number]>) =>
  z.strictObject(Object.fromEntries(Object.entries(r).map(([k, [lo, hi]]) => [k, z.number().min(lo).max(hi)])));
