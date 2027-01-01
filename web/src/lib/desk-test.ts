import type { Bar, DeskData, Line, Order, Position } from '@/components/desk-state';
/* eslint-disable @typescript-eslint/no-explicit-any -- the test's own record is an open JSON document */
type Row = Record<string, any>;

/** Why the test sold, in the words the desk already uses for a sale. */
const EXIT: Record<string, string> = { observed_stop: 'stop', observed_target: 'target', end_window: 'session_end', risk_limit: 'risk_limit' };
/** The last delayed reading is taken up to 17 minutes after the close. */
const TAIL = 17 * 60;
const secs = (iso: string) => Date.parse(iso) / 1000;

export type Pilot = {
  id: string;
  date: string;
  status: 'armed' | 'running' | 'done' | 'incomplete' | 'stopped';
  capital: number;
  state: Row;
  opens: number;
  closes: number;
  market: Row;
};
export type Reading = {
  slot: string;
  symbol: string;
  received_at: string | null;
  market_at: string | null;
  price: number | null;
  volume: number | null;
  result: string;
};
type Share = { id: string; symbol: string; name_ar: string; name_en: string };

/** One trading day of the delayed price test, in the shape the desk draws. Each reading is one price, never a candle. */
export function testDesk(p: Pilot, readings: Reading[], shares: Share[], earlier: Pick<Pilot, 'date' | 'capital' | 'state'>[], now: number) {
  const on = p.status === 'armed' || p.status === 'running';
  const run = {
    ...p.market,
    id: p.id,
    test: true,
    date: p.date,
    status: !on || now >= p.closes + TAIL ? (on || p.status === 'done' ? 'done' : 'stopped') : now < p.opens ? 'armed' : 'running',
    opens: p.opens,
    closes: p.closes,
    clock: Math.min(now, p.closes + TAIL),
    speed: 1,
  };
  const idOf = (symbol: string) => shares.find((s) => s.symbol === symbol)?.id ?? symbol;
  const bars: Record<string, Bar[]> = {};
  const slots = new Map<string, { at: number; ok: number; n: number }>();
  for (const r of [...readings].sort((a, b) => a.slot.localeCompare(b.slot))) {
    if (r.result === 'reserved' || !r.received_at) continue;
    const s = slots.get(r.slot) ?? { at: 0, ok: 0, n: 0 };
    slots.set(r.slot, { at: Math.max(s.at, secs(r.received_at)), ok: s.ok + Number(r.result === 'ok'), n: s.n + 1 });
    if (r.result !== 'ok' || !r.market_at || r.price == null || !shares.some((x) => x.symbol === r.symbol)) continue;
    (bars[idOf(r.symbol)] ??= []).push([secs(r.market_at), secs(r.received_at), r.price, r.price, r.price, r.price, r.volume ?? 0]);
  }
  const notes: Line[] = [...slots.values()].map((s) => ({ at: s.at, job: 'scanner', symbol: '', code: 'test_read', params: { ok: s.ok, n: s.n } }));

  const positions: Position[] = [];
  const orders: Order[] = [];
  for (const e of (p.state.events ?? []) as Row[]) {
    const [at, symbol, i] = [secs(e.at), (e.symbol ?? '') as string, idOf(e.symbol)];
    const say = (job: Line['job'], code: string, more: Partial<Line> = {}) => notes.push({ at, job, symbol, code, ...more });
    const order = (side: Order['side'], qty: number, reason: string) =>
      orders.push({
        id: `${p.id}:${orders.length}`,
        opp: `${p.id}:${positions.length + Number(side === 'buy')}`,
        i,
        symbol,
        side,
        qty,
        status: 'pending',
        reason,
        price: null,
        fee: null,
        requested: at,
        done: null,
      });
    const last = orders.at(-1);
    const held = positions.at(-1);
    if (e.kind === 'scan') {
      if (e.looking && e.symbol) say('checker', 'test_risers', { params: { n: e.found, rise: Number(e.rise).toFixed(2) } });
      else if (e.looking) notes.push({ at, job: 'checker', symbol: '', code: 'test_no_risers' });
    } else if (e.kind === 'wait') {
      if (e.reason === 'no_probe_signal') say('checker', 'test_no_rise');
      else say('sizer', 'refused', { reason: e.reason });
    } else if (e.kind === 'buy_request') {
      order('buy', e.qty, 'signal');
      say('sizer', 'test_order', { params: { qty: e.qty, stop: Number(e.stop).toFixed(2) } });
    } else if (e.kind === 'cancel_buy' && last) {
      Object.assign(last, { status: 'cancelled', done: at });
      if (e.reason === 'late_or_gap') say('executor', 'test_cancelled');
      else say('sizer', 'refused', { reason: e.reason });
    } else if (e.kind === 'buy_fill' && last) {
      Object.assign(last, { status: 'filled', done: at, qty: e.qty, price: e.price, fee: e.fee });
      const request = (p.state.events as Row[]).findLast((x) => x.kind === 'buy_request' && x.symbol === symbol && x.at <= e.at);
      const stop = Number(p.state.position?.stop ?? request?.stop ?? e.price);
      positions.push({
        id: last.opp,
        opp: last.opp,
        i,
        symbol,
        qty: e.qty,
        entry: e.price,
        stop,
        target: e.price + 2 * (e.price - stop),
        last: e.price,
        fee: e.fee,
        opened: at,
        net: null,
        exit: null,
        exit_reason: null,
        closed: null,
      });
    } else if (e.kind === 'sell_request') {
      const why = EXIT[e.reason] ?? 'session_end';
      order('sell', held?.qty ?? 0, why);
      say(why === 'stop' ? 'stop' : why === 'target' ? 'profit' : 'executor', `test_exit_${why}`);
    } else if (e.kind === 'sell_fill' && last && held) {
      Object.assign(last, { status: 'filled', done: at, qty: e.qty, price: e.price, fee: e.fee });
      Object.assign(held, { net: e.net, exit: e.price, exit_reason: last.reason, closed: at });
    }
  }

  return {
    markets: [],
    run,
    base: p.capital,
    days: earlier.map((d) => {
      const net = d.state.closed ? Number(d.state.net) : 0;
      const sold = ((d.state.events ?? []) as Row[]).filter((e) => e.kind === 'sell_fill');
      return {
        day: d.date,
        trades: sold.length,
        symbols: [...new Set(sold.map((e) => e.symbol as string))],
        wins: Number(net > 0),
        profit: Math.max(0, net),
        loss: Math.min(0, net),
        net,
        balance: d.capital + net,
      };
    }),
    symbols: shares.map((s, priority) => ({ ...s, state: 'ready', reason: '', params: {}, priority, at: p.opens })),
    bars,
    positions,
    orders,
    events: [],
    decisions: [],
    notes,
  } satisfies DeskData;
}
