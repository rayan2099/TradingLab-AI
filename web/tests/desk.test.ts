import { describe, expect, it } from 'vitest';
import { ema, known, macd, moment, profile, rsi, story, vwap, type Bar, type DeskData } from '../src/components/desk-state';
import { dictionaries } from '../src/i18n';

const open = 1_000_000;
// five-minute bars that arrive when they close, 10, 11, 12 …
const bars: Bar[] = [0, 1, 2, 3, 4, 5].map((i) => [open + i * 300, open + (i + 1) * 300, 10 + i, 10.5 + i, 9.5 + i, 10 + i, 100]);
const at = (n: number) => open + n * 300;
const trade = { i: 'a', symbol: 'AAA', stop: 9, target: 13, last: 13, exit_reason: 'target', fee: 1 };
const order = { i: 'a', symbol: 'AAA', status: 'filled', qty: 10, fee: 1 };
const d = {
  markets: [],
  run: { opens: open, closes: at(6), clock: at(6), currency: 'SAR' },
  base: 1000,
  symbols: [{ id: 'a', symbol: 'AAA', name_ar: 'أ', name_en: 'A', state: 'ready', reason: 'context_ok', params: {}, priority: 1, at: open - 60 }],
  bars: { a: bars },
  positions: [{ ...trade, id: 'p', opp: 'o', qty: 10, entry: 11, net: 18, exit: 13, opened: at(2), closed: at(4) }],
  orders: [
    { ...order, id: '1', opp: 'o', side: 'buy', reason: 'signal', price: 11, requested: at(2), done: at(2) },
    { ...order, id: '2', opp: 'o', side: 'sell', reason: 'target', price: 13, requested: at(4), done: at(4) },
  ],
  events: [
    { symbol: 'AAA', opp: 'o', state: 'investigating', reason: 'trigger_fired', params: {}, at: at(1) },
    { symbol: 'AAA', opp: 'o', state: 'qualified', reason: 'order_pending', params: { qty: 10, stop: 9 }, at: at(1) },
    { symbol: 'AAA', opp: 'q', state: 'rejected', reason: 'risk.open_positions', params: {}, at: at(3) },
  ],
  decisions: [
    {
      i: 'a',
      symbol: 'AAA',
      opp: 'o',
      verdict: 'qualified',
      reason: 'all_conditions_met',
      params: {},
      at: at(1),
      evidence: [{ type: 'volume_ratio_min', role: 'confirm', state: 'met', value: 2.04, threshold: 1.5 }],
    },
  ],
} as unknown as DeskData;

describe('the desk at a moment', () => {
  it('uses only bars that had arrived', () => {
    expect(known(bars, at(3)).length).toBe(3);
    expect(known(bars, at(3) - 1).length).toBe(2);
    expect(known(undefined, at(3))).toEqual([]);
  });
  it('values the account before, during and after a trade', () => {
    const before = moment(d, at(1));
    expect([before.total, before.held, before.cash, before.fills.length]).toEqual([1000, 0, 1000, 0]);
    const during = moment(d, at(3)); // last close 12, bought at 11, one unit of fee
    expect([during.total, during.held, during.open[0].now]).toEqual([1009, 120, 9]);
    expect(during.cash + during.held).toBe(during.total);
    expect(during.orders.map((o) => o.side)).toEqual(['buy']);
    const after = moment(d, at(6));
    expect([after.total, after.change, after.held, after.wins, after.open.length]).toEqual([1018, 18, 0, 1, 0]);
    expect(after.curve.at(-1)).toEqual([at(6), 1018]);
  });
  it('tells every record once, under the job it belongs to, in words that exist', () => {
    const lines = story(d);
    expect(lines.map((l) => `${l.job}:${l.code}`)).toEqual([
      'scanner:watch_ready',
      'scanner:found',
      'volume:volume_met',
      'checker:check_ok',
      'sizer:sized',
      'executor:bought',
      'logger:logged',
      'sizer:refused',
      'profit:took',
      'logger:logged',
    ]);
    for (const l of lines) for (const lang of ['ar', 'en'] as const) expect(dictionaries[lang][`desk.say_${l.code}`], l.code).toBeTruthy();
    expect(lines.at(-2)!.params).toMatchObject({ net: '18.00', currency: 'SAR' });
  });
});

describe('figures on the chart', () => {
  it('averages', () => {
    expect(ema([1, 2, 3], 3)).toEqual([1, 1.5, 2.25]);
    expect(macd([5, 5, 5]).bars).toEqual([0, 0, 0]);
    expect(vwap(bars, at(1))[0]).toBeNull();
    expect(vwap(bars, at(1))[2]).toBeCloseTo(11.5);
  });
  it('RSI: waits for enough bars, 100 for a steady rise, 50 when nothing moves', () => {
    const up = rsi(Array.from({ length: 20 }, (_, i) => i));
    expect(up.slice(0, 14).every((v) => v === null)).toBe(true);
    expect(up.at(-1)).toBe(100);
    expect(rsi(Array(20).fill(5)).at(-1)).toBe(50);
    // alternating +2 and -1 over the first 14 changes: average gain 1, average loss 0.5
    const mix = [10];
    for (let i = 0; i < 14; i++) mix.push(mix[i] + (i % 2 ? -1 : 2));
    expect(rsi(mix).at(-1)).toBeCloseTo(100 - 100 / 3);
  });
  it('volume at price keeps the whole volume', () => {
    const p = profile(bars, 9, 16, 14);
    expect(p.cols.at(-1)!.reduce((a, b) => a + b)).toBeCloseTo(600);
  });
});
