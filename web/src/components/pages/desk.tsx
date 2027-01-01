'use client';
import { useSearchParams } from 'next/navigation';
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { TEST_PAGE } from '@/lib/day-path';
import { Bot } from '../bots';
import { A, Empty, State, useApi, useApp, useT } from '../core';
import { C, H, JOBS, L, O, T, V, ema, known, macd, moment, profile, rsi, story, vwap, type Bar, type DeskData, type Job, type Line } from '../desk-state';
import { Clocks, Daily, Glance } from './desk-day';

const HUE: Record<Job, string> = {
  scanner: '#5aa9ff',
  volume: '#2ee6b0',
  checker: '#a58bff',
  sizer: '#ffc94a',
  executor: '#ff8a5c',
  stop: '#ff5f7a',
  profit: '#3ddc84',
  logger: '#dfe7ff',
};
const [UP, DOWN, BLUE] = ['#2fd08a', '#f2506c', '#3987e5'];
const FRESH = 600; // a job glows for ten minutes of the session after it has spoken
const hue = (c: string) => ({ '--c': c }) as CSSProperties;
export const tone = (v: number) => (v > 0 ? 'up' : v < 0 ? 'down' : '');

export const fmt = (v: number | null | undefined, d = 2, sign = false) =>
  v == null ? '—' : new Intl.NumberFormat('en-US', { minimumFractionDigits: d, maximumFractionDigits: d, signDisplay: sign ? 'exceptZero' : 'auto' }).format(v);
const short = (v: number) => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(v);
export const N = ({ children, className = '' }: { children: ReactNode; className?: string }) => <bdi className={`num ${className}`}>{children}</bdi>;

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, set] = useState(0);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => set(Math.floor(e.contentRect.width)));
    if (ref.current) o.observe(ref.current);
    return () => o.disconnect();
  }, []);
  return [ref, w] as const;
}

export function DeskPage() {
  const sp = useSearchParams();
  const q = new URLSearchParams();
  for (const k of ['market', 'run']) if (sp.get(k)) q.set(k, sp.get(k)!);
  const [live, setLive] = useState(true);
  const r = useApi<DeskData>(`desk?${q}`, live ? 2000 : 15000);
  const running = r.data?.run?.status === 'running';
  useEffect(() => setLive(running), [running]);
  const { t } = useT();
  const { space } = useApp();
  return (
    <div className="desk">
      {space === 'work' && !r.data?.run?.test && (
        <A to="opportunities?tab=quotes" className="btn">
          {t('opp_tab.quotes')}
        </A>
      )}
      {!r.data?.run && <h1>{t('desk.title')}</h1>}
      <State of={r}>
        {r.data &&
          (r.data.run ? (
            <Desk key={r.data.run.id} d={r.data} />
          ) : (
            <>
              <Clocks />
              <Empty k="desk">
                <A to="opportunities?tab=sessions" className="btn main">
                  {t('desk.start')}
                </A>
              </Empty>
            </>
          ))}
      </State>
    </div>
  );
}

function Desk({ d }: { d: DeskData }) {
  const { t, pick, lang } = useT();
  const run = d.run!;
  const [at, setAt] = useState<number | null>(null); // null follows the session itself
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  const running = run.status === 'running';
  const last = Math.max(run.opens, Math.min(run.clock, run.closes));
  const now = at ?? run.clock;
  const lines = useMemo(() => story(d), [d]);
  const m = useMemo(() => moment(d, now), [d, now]);
  const said = lines.filter((l) => l.at <= now);
  useEffect(() => {
    if (!playing) return;
    const i = setInterval(() => setAt((x) => (x == null || x + 60 >= last ? null : x + 60)), 160);
    return () => clearInterval(i);
  }, [playing, last]);
  useEffect(() => {
    if (at == null) setPlaying(false);
  }, [at]);
  const time = (v: number) =>
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: run.tz }).format(new Date(v * 1000));
  const cash = (v: number, sign = false, dp = 2) => fmt(v, dp, sign);
  const symbol = d.symbols.find((s) => s.id === (focus ?? m.fills[0]?.i)) ?? d.symbols[0];
  const wins = m.wins;
  const moving = running || playing;
  const state =
    at != null
      ? 'replaying'
      : run.status === 'armed'
        ? 'waiting'
        : running
          ? 'live'
          : run.status === 'paused'
            ? 'paused'
            : run.status === 'done'
              ? 'ended'
              : 'stopped';
  const x: Ctx = { d, m, now, time, cash, cur: run.currency, focus: setFocus };
  return (
    <>
      <header className="top">
        <Bot size={44} />
        <div>
          <h1>{t('desk.title')}</h1>
          <p>
            <span className="chip">{t(run.test ? 'desk.test' : 'desk.paper')}</span>
            <span className={`dot ${moving ? 'on' : ''}`} aria-hidden />
            <span data-testid="desk-state">{t(`desk.${state}`)}</span>
            <N>{time(now)}</N>
            <span>{pick(run, 'name')}</span>
            <N>{run.date}</N>
          </p>
        </div>
        <div className="big">
          <span className="muted">{t('desk.balance')}</span>
          <N>
            {cash(m.total)} <small>{run.currency}</small>
          </N>
          <p>
            {t('desk.summary', { base: fmt(d.base), n: m.closed.length, wins, losses: m.closed.length - wins })}{' '}
            <N className={tone(m.change)}>{fmt(d.base ? (m.change / d.base) * 100 : 0, 2, true)}%</N>
          </p>
        </div>
      </header>
      <div className="player">
        {run.status === 'done' && !run.test && (
          <A to={`sessions/${run.id}#review`} className="btn main">
            {t('day.review_go')}
          </A>
        )}
        {!running && run.status !== 'armed' && (
          <button
            className="btn play"
            onClick={() => {
              if (at == null) setAt(run.opens);
              setPlaying(!playing);
            }}
          >
            <span aria-hidden>{playing ? '❚❚' : '►'}</span> {t(playing ? 'desk.pause' : at == null ? 'desk.play' : 'desk.resume')}
          </button>
        )}
        <input
          type="range"
          dir="ltr"
          min={run.opens}
          max={last}
          step={60}
          value={Math.max(run.opens, Math.min(now, last))}
          aria-label={t('desk.moment')}
          aria-valuetext={time(now)}
          onChange={(e) => {
            setPlaying(false);
            setAt(Number(e.target.value) >= last ? null : Number(e.target.value));
          }}
        />
        <N>{time(now)}</N>
        {at != null && (
          <button className="btn" onClick={() => setAt(null)}>
            {t('desk.to_now')}
          </button>
        )}
        <A to={run.test ? TEST_PAGE : `sessions/${run.id}`} className="small">
          {t(run.test ? 'desk.test_page' : 'desk.session_page')}
        </A>
      </div>
      {run.test && <p className="small muted">{t('desk.test_note')}</p>}
      <Glance x={x} />
      <Clocks />
      <Team x={x} said={said} moving={moving} />
      <Daily x={x} />
      <div className="lower" lang={lang}>
        <div>
          {symbol && <Market x={x} s={symbol} />}
          <Balance x={x} />
        </div>
        <div>
          <Fills x={x} />
          <Scanner x={x} said={said} current={symbol?.id} />
          <Panel className="feed" tabs={[['desk.log', <Log key="l" x={x} said={said} />]]} />
        </div>
      </div>
      <p className="small muted">
        {t('desk.one_worker')} {!run.test && t('desk.display_only')}
      </p>
    </>
  );
}

export type Ctx = {
  d: DeskData;
  m: ReturnType<typeof moment>;
  now: number;
  time: (v: number) => string;
  cash: (v: number, sign?: boolean, dp?: number) => string;
  cur: string;
  focus: (id: string) => void;
};

/** A panel whose heading is a row of tabs, as on the reference desk. */
export function Panel({ tabs, extra, children, className = '' }: { tabs: [string, ReactNode][]; extra?: ReactNode; children?: ReactNode; className?: string }) {
  const { t } = useT();
  const [i, set] = useState(0);
  const id = useId();
  return (
    <section className={`panel ${className}`} aria-label={t(tabs[0][0])}>
      <div className="pbar">
        <div role="tablist" className="ptabs" aria-label={t(tabs[0][0])}>
          {tabs.map(([k], n) => (
            <button
              key={k}
              role="tab"
              id={`${id}${n}`}
              aria-selected={i === n}
              aria-controls={`${id}p`}
              tabIndex={i === n ? 0 : -1}
              onClick={() => set(n)}
              onKeyDown={(e) => {
                const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                if (!step) return;
                const to = (n + (document.documentElement.dir === 'rtl' ? -step : step) + tabs.length) % tabs.length;
                set(to);
                document.getElementById(`${id}${to}`)?.focus();
              }}
            >
              {t(k)}
            </button>
          ))}
        </div>
        <div className="extra">{extra}</div>
      </div>
      <div role="tabpanel" id={`${id}p`} aria-labelledby={`${id}${i}`} className="body">
        {tabs[i][1]}
      </div>
      {children}
    </section>
  );
}

function useSay() {
  const { t, reason } = useT();
  return (l: Line) => t(`desk.say_${l.code}`, { symbol: l.symbol, ...l.params, reason: l.reason ? reason(l.reason, l.params) : '' });
}

/* ------------------------------------------------------------ the eight jobs */
function Team({ x, said, moving }: { x: Ctx; said: Line[]; moving: boolean }) {
  const { t } = useT();
  const say = useSay();
  const { m, d, now, time, cash } = x;
  const [chosen, choose] = useState<Job | null>(null);
  const lastOf = Object.fromEntries(JOBS.map((j) => [j, said.findLast((l) => l.job === j)])) as Record<Job, Line | undefined>;
  // the logger repeats what another job has just done, so it speaks only when asked
  const latest = said.findLast((l) => l.job !== 'logger');
  const line = chosen ? lastOf[chosen] : latest;
  const speaker = chosen ?? latest?.job ?? 'scanner';
  const lit = (j: Job) => !!lastOf[j] && now - lastOf[j]!.at <= FRESH;
  const done = Math.max(0, Math.min(1, (now - d.run!.opens) / (d.run!.closes - d.run!.opens)));
  const rate = m.closed.length ? (m.wins / m.closed.length) * 100 : null;
  const fill = m.fills[0];
  const net = fill && m.closed.find((p) => p.opp === fill.opp)?.net;
  const best = [...m.closed].sort((a, b) => b.net! - a.net!);
  const count = (code: (l: Line) => boolean) => new Set(said.filter(code).map((l) => l.opp ?? l.symbol)).size;
  const facts: [string, ReactNode][] = [
    ['desk.checked', d.run!.test ? Math.max(0, ...said.filter((l) => l.code === 'test_read').map((l) => l.params!.ok)) : d.symbols.length],
    ['desk.found', count((l) => l.code === 'found' || l.code === 'test_order')],
    ['desk.refused', count((l) => ['check_no', 'check_missing', 'refused', 'test_cancelled'].includes(l.code))],
    ['desk.bought', count((l) => l.code === 'bought')],
    ['desk.best', best[0] ? `${best[0].symbol} ${cash(best[0].net!, true)}` : '—'],
    ['desk.worst', best.length ? `${best.at(-1)!.symbol} ${cash(best.at(-1)!.net!, true)}` : '—'],
    ['desk.fees', `${cash(m.fills.reduce((s, o) => s + (o.fee ?? 0), 0))} ${x.cur}`],
  ];
  const agents = (
    <div className="ring-row">
      <div className="money">
        <dl>
          <div>
            <dt>{t('desk.cash')}</dt>
            <dd>
              <N>{cash(m.cash)}</N>
            </dd>
          </div>
          <div>
            <dt>{t('desk.held')}</dt>
            <dd style={{ color: '#7cc0ff' }}>
              <N>{cash(m.held)}</N>
              <i className="meter" style={{ '--p': m.total ? m.held / m.total : 0 } as CSSProperties} />
            </dd>
          </div>
          <div>
            <dt>{t('desk.change')}</dt>
            <dd className={tone(m.change)}>
              <N>{cash(m.change, true)}</N>
            </dd>
          </div>
          <div>
            <dt>{t('desk.win_rate')}</dt>
            <dd>
              <N>{rate == null ? '—' : `${fmt(rate, 1)}%`}</N>
              {rate != null && <i className="meter split" style={{ '--p': rate / 100 } as CSSProperties} />}
            </dd>
          </div>
        </dl>
        <div className="talk" style={hue(HUE[speaker])} data-testid="desk-talk">
          <b>{t(`job.${speaker}`)}</b>
          <Bot job={speaker} size={52} />
          <p>{line ? say(line) : t('desk.quiet')}</p>
          <span className="small">{line && line.at >= d.run!.opens - 7200 ? <N>{time(line.at)}</N> : t(`job_does.${speaker}`)}</span>
        </div>
      </div>
      <div className={`orbit ${moving ? 'turn' : ''}`} role="group" aria-label={t('desk.team')}>
        <svg viewBox="-100 -100 200 200" aria-hidden className="core">
          <circle r="72" className="path" />
          <circle r="35" className="hub" />
          <circle r="35" className="track" />
          <circle r="35" className="arc" pathLength={1} strokeDasharray={`${done} 1`} transform="rotate(-90)" />
          <circle r="31" className="ticks" />
        </svg>
        <div className="mascot">
          <Bot />
        </div>
        <ul>
          {JOBS.map((j, i) => (
            <li key={j} style={{ ...hue(HUE[j]), '--a': `${i * 45}deg` } as CSSProperties} className={lit(j) || chosen === j ? 'lit' : ''}>
              <i aria-hidden />
              <button aria-pressed={chosen === j} title={t(`job_does.${j}`)} onClick={() => choose(chosen === j ? null : j)}>
                <span>
                  <Bot job={j} />
                </span>
                <b>{t(`job.${j}`)}</b>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="held">
        {fill && (
          <button key={fill.id} className={`flash ${fill.side === 'buy' ? 'buy' : tone(net ?? 0)}`} onClick={() => x.focus(fill.i)}>
            <Coin s={fill.symbol} />
            <span>
              <b>{t(`desk.${fill.side}`)}</b>
              <N>{fill.symbol}</N>
            </span>
            <span>
              <b>
                <N>{fill.side === 'buy' ? cash(fill.qty * fill.price!) : cash(net ?? 0, true)}</N>
              </b>
              <N>{time(fill.done!)}</N>
            </span>
          </button>
        )}
        <h2>
          {t('desk.positions')} <span>{t('desk.n_open', { n: m.open.length })}</span>
        </h2>
        {!m.open.length && <p className="muted small">{t('desk.none_open')}</p>}
        {m.open.slice(0, 3).map((p) => (
          <Holding key={p.id} x={x} p={p} value={p.price * p.qty} net={p.now} until={now} />
        ))}
        {m.open.length < 3 && m.closed.length > 0 && (
          <>
            <h2>{t('desk.just_closed')}</h2>
            {m.closed.slice(0, 3 - m.open.length).map((p) => (
              <Holding key={p.id} x={x} p={p} value={p.exit! * p.qty} net={p.net!} until={p.closed!} />
            ))}
          </>
        )}
      </div>
    </div>
  );
  return (
    <Panel
      className="team"
      tabs={[
        ['desk.agents', agents],
        [
          'desk.night',
          <dl key="n" className="stats">
            {facts.map(([k, v]) => (
              <div key={k}>
                <dt>{t(k)}</dt>
                <dd>
                  <N>{v}</N>
                </dd>
              </div>
            ))}
          </dl>,
        ],
        ['desk.log', <Log key="l" x={x} said={said} />],
      ]}
      extra={
        <>
          <span className="dots" aria-hidden>
            {JOBS.map((j) => (
              <i key={j} style={hue(HUE[j])} className={lit(j) ? 'lit' : ''} />
            ))}
          </span>
          {t('desk.eight')}
        </>
      }
    />
  );
}

function Holding({ x, p, value, net, until }: { x: Ctx; p: DeskData['positions'][number]; value: number; net: number; until: number }) {
  const { t } = useT();
  return (
    <button className={`pos ${tone(net)}`} onClick={() => x.focus(p.i)}>
      <Coin s={p.symbol} />
      <span>
        <b>{p.symbol}</b>
        <small>{t('desk.invested', { v: x.cash(p.entry * p.qty) })}</small>
      </span>
      <span>
        <b className={tone(net)}>
          <N>{x.cash(net, true)}</N>
        </b>
        <small>
          <N>{x.cash(value)}</N>
        </small>
      </span>
      <Spark
        xs={known(x.d.bars[p.i], until)
          .slice(-40)
          .map((b) => b[C])}
        line={p.entry}
        h={54}
        up={net >= 0}
      />
    </button>
  );
}

function Log({ x, said }: { x: Ctx; said: Line[] }) {
  const { t } = useT();
  const say = useSay();
  return (
    <ol className="log" tabIndex={0} aria-label={t('desk.log')}>
      {!said.length && <li className="muted">{t('desk.quiet')}</li>}
      {said
        .slice(-80)
        .reverse()
        .map((l, i) => (
          <li key={said.length - i} style={hue(HUE[l.job])}>
            <N>{x.time(l.at)}</N>
            <b>{t(`job.${l.job}`)}</b>
            <span>{say(l)}</span>
          </li>
        ))}
    </ol>
  );
}

const Coin = ({ s }: { s: string }) => (
  <i className="coin" aria-hidden style={hue(`hsl(${[...s].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 360} 55% 62%)`)}>
    {s.replace(/^\d+(?=\D)/, '').slice(0, 2)}
  </i>
);

function Spark({ xs, line, h = 26, up }: { xs: number[]; line?: number; h?: number; up?: boolean }) {
  if (xs.length < 2) return <svg className="spark" viewBox="0 0 100 20" height={h} aria-hidden />;
  const all = line == null ? xs : [...xs, line];
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const y = (v: number) => 3 + ((hi - v) / (hi - lo || 1)) * (h - 6);
  const pts = xs.map((v, i) => `${(i / (xs.length - 1)) * 100},${y(v).toFixed(1)}`).join(' ');
  const c = (up ?? xs.at(-1)! >= xs[0]) ? UP : DOWN;
  return (
    <svg className="spark" viewBox={`0 0 100 ${h}`} height={h} preserveAspectRatio="none" aria-hidden>
      <polygon points={`0,${h} ${pts} 100,${h}`} fill={c} opacity="0.16" />
      {line != null && <line x1="0" x2="100" y1={y(line)} y2={y(line)} className="dash" />}
      <polyline points={pts} fill="none" stroke={c} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/* ------------------------------------------------------------ the chart */
function Market({ x, s }: { x: Ctx; s: DeskData['symbols'][number] }) {
  const { t, pick, reason } = useT();
  const { space } = useApp();
  const { d, m, now, time, cash } = x;
  const bars = known(d.bars[s.id], now);
  const b = bars.at(-1);
  const before = bars.at(-2);
  const first = bars.find((v) => v[T] >= d.run!.opens);
  const mean = bars.slice(-21, -1).reduce((a, v) => a + v[V], 0) / Math.max(1, Math.min(20, bars.length - 1));
  const open = m.open.find((p) => p.i === s.id);
  const mine = d.positions.filter((p) => p.i === s.id && p.opened <= now);
  const closed = m.closed.filter((p) => p.i === s.id);
  const p = open ?? closed[0];
  const net = open?.now ?? closed[0]?.net;
  const seen = d.decisions.findLast((v) => v.i === s.id && v.at <= now);
  const pct = (a?: number, z?: number) => (a && z ? (z / a - 1) * 100 : null);
  const test = !!d.run!.test;
  const tiles: [string, string, string?][] = test
    ? [
        ['desk.price', cash(b?.[C] ?? NaN)],
        ['desk.price_time', b ? time(b[T]) : '—'],
        ['desk.change_reading', ...signed(pct(before?.[C], b?.[C]))],
        ['desk.change_first', ...signed(pct(first?.[C], b?.[C]))],
        ['desk.volume_day', b ? short(b[V]) : '—'],
        ['desk.stop', p ? cash(p.stop) : '—'],
      ]
    : [
        ['desk.price', cash(b?.[C] ?? NaN)],
        ['desk.change5', ...signed(pct(before?.[C], b?.[C]))],
        ['desk.day_change', ...signed(pct(first?.[O], b?.[C]))],
        ['desk.volume5', b ? short(b[V]) : '—'],
        ['desk.rel_volume', b && mean ? `${fmt(b[V] / mean, 1)}x` : '—'],
        ['desk.stop', p ? cash(p.stop) : '—'],
      ];
  const head = (
    <div className="sym">
      <Coin s={s.symbol} />
      <h2>
        <N>{s.symbol}</N> <small>{pick(s, 'name')}</small>
      </h2>
      {p && (
        <span className="end">
          <N className={`strong ${tone(net ?? 0)}`}>{cash(net ?? 0, true)}</N>
          <span className="chip">
            {t(open ? 'desk.holding' : 'desk.sold')} <N>{cash(open ? open.price * open.qty : (p.exit ?? 0) * p.qty)}</N>
          </span>
        </span>
      )}
    </div>
  );
  return (
    <Panel
      extra={test ? '15m' : '5m'}
      tabs={(
        [
          [
            'desk.chart',
            <div key="c">
              {head}
              <dl className="mini">
                {b &&
                  tiles.map(([k, v, c]) => (
                    <div key={k}>
                      <dt>{t(k)}</dt>
                      <dd>
                        <N className={c}>{v}</N>
                      </dd>
                    </div>
                  ))}
              </dl>
              {b && test ? (
                <Readings key={s.id} bars={bars} run={d.run!} positions={mine} now={now} time={time} cur={x.cur} label={s.symbol} />
              ) : b ? (
                <Candles key={s.id} bars={bars} opens={d.run!.opens} positions={mine} now={now} time={time} cur={x.cur} label={s.symbol} />
              ) : (
                <p className="muted">{t(test ? 'desk.no_prices' : 'desk.no_bars')}</p>
              )}
            </div>,
          ],
          ['desk.trades', <Closed key="t" x={x} rows={closed} open={open ? [open] : []} />],
          [
            'desk.info',
            <div key="i" className="info">
              {head}
              {!seen && <p className="muted">{t('desk.no_decision')}</p>}
              {seen && (
                <>
                  <p>
                    <b>{t(`verdict.${seen.verdict}`)}</b> · {reason(seen.reason, seen.params)} · <N>{time(seen.at)}</N>
                  </p>
                  <ul>
                    {seen.evidence.map((e, i) => (
                      <li key={i} className={e.state}>
                        <span aria-hidden>{e.state === 'met' ? '✓' : e.state === 'missing' ? '?' : '✕'}</span>
                        <span>{t(`cond.${e.type}`)}</span>
                        <N>
                          {fmt(e.value)} / {fmt(e.threshold)}
                        </N>
                      </li>
                    ))}
                  </ul>
                  <A to={`opportunities/${seen.opp}`} data-space={space}>
                    {t('desk.more')}
                  </A>
                </>
              )}
            </div>,
          ],
        ] as [string, ReactNode][]
      ).filter(([k]) => !test || k !== 'desk.info')}
    />
  );
}
const signed = (v: number | null): [string, string] => [v == null ? '—' : `${fmt(v, 2, true)}%`, tone(v ?? 0)];

/** Single prices read every fifteen minutes: a line through points, because there are no candles to draw. */
function Readings({
  bars,
  run,
  positions,
  now,
  time,
  cur,
  label,
}: {
  bars: Bar[];
  run: NonNullable<DeskData['run']>;
  positions: DeskData['positions'];
  now: number;
  time: (v: number) => string;
  cur: string;
  label: string;
}) {
  const { t } = useT();
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const [PAD, TOP, HT] = [66, 34, 300];
  const plot = Math.max(120, w - PAD);
  const held = positions.at(-1);
  const levels: [string, number][] = held
    ? [
        ['desk.entry', held.entry],
        ['desk.stop', held.stop],
        ['desk.target', held.target],
      ]
    : [];
  const vs = [...bars.map((b) => b[C]), ...levels.map((l) => l[1])];
  const room = (Math.max(...vs) - Math.min(...vs) || vs[0] * 0.01) * 0.12;
  const [lo, hi] = [Math.min(...vs) - room, Math.max(...vs) + room];
  const y = (v: number) => TOP + ((hi - v) / (hi - lo)) * (HT - TOP - 60);
  const cx = (s: number) => 8 + ((s - run.opens) / (run.closes + 1020 - run.opens)) * (plot - 16);
  const last = bars.at(-1)!;
  const at = bars[hover ?? bars.length - 1] ?? last;
  const marks = positions.flatMap((p) => [
    { at: p.opened, price: p.entry, side: 'buy', text: `B ${fmt(p.entry)}` },
    ...(p.closed != null && p.closed <= now ? [{ at: p.closed, price: p.exit!, side: 'sell', text: `S ${fmt(p.net, 0, true)}` }] : []),
  ]);
  return (
    <div ref={ref} dir="ltr" className="plot">
      {w > 0 && (
        <svg
          width={w}
          height={HT}
          role="img"
          aria-label={`${label}, 15m, ${fmt(last[C])} ${cur}`}
          onPointerMove={(e) => {
            const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
            setHover(bars.reduce((a, b, i) => (Math.abs(cx(b[T]) - x) < Math.abs(cx(bars[a][T]) - x) ? i : a), 0));
          }}
          onPointerLeave={() => setHover(null)}
        >
          <g className="grid">
            {[0.1, 0.5, 0.9]
              .map((k) => lo + (hi - lo) * k)
              .map((v) => (
                <g key={v}>
                  <line x1="0" x2={plot} y1={y(v)} y2={y(v)} />
                  {Math.abs(y(v) - y(at[C])) > 18 && (
                    <text x={plot + 8} y={y(v) + 4}>
                      {fmt(v)}
                    </text>
                  )}
                </g>
              ))}
            {[0, 1, 2, 3, 4, 5]
              .map((h) => run.opens + h * 3600)
              .filter((s) => s <= run.closes)
              .map((s) => (
                <text key={s} x={Math.max(18, cx(s))} y={HT - 5} textAnchor="middle">
                  {time(s)}
                </text>
              ))}
          </g>
          {levels.map(([k, v]) => (
            <g key={k}>
              <line x1="0" x2={plot} y1={y(v)} y2={y(v)} className="dash" />
              <text x="6" y={y(v) - 6} className="lbl">
                {t(k)} {fmt(v)}
              </text>
            </g>
          ))}
          <polyline points={bars.map((b) => `${cx(b[T]).toFixed(1)},${y(b[C]).toFixed(1)}`).join(' ')} fill="none" stroke={BLUE} strokeWidth="2" />
          {bars.map((b) => (
            <circle key={b[T]} cx={cx(b[T])} cy={y(b[C])} r="4" fill={BLUE} />
          ))}
          {marks.map((k) => {
            const wide = k.text.length * 7.4 + 18;
            const left = Math.max(2, Math.min(plot - wide - 2, cx(k.at) - wide / 2));
            const Y = k.side === 'sell' ? 4 : HT - 50;
            return (
              <g key={`${k.side}${k.at}`} className={`mark ${k.side}`}>
                <line x1={cx(k.at)} x2={cx(k.at)} y1={k.side === 'sell' ? Y + 24 : Y} y2={y(k.price)} />
                <rect x={left} y={Y} width={wide} height="24" rx="12" />
                <text x={left + wide / 2} y={Y + 16.5} textAnchor="middle">
                  {k.text}
                </text>
                <circle cx={cx(k.at)} cy={y(k.price)} r="4" />
              </g>
            );
          })}
          <g className="tag">
            <rect x={plot + 2} y={y(at[C]) - 12} width={PAD - 4} height="24" rx="5" fill="#1668c4" />
            <text x={plot + PAD / 2} y={y(at[C]) + 4.5} textAnchor="middle">
              {fmt(at[C])}
            </text>
          </g>
          {hover != null && (
            <g className="cross">
              <line x1={cx(at[T])} x2={cx(at[T])} y1={TOP - 8} y2={HT - 22} />
              <rect x={Math.max(0, Math.min(plot - 48, cx(at[T]) - 24))} y={HT - 19} width="48" height="18" rx="4" />
              <text x={Math.max(24, Math.min(plot - 24, cx(at[T])))} y={HT - 5} textAnchor="middle">
                {time(at[T])}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

type Mark = { t: number; side: 'buy' | 'sell'; price: number; text: string };
function Candles({
  bars,
  opens,
  positions,
  now,
  time,
  cur,
  label,
}: {
  bars: Bar[];
  opens: number;
  positions: DeskData['positions'];
  now: number;
  time: (v: number) => string;
  cur: string;
  label: string;
}) {
  const { t } = useT();
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const [PAD, TOP, PH, VH, IH] = [66, 34, 250, 46, 44];
  const [vy, ry, my] = [TOP + PH + 8, TOP + PH + VH + 26, TOP + PH + VH + IH + 50];
  const height = my + IH + 22;
  const plot = Math.max(120, w - PAD);
  const view = Math.min(bars.length, Math.max(24, Math.floor(plot / 11)));
  const from = bars.length - view;
  const close = bars.map((b) => b[C]);
  const calc = { e9: ema(close, 9), e21: ema(close, 21), vw: vwap(bars, opens), rsi: rsi(close), macd: macd(close) };
  const clip = useId();
  const seen = bars.slice(from);
  const step = plot / view;
  const cx = (i: number) => (i - from + 0.5) * step;
  const active = positions.findLast((p) => p.closed == null || p.closed > now) ?? positions.at(-1);
  const inside = active && (active.closed == null || active.closed >= seen[0][T]) ? active : undefined;
  let lo = Math.min(...seen.map((b) => b[L]), inside?.entry ?? Infinity);
  let hi = Math.max(...seen.map((b) => b[H]), inside?.entry ?? -Infinity);
  const room = (hi - lo || 1) * 0.08;
  [lo, hi] = [lo - room, hi + room];
  const y = (v: number) => TOP + ((hi - v) / (hi - lo)) * PH;
  const path = (xs: (number | null)[], f: (v: number) => number) => {
    let up = true;
    return xs
      .slice(from)
      .map((v, i) => {
        if (v == null) return ((up = true), '');
        const c = `${up ? 'M' : 'L'}${cx(i + from).toFixed(1)},${f(v).toFixed(1)}`;
        up = false;
        return c;
      })
      .join('');
  };
  const heat = profile(seen, lo, hi);
  const rows = heat.cols[0].length;
  const maxV = Math.max(...seen.map((b) => b[V]), 1);
  const at = hover ?? bars.length - 1;
  const bar = bars[at] ?? bars.at(-1)!;
  const last = bars.at(-1)!;
  const mm = calc.macd;
  const top = Math.max(...[...mm.line.slice(from), ...mm.signal.slice(from), ...mm.bars.slice(from)].map(Math.abs), 1e-9);
  const ym = (v: number) => my + IH / 2 - (v / top) * (IH / 2 - 2);
  const yr = (v: number) => ry + IH - (v / 100) * IH;
  const index = (s: number) => bars.findLastIndex((b) => b[T] <= s);
  const marks: Mark[] = positions.flatMap((p) => [
    { t: p.opened, side: 'buy' as const, price: p.entry, text: `B ${fmt(p.entry * p.qty, 0)}` },
    ...(p.closed != null && p.closed <= now ? [{ t: p.closed, side: 'sell' as const, price: p.exit!, text: `S ${fmt(p.net, 0, true)}` }] : []),
  ]);
  const ticks = [0.1, 0.37, 0.63, 0.9].map((k) => lo + (hi - lo) * k);
  const every = Math.ceil(70 / step);
  const read: [string, ReactNode, string?][] = [
    ['O', fmt(bar[O])],
    ['H', fmt(bar[H])],
    ['L', fmt(bar[L])],
    ['C', fmt(bar[C]), bar[C] >= bar[O] ? UP : DOWN],
    [t('desk.vol'), short(bar[V])],
    ['EMA 9', fmt(calc.e9[at]), '#f2f6ff'],
    ['EMA 21', fmt(calc.e21[at]), BLUE],
    ['VWAP', fmt(calc.vw[at]), '#e0912f'],
  ];
  return (
    <div ref={ref} dir="ltr" className="plot">
      <p className="read">
        {read.map(([k, v, c]) => (
          <span key={k}>
            <bdi>{k}</bdi>{' '}
            <b style={{ color: c }}>
              <bdi>{v}</bdi>
            </b>
          </span>
        ))}
      </p>
      {w > 0 && (
        <svg
          width={w}
          height={height}
          role="img"
          aria-label={`${label}, 5m, ${fmt(last[C])} ${cur}`}
          onPointerMove={(e) => {
            const i = Math.floor((e.clientX - e.currentTarget.getBoundingClientRect().left) / step);
            setHover(i >= 0 && i < view ? i + from : null);
          }}
          onPointerLeave={() => setHover(null)}
        >
          <g className="grid">
            {ticks.map((v) => (
              <g key={v}>
                <line x1="0" x2={plot} y1={y(v)} y2={y(v)} />
                <text x={plot + 8} y={y(v) + 4}>
                  {fmt(v)}
                </text>
              </g>
            ))}
          </g>
          <g className="heat">
            {heat.cols.map((col, i) =>
              col.map(
                (v, r) =>
                  v / heat.max > 0.03 && (
                    <rect
                      key={`${i}-${r}`}
                      x={i * step}
                      width={step}
                      y={TOP + PH - ((r + 1) / rows) * PH}
                      height={PH / rows}
                      fill={v / heat.max > 0.55 ? '#2a8f86' : '#1f5fbf'}
                      opacity={(0.08 + 0.42 * (v / heat.max) ** 0.7).toFixed(2)}
                      shapeRendering="crispEdges"
                    />
                  ),
              ),
            )}
            {heat.cols.at(-1)!.map((v, r) => (
              <rect
                key={r}
                x={plot - (v / heat.max) * 58}
                width={(v / heat.max) * 58}
                y={TOP + PH - ((r + 1) / rows) * PH + 1}
                height={PH / rows - 2}
                fill="#9db4e8"
                opacity="0.28"
              />
            ))}
          </g>
          {inside && (
            <g>
              <line x1="0" x2={plot} y1={y(inside.entry)} y2={y(inside.entry)} className="dash" />
              <text x="6" y={y(inside.entry) - 6} className="lbl">
                {t('desk.entry')} {fmt(inside.entry)}
              </text>
            </g>
          )}
          {seen.map((b, i) => {
            const c = b[C] >= b[O] ? UP : DOWN;
            const X = cx(i + from);
            const bw = Math.max(2, step * 0.62);
            return (
              <g key={b[T]} fill={c} stroke={c}>
                <line x1={X} x2={X} y1={y(b[H])} y2={y(b[L])} strokeWidth="1.4" />
                <rect x={X - bw / 2} width={bw} y={y(Math.max(b[O], b[C]))} height={Math.max(1.5, Math.abs(y(b[O]) - y(b[C])))} stroke="none" />
                <rect x={X - bw / 2} width={bw} y={vy + VH - (b[V] / maxV) * VH} height={(b[V] / maxV) * VH} stroke="none" opacity="0.55" />
                <rect
                  x={X - bw / 2}
                  width={bw}
                  y={Math.min(ym(0), ym(mm.bars[i + from]))}
                  height={Math.abs(ym(mm.bars[i + from]) - ym(0))}
                  fill={mm.bars[i + from] >= 0 ? UP : DOWN}
                  stroke="none"
                  opacity="0.55"
                />
              </g>
            );
          })}
          <g fill="none" strokeWidth="1.8">
            <clipPath id={clip}>
              <rect width={plot} y={TOP} height={PH} />
            </clipPath>
            <g clipPath={`url(#${clip})`}>
              <path d={path(calc.vw, y)} stroke="#e0912f" strokeDasharray="5 4" />
              <path d={path(calc.e21, y)} stroke={BLUE} />
              <path d={path(calc.e9, y)} stroke="#f2f6ff" />
            </g>
            <path d={path(calc.rsi, yr)} stroke="#dfe7ff" strokeWidth="1.4" />
            <path d={path(mm.line, ym)} stroke={BLUE} strokeWidth="1.4" />
            <path d={path(mm.signal, ym)} stroke="#e0912f" strokeWidth="1.4" />
          </g>
          <g className="grid">
            {[30, 70].map((v) => (
              <line key={v} x1="0" x2={plot} y1={yr(v)} y2={yr(v)} strokeDasharray="3 4" />
            ))}
            <text x="4" y={ry - 4}>
              RSI 14 <tspan className="hot">{fmt(calc.rsi[at], 1)}</tspan>
            </text>
            <text x="4" y={my - 6}>
              MACD 12 26 9 <tspan fill={BLUE}>{fmt(mm.line[at], 3)}</tspan> <tspan fill="#e0912f">{fmt(mm.signal[at], 3)}</tspan>{' '}
              <tspan className="hot">{fmt(mm.bars[at], 3)}</tspan>
            </text>
            {seen.map(
              (b, i) =>
                (view - 1 - i) % every === 0 &&
                i > 1 &&
                i < view - 1 && (
                  <text key={b[T]} x={cx(i + from)} y={height - 5} textAnchor="middle">
                    {time(b[T])}
                  </text>
                ),
            )}
          </g>
          {marks.map((k) => {
            const i = index(k.t);
            if (i < from) return null;
            const wide = k.text.length * 7.4 + 18;
            const left = Math.max(2, Math.min(plot - wide - 2, cx(i) - wide / 2));
            const Y = k.side === 'sell' ? 4 : TOP + PH - 28;
            return (
              <g key={`${k.side}${k.t}`} className={`mark ${k.side}`}>
                <line x1={cx(i)} x2={cx(i)} y1={k.side === 'sell' ? Y + 24 : Y} y2={y(k.price)} />
                <rect x={left} y={Y} width={wide} height="24" rx="12" />
                <text x={left + wide / 2} y={Y + 16.5} textAnchor="middle">
                  {k.text}
                </text>
                <circle cx={cx(i)} cy={y(k.price)} r="4" />
              </g>
            );
          })}
          <line x1="0" x2={plot} y1={y(last[C])} y2={y(last[C])} className="dash" opacity="0.5" />
          <g className="tag">
            <rect x={plot + 2} y={y(last[C]) - 12} width={PAD - 4} height="24" rx="5" fill={last[C] >= last[O] ? '#0f7a4b' : '#b3263f'} />
            <text x={plot + PAD / 2} y={y(last[C]) + 4.5} textAnchor="middle">
              {fmt(last[C])}
            </text>
          </g>
          {hover != null && hover >= from && hover < bars.length && (
            <g className="cross">
              <line x1={cx(hover)} x2={cx(hover)} y1={TOP - 8} y2={my + IH} />
              <rect x={Math.max(0, Math.min(plot - 48, cx(hover) - 24))} y={height - 19} width="48" height="18" rx="4" />
              <text x={Math.max(24, Math.min(plot - 24, cx(hover)))} y={height - 5} textAnchor="middle">
                {time(bar[T])}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

/* ------------------------------------------------------------ balance and trades */
function Balance({ x }: { x: Ctx }) {
  const { t } = useT();
  const { d, m, time, cash } = x;
  return (
    <Panel
      extra={t('desk.since', { time: time(d.run!.opens), base: `${fmt(d.base)} ${x.cur}` })}
      tabs={[
        ['desk.balance', <Curve key="b" x={x} />],
        ['desk.trades', <Closed key="t" x={x} rows={m.closed} open={m.open} />],
      ]}
    >
      <span className="sr" data-testid="desk-total">
        {cash(m.total)}
      </span>
    </Panel>
  );
}
function Curve({ x }: { x: Ctx }) {
  const { t } = useT();
  const { m, d, time, cash } = x;
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const id = useId();
  const [PAD, HT] = [86, 210];
  const plot = Math.max(120, w - PAD);
  const pts = m.curve;
  const vs = pts.map((p) => p[1]);
  const span = Math.max(Math.max(...vs) - Math.min(...vs), Math.abs(d.base) * 0.002, 1);
  const [lo, hi] = [Math.min(...vs) - span * 0.25, Math.max(...vs) + span * 0.45];
  const [t0, t1] = [pts[0][0], Math.max(pts.at(-1)![0], pts[0][0] + 1)];
  const X = (v: number) => ((v - t0) / (t1 - t0)) * (plot - 14);
  const Y = (v: number) => 8 + ((hi - v) / (hi - lo)) * (HT - 34);
  const line = pts.map((p) => `${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join(' ');
  const near = (s: number) => pts.reduce((a, p) => (Math.abs(p[0] - s) < Math.abs(a[0] - s) ? p : a));
  const [tip, value] = hover == null ? pts.at(-1)! : near(hover);
  // a label only where there is room for it; the Trades tab lists every one
  const bubbles: { p: DeskData['positions'][number]; px: number; py: number; show: boolean }[] = [];
  for (const p of [...m.closed].reverse()) {
    const px = X(p.closed!);
    bubbles.push({ p, px, py: Y(near(p.closed!)[1]), show: px - (bubbles.findLast((b) => b.show)?.px ?? -Infinity) > 92 });
  }
  return (
    <div ref={ref} dir="ltr" className="plot">
      {w > 0 && (
        <svg
          width={w}
          height={HT}
          role="img"
          aria-label={`${t('desk.balance')} ${cash(m.total)} ${x.cur}`}
          onPointerMove={(e) => {
            const s = t0 + ((e.clientX - e.currentTarget.getBoundingClientRect().left) / (plot - 14)) * (t1 - t0);
            setHover(s <= t1 ? s : null);
          }}
          onPointerLeave={() => setHover(null)}
        >
          <defs>
            <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#2f86e6" stopOpacity="0.55" />
              <stop offset="1" stopColor="#2f86e6" stopOpacity="0.05" />
            </linearGradient>
          </defs>
          <g className="grid">
            {[0.15, 0.5, 0.85].map((k) => (
              <g key={k}>
                <line x1="0" x2={plot} y1={Y(lo + (hi - lo) * k)} y2={Y(lo + (hi - lo) * k)} />
                {Math.abs(Y(lo + (hi - lo) * k) - Y(value)) > 18 && (
                  <text x={plot + 8} y={Y(lo + (hi - lo) * k) + 4}>
                    {fmt(lo + (hi - lo) * k, 0)}
                  </text>
                )}
              </g>
            ))}
            {[0.12, 0.5, 0.88].map((k) => (
              <text key={k} x={plot * k} y={HT - 5} textAnchor="middle">
                {time(t0 + (t1 - t0) * k)}
              </text>
            ))}
          </g>
          <polygon points={`0,${HT - 24} ${line} ${X(t1)},${HT - 24}`} fill={`url(#${id})`} />
          <polyline points={line} className="glow" />
          {bubbles.map(({ p, px, py, show }) => (
            <g key={p.id} className={`bubble ${tone(p.net ?? 0)}`}>
              <title>{`${p.symbol} ${cash(p.net ?? 0, true)} ${time(p.closed!)}`}</title>
              <circle cx={px} cy={py} r={show ? 9 : 5} />
              {show && (
                <>
                  <text x={px} y={py + 3.5} textAnchor="middle" className="in">
                    {p.symbol.slice(0, 1)}
                  </text>
                  <text x={Math.max(34, Math.min(plot - 34, px))} y={Math.max(14, py - 16)} textAnchor="middle">
                    {cash(p.net ?? 0, true, 0)}
                  </text>
                </>
              )}
            </g>
          ))}
          <line x1={X(tip)} x2={plot} y1={Y(value)} y2={Y(value)} className="dash" />
          <circle cx={X(tip)} cy={Y(value)} r="5" className="end-dot" />
          <g className="tag">
            <rect x={plot + 2} y={Y(value) - 12} width={PAD - 4} height="24" rx="5" fill="#1668c4" />
            <text x={plot + PAD / 2} y={Y(value) + 4.5} textAnchor="middle">
              {fmt(value, 0)}
            </text>
          </g>
          {hover != null && (
            <g className="cross">
              <line x1={X(tip)} x2={X(tip)} y1="4" y2={HT - 22} />
              <rect x={Math.max(0, Math.min(plot - 48, X(tip) - 24))} y={HT - 19} width="48" height="18" rx="4" />
              <text x={Math.max(24, Math.min(plot - 24, X(tip)))} y={HT - 5} textAnchor="middle">
                {time(tip)}
              </text>
            </g>
          )}
        </svg>
      )}
    </div>
  );
}

function Closed({ x, rows, open }: { x: Ctx; rows: DeskData['positions']; open: Ctx['m']['open'] }) {
  const { t } = useT();
  const { time, cash } = x;
  if (!rows.length && !open.length) return <p className="muted">{t('desk.no_trades')}</p>;
  return (
    <div className="scroller" tabIndex={0} role="group" aria-label={t('desk.trades')}>
      <table className="plain">
        <thead>
          <tr>
            {['col.symbol', 'col.qty', 'col.entry', 'col.exit', 'desk.result', 'desk.state'].map((k) => (
              <th key={k}>{t(k)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {[...open, ...rows].map((p) => {
            const live = open.includes(p as Ctx['m']['open'][number]);
            const net = live ? (p as Ctx['m']['open'][number]).now : p.net!;
            return (
              <tr key={p.id}>
                <td>
                  <A to={x.d.run!.test ? TEST_PAGE : `opportunities/${p.opp}`}>{p.symbol}</A>
                </td>
                <td>
                  <N>{p.qty}</N>
                </td>
                <td>
                  <N>
                    {cash(p.entry)} · {time(p.opened)}
                  </N>
                </td>
                <td>
                  <N>{live ? '—' : `${cash(p.exit!)} · ${time(p.closed!)}`}</N>
                </td>
                <td>
                  <N className={tone(net)}>{cash(net, true)}</N>
                </td>
                <td>{live ? t('col.open') : t(`reason.exit_short.${p.exit_reason}`)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/* ------------------------------------------------------------ lists */
function Fills({ x }: { x: Ctx }) {
  const { t } = useT();
  const { m, d, time, cash } = x;
  const row = (o: (typeof m.fills)[number], filled: boolean) => {
    const p = d.positions.find((v) => v.opp === o.opp);
    const gain = p && p.exit ? (p.exit / p.entry - 1) * 100 : null;
    const sold = o.side === 'sell' && filled;
    return (
      <li key={o.id} className={sold ? tone(p?.net ?? 0) : o.side}>
        <button onClick={() => x.focus(o.i)}>
          <N>{time(filled ? o.done! : o.requested)}</N>
          <b>{t(`desk.${o.side}`)}</b>
          <Coin s={o.symbol} />
          <strong>{o.symbol}</strong>
          <N className="mid">{!filled ? t(`order.${o.status}`) : sold && gain != null ? `${fmt(gain, 1, true)}%` : ''}</N>
          <N className="amt">{!filled ? fmt(o.qty, 0) : sold ? cash(p?.net ?? 0, true) : cash(o.qty * o.price!, false, 0)}</N>
        </button>
      </li>
    );
  };
  return (
    <Panel
      extra={t('desk.n_fills', { n: m.fills.length })}
      tabs={[
        [
          'desk.fills',
          <ul key="f" className="rows">
            {m.fills.map((o) => row(o, true))}
            {!m.fills.length && <li className="muted none">{t('desk.no_trades')}</li>}
          </ul>,
        ],
        [
          'desk.orders',
          <ul key="o" className="rows">
            {m.orders.map((o) => row(o, false))}
            {!m.orders.length && <li className="muted none">{t('desk.no_orders')}</li>}
          </ul>,
        ],
      ]}
    />
  );
}

function Scanner({ x, said, current }: { x: Ctx; said: Line[]; current?: string }) {
  const { t } = useT();
  const { d, m, now } = x;
  const spoke = (s: string) => said.findLast((l) => l.symbol === s && l.job !== 'logger')?.at ?? 0;
  const list = d.symbols
    .map((s) => {
      const bars = known(d.bars[s.id], now);
      const first = bars.find((b) => b[T] >= d.run!.opens);
      const held = m.open.some((p) => p.i === s.id);
      return { s, bars, held, day: first ? (bars.at(-1)![C] / first[O] - 1) * 100 : null, seen: spoke(s.symbol) };
    })
    .sort((a, b) => Number(b.held) - Number(a.held) || b.seen - a.seen || a.s.priority - b.s.priority);
  return (
    <Panel
      className="scan"
      extra={d.run!.test ? t('desk.top_traded', { n: list.length }) : t('desk.n_symbols', { n: list.length })}
      tabs={[
        [
          'desk.scanner',
          <ul key="s" className="rows">
            {list.map(({ s, bars, held, day }) => (
              <li key={s.id} className={held ? 'hot' : ''}>
                <button onClick={() => x.focus(s.id)} aria-pressed={s.id === current}>
                  <Coin s={s.symbol} />
                  <strong>{s.symbol}</strong>
                  <span className="mid">{day == null ? t(`watch.${s.state}`) : t(d.run!.test ? 'desk.change_first' : 'desk.day_change')}</span>
                  <N className={held ? '' : tone(day ?? 0)}>{day == null ? '' : `${fmt(day, 1, true)}%`}</N>
                  {held ? (
                    <b>{t('desk.holding')}</b>
                  ) : (
                    <Spark
                      xs={(day == null ? bars : bars.filter((b) => b[T] >= d.run!.opens)).slice(-40).map((b) => b[C])}
                      up={day == null ? undefined : day >= 0}
                    />
                  )}
                </button>
              </li>
            ))}
          </ul>,
        ],
      ]}
    />
  );
}
