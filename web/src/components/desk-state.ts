/** The desk at one moment. Everything here is worked out from stored records and uses only those with a time up to that moment. */
/* eslint-disable @typescript-eslint/no-explicit-any -- parameters of coded reasons are open records */
type Params = Record<string, any>;
export type Bar = number[]; // [open time, arrival, o, h, l, c, v]
export const [T, ARRIVED, O, H, L, C, V] = [0, 1, 2, 3, 4, 5, 6];
export type Position = {
  id: string;
  i: string;
  symbol: string;
  opp: string;
  qty: number;
  entry: number;
  stop: number;
  target: number;
  last: number;
  net: number | null;
  exit: number | null;
  exit_reason: string | null;
  opened: number;
  closed: number | null;
  fee: number;
};
export type Order = {
  id: string;
  i: string;
  symbol: string;
  opp: string;
  side: 'buy' | 'sell';
  qty: number;
  status: string;
  reason: string;
  price: number | null;
  fee: number | null;
  requested: number;
  done: number | null;
};
export type Evidence = { type: string; role: string; state: string; value: number | null; threshold: number | null };
export type DeskData = {
  markets: { id: string; name_ar: string; name_en: string }[];
  run: Params | null;
  base: number;
  /** earlier days of this market, newest first */
  days: { day: string; trades: number; symbols: string[]; wins: number; profit: number; loss: number; net: number; balance: number }[];
  symbols: { id: string; symbol: string; name_ar: string; name_en: string; state: string; reason: string; params: Params; priority: number; at: number }[];
  bars: Record<string, Bar[]>;
  positions: Position[];
  orders: Order[];
  events: { symbol: string; opp: string; state: string; reason: string; params: Params; at: number }[];
  decisions: { i: string; symbol: string; opp: string; verdict: string; reason: string; params: Params; evidence: Evidence[]; at: number }[];
  /** what a price test did, already told line by line */
  notes?: Line[];
};

export const JOBS = ['scanner', 'volume', 'checker', 'sizer', 'executor', 'stop', 'profit', 'logger'] as const;
export type Job = (typeof JOBS)[number];
/** `code` names a sentence of the desk; `reason` a stored reason shown inside it. */
export type Line = { at: number; job: Job; symbol: string; code: string; params?: Params; reason?: string; opp?: string };

const seen = (bars: Bar[] | undefined, at: number) => {
  let n = bars?.length ?? 0;
  while (n && bars![n - 1][ARRIVED] > at) n--;
  return n;
};
export const known = (bars: Bar[] | undefined, at: number) => (bars ?? []).slice(0, seen(bars, at));

const amount = (v?: number | null) => v?.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Everything the session recorded, told by the job it belongs to, oldest first. */
export function story(d: DeskData): Line[] {
  const out: Line[] = d.notes
    ? [...d.notes]
    : d.symbols.map((s) => ({ at: s.at, job: 'scanner', symbol: s.symbol, code: `watch_${s.state}`, reason: s.reason, params: s.params }));
  for (const x of d.decisions) {
    const vol = x.evidence.find((e) => e.type === 'volume_ratio_min');
    if (vol)
      out.push({
        at: x.at,
        job: 'volume',
        symbol: x.symbol,
        opp: x.opp,
        code: vol.state === 'missing' ? 'volume_missing' : vol.state === 'met' ? 'volume_met' : 'volume_unmet',
        params: { value: vol.value?.toFixed(1), min: vol.threshold },
      });
    const met = x.evidence.filter((e) => e.state === 'met').length;
    const code = ({ qualified: 'check_ok', abstain: 'check_missing', wait: 'check_wait' } as Params)[x.verdict] ?? 'check_no';
    out.push({ at: x.at, job: 'checker', symbol: x.symbol, opp: x.opp, code, reason: x.reason, params: { ...x.params, met, all: x.evidence.length } });
  }
  for (const e of d.events) {
    const line = { at: e.at, symbol: e.symbol, opp: e.opp, params: e.params, reason: e.reason };
    if (e.state === 'investigating' && !e.reason.startsWith('data.')) out.push({ ...line, job: 'scanner', code: 'found' });
    else if (e.reason === 'order_pending') out.push({ ...line, job: 'sizer', code: 'sized' });
    else if (e.reason.startsWith('risk.')) out.push({ ...line, job: 'sizer', code: 'refused' });
  }
  let n = 0;
  for (const o of [...d.orders].filter((x) => x.status === 'filled').sort((a, b) => a.done! - b.done!)) {
    const net = d.positions.find((p) => p.opp === o.opp)?.net;
    const line = {
      at: o.done!,
      symbol: o.symbol,
      opp: o.opp,
      params: { qty: o.qty, price: amount(o.price), net: amount(net), currency: d.run?.currency },
    };
    if (o.side === 'buy') out.push({ ...line, job: 'executor', code: 'bought' });
    else if (o.reason === 'target') out.push({ ...line, job: 'profit', code: 'took' });
    else if (o.reason === 'stop' || o.reason === 'gap_stop') out.push({ ...line, job: 'stop', code: 'stopped' });
    else out.push({ ...line, job: 'executor', code: 'closed', reason: `exit.${o.reason}` });
    out.push({ at: o.done!, job: 'logger', symbol: o.symbol, opp: o.opp, code: 'logged', params: { n: ++n } });
  }
  const order = (l: Line) => JOBS.indexOf(l.job);
  return out.sort((a, b) => a.at - b.at || order(a) - order(b));
}

export function moment(d: DeskData, at: number) {
  const price = (i: string, when = at) => {
    const n = seen(d.bars[i], when);
    return n ? d.bars[i][n - 1][C] : null;
  };
  const worth = (p: Position, when: number) => {
    if (p.opened > when) return 0;
    if (p.closed != null && p.closed <= when) return p.net ?? 0;
    return ((price(p.i, when) ?? p.last) - p.entry) * p.qty - p.fee;
  };
  const equity = (when: number) => d.base + d.positions.reduce((s, p) => s + worth(p, when), 0);
  const open = d.positions
    .filter((p) => p.opened <= at && (p.closed == null || p.closed > at))
    .map((p) => ({ ...p, price: price(p.i) ?? p.last, now: worth(p, at) }));
  const closed = d.positions.filter((p) => p.closed != null && p.closed <= at).sort((a, b) => b.closed! - a.closed!);
  const held = open.reduce((s, p) => s + p.price * p.qty, 0);
  const total = equity(at);
  const opens = Number(d.run?.opens ?? at);
  const curve: [number, number][] = [];
  for (let t = opens; t < at; t += 300) curve.push([t, equity(t)]);
  curve.push([Math.max(at, opens), total]);
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const nets = closed.map((p) => p.net ?? 0);
  let [peak, dip] = [d.base, 0];
  for (const [, v] of curve) {
    peak = Math.max(peak, v);
    dip = Math.max(dip, peak - v);
  }
  const day = {
    profit: sum(nets.filter((v) => v > 0)),
    loss: sum(nets.filter((v) => v <= 0)),
    running: sum(open.map((p) => p.now)),
    /** what the open positions would give back if every one reached its stop */
    risk: sum(open.map((p) => Math.max(0, p.price - p.stop) * p.qty)),
    /** the deepest fall from an earlier high of this session */
    dip,
    symbols: [...new Set([...open, ...closed].map((p) => p.symbol))],
  };
  const fills = d.orders.filter((o) => o.status === 'filled' && o.done! <= at).sort((a, b) => b.done! - a.done! || (a.side === 'buy' ? 1 : -1));
  const orders = d.orders.filter((o) => o.requested <= at).map((o) => ({ ...o, status: o.done == null || o.done > at ? 'pending' : o.status }));
  return {
    open,
    closed,
    day,
    held,
    total,
    cash: total - held,
    change: total - d.base,
    wins: closed.filter((p) => (p.net ?? 0) > 0).length,
    curve,
    fills,
    orders: orders.reverse(),
    price,
  };
}

/* ------------------------------------------------------------ figures on the chart. They are for the eye: no decision reads them. */
export const ema = (xs: number[], n: number) => {
  const out: number[] = [];
  for (const [i, x] of xs.entries()) out.push(i ? out[i - 1] + (x - out[i - 1]) * (2 / (n + 1)) : x);
  return out;
};
/** Wilder's RSI. Null until there are enough bars. */
export const rsi = (xs: number[], n = 14) => {
  let [up, down] = [0, 0];
  return xs.map((x, i) => {
    if (!i) return null;
    const [u, d] = [Math.max(0, x - xs[i - 1]), Math.max(0, xs[i - 1] - x)];
    if (i <= n) [up, down] = [up + u / n, down + d / n];
    else [up, down] = [(up * (n - 1) + u) / n, (down * (n - 1) + d) / n];
    return i < n ? null : down ? 100 - 100 / (1 + up / down) : up ? 100 : 50;
  });
};
export const macd = (xs: number[]) => {
  const [fast, slow] = [ema(xs, 12), ema(xs, 26)];
  const line = fast.map((x, i) => x - slow[i]);
  const signal = ema(line, 9);
  return { line, signal, bars: line.map((x, i) => x - signal[i]) };
};
/** Volume-weighted average price since the session opened. */
export const vwap = (bars: Bar[], opens: number) => {
  let [pv, v] = [0, 0];
  return bars.map((b) => {
    if (b[T] < opens) return null;
    pv += ((b[H] + b[L] + b[C]) / 3) * (b[V] ?? 0);
    v += b[V] ?? 0;
    return v ? pv / v : null;
  });
};
/** Volume traded at each price level, after each bar: the glow behind the candles, and its last column beside them. */
export function profile(bars: Bar[], lo: number, hi: number, rows = 30) {
  const at = (p: number) => Math.max(0, Math.min(rows - 1, Math.floor(((p - lo) / (hi - lo || 1)) * rows)));
  const sum = Array<number>(rows).fill(0);
  const cols = bars.map((b) => {
    const [a, z] = [at(b[L]), at(b[H])];
    for (let r = a; r <= z; r++) sum[r] += (b[V] ?? 0) / (z - a + 1);
    return [...sum];
  });
  return { cols, max: Math.max(1, ...sum) };
}
