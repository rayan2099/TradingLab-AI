import { describe, expect, it } from 'vitest';
import { moment, story } from '../src/components/desk-state';
import { testDesk, type Pilot, type Reading } from '../src/lib/desk-test';
import { dictionaries } from '../src/i18n';

const opens = Date.parse('2026-12-29T07:00:00Z') / 1000;
const iso = (min: number) => new Date((opens + min * 60) * 1000).toISOString();
const events = [
  { kind: 'scan', symbol: null, at: iso(45), ok: 2, n: 3, found: 0, rise: 0, looking: true },
  { kind: 'scan', symbol: '3333', at: iso(60), ok: 2, n: 3, found: 2, rise: 1.5, looking: true },
  { kind: 'buy_request', symbol: '3333', at: iso(60), qty: 100, stop: 19.8 },
  { kind: 'buy_fill', symbol: '3333', at: iso(90), price: 20, qty: 100, fee: 3 },
  { kind: 'sell_request', symbol: '3333', at: iso(120), reason: 'observed_target' },
  { kind: 'sell_fill', symbol: '3333', at: iso(150), price: 21, qty: 100, fee: 3, net: 94 },
];
const pilot = (upto: number, more: Partial<Pilot> = {}): Pilot => ({
  id: 'p',
  date: '2026-12-29',
  status: 'running',
  capital: 100_000,
  state: { events: events.filter((e) => e.at <= iso(upto)) },
  opens,
  closes: opens + 300 * 60,
  market: { exchange_id: 'XSAU', currency: 'SAR', tz: 'Asia/Riyadh' },
  ...more,
});
const read = (min: number, symbol: string, price: number | null): Reading => ({
  slot: iso(min),
  symbol,
  received_at: iso(min),
  market_at: price ? iso(min - 15) : null,
  price,
  volume: 1000,
  result: price ? 'ok' : 'invalid_or_stale',
});
const readings = [read(45, '3333', 19.7), read(45, '1111', null), read(60, '3333', 20), read(90, '3333', 20), read(105, '3333', 20.5), read(120, '3333', 21)];
const shares = [{ id: '3333', symbol: '3333', name_ar: 'سهم', name_en: 'Share' }];
const desk = (min: number, more?: Partial<Pilot>) =>
  testDesk(
    pilot(min, more),
    readings.filter((r) => r.slot <= iso(min)),
    shares,
    [],
    opens + min * 60,
  );

describe('the price test on the desk', () => {
  it('is live before the open, during the day and until the last late reading', () => {
    expect(desk(-30, { status: 'armed' }).run.status).toBe('armed');
    expect(desk(46).run).toMatchObject({ status: 'running', test: true, clock: opens + 46 * 60 });
    expect(desk(310).run.status).toBe('running');
    expect(desk(400).run).toMatchObject({ status: 'done', clock: opens + 317 * 60 });
    expect(desk(100, { status: 'stopped' }).run.status).toBe('stopped');
    expect(desk(400, { status: 'incomplete' }).run.status).toBe('stopped');
  });

  it('shows the open position at the price of the last reading, against the virtual money', () => {
    const d = desk(106);
    const m = moment(d, d.run.clock);
    expect(m.open).toHaveLength(1);
    expect(d.positions[0]).toMatchObject({ symbol: '3333', qty: 100, entry: 20, stop: 19.8, net: null });
    expect(d.positions[0].target).toBeCloseTo(20.4);
    expect(m.total).toBeGreaterThan(100_000);
    expect(d.bars['3333'].at(-1)!.slice(2, 6)).toEqual([20.5, 20.5, 20.5, 20.5]);
  });

  it('ends with the recorded net and never draws a refused price', () => {
    const d = desk(200);
    expect(moment(d, d.run.clock).total).toBeCloseTo(100_094);
    expect(d.orders.map((o) => [o.side, o.status, o.reason])).toEqual([
      ['buy', 'filled', 'signal'],
      ['sell', 'filled', 'target'],
    ]);
    expect(d.bars['1111']).toBeUndefined();
  });

  it('says every step in words both languages have', () => {
    const d = desk(200);
    const codes = story(d).map((l) => l.code);
    expect(codes).toEqual(expect.arrayContaining(['test_read', 'test_no_risers', 'test_risers', 'test_order', 'test_exit_target']));
    const all = ['no_rise', 'cancelled', ...['stop', 'target', 'session_end', 'risk_limit'].map((x) => `exit_${x}`)].map((x) => `test_${x}`);
    for (const code of new Set([...codes.filter((c) => c.startsWith('test_')), ...all]))
      for (const lang of ['ar', 'en'] as const) expect(dictionaries[lang][`desk.say_${code}`], code).toBeTruthy();
  });
});
