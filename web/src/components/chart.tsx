'use client';
import { useState } from 'react';
import { Money, Num, Time, useT, type Row } from './core';

type Candle = { t: number; o: number | null; h: number | null; l: number | null; c: number | null; v: number | null };
const W = 860;
const PAD = { l: 8, r: 112 };
const ticks = (lo: number, hi: number, n = 4) => {
  const step = 10 ** Math.floor(Math.log10((hi - lo) / n || 1));
  const s = [1, 2, 5, 10].map((k) => k * step).find((k) => (hi - lo) / k <= n + 1) ?? step;
  return Array.from({ length: Math.floor(hi / s) - Math.ceil(lo / s) + 1 }, (_, i) => (Math.ceil(lo / s) + i) * s);
};
const label = (t: number, tz: string, day = false) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: tz, ...(day ? { day: '2-digit', month: '2-digit' } : { hour: '2-digit', minute: '2-digit' }) }).format(
    new Date(t * 1000),
  );

/** Candles always read left to right in time, in both languages. Rising candles are hollow and falling
 *  ones are filled, so direction does not depend on colour. */
export function Candles({
  rows,
  levels = [],
  marks = [],
  tz,
  cur,
  cutoff,
}: {
  rows: Candle[];
  levels?: { v: number; k: string }[];
  marks?: { t: number; k: string }[];
  tz: string;
  cur: string;
  cutoff?: number;
}) {
  const { t } = useT();
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const seen = rows.filter((b) => b.c != null);
  if (seen.length < 2) return <div className="empty">{t('empty.candles')}</div>;
  const H = 300;
  const VH = 54;
  const lo = Math.min(...seen.map((b) => b.l!), ...levels.map((l) => l.v));
  const hi = Math.max(...seen.map((b) => b.h!), ...levels.map((l) => l.v));
  const pad = (hi - lo) * 0.06 || 1;
  const y = (v: number) => 8 + ((hi + pad - v) / (hi - lo + 2 * pad)) * (H - 16);
  const step = (W - PAD.l - PAD.r) / rows.length;
  const x = (i: number) => PAD.l + step * (i + 0.5);
  const vmax = Math.max(1, ...rows.map((b) => b.v ?? 0));
  const bw = Math.max(1.5, Math.min(11, step * 0.62));
  const every = Math.ceil(rows.length / 8);
  const b = at == null ? null : rows[at];
  const cut = cutoff ? rows.findIndex((r) => r.t >= cutoff) : -1;
  // neighbouring level labels are pushed apart so they never overlap
  const tags = [...levels]
    .sort((p, q) => q.v - p.v)
    .reduce<{ v: number; k: string; y: number }[]>((all, l) => [...all, { ...l, y: Math.max(y(l.v), (all.at(-1)?.y ?? -99) + 13) }], []);
  return (
    <figure className="stack">
      <div className="chart">
        <svg
          viewBox={`0 0 ${W} ${H + VH + 22}`}
          role="img"
          aria-label={t('chart.candles')}
          onMouseLeave={() => setAt(null)}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.floor((((e.clientX - r.left) / r.width) * W - PAD.l) / step);
            setAt(i >= 0 && i < rows.length ? i : null);
          }}
        >
          {ticks(lo, hi).map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} stroke="#e8ecf0" />
              <text x={W - PAD.r + 6} y={y(v) + 4} opacity={tags.some((l) => Math.abs(l.y - y(v)) < 12) ? 0 : 1}>
                {v.toFixed(2)}
              </text>
            </g>
          ))}
          {cut > 0 && <rect x={x(cut) - step / 2} y={0} width={W - PAD.r - x(cut) + step / 2} height={H + VH} fill="#fdf3e0" />}
          {rows.map((r, i) =>
            r.c == null ? (
              <rect key={r.t} x={x(i) - step / 2} y={8} width={step} height={H - 16} fill="url(#hole)" />
            ) : (
              <g key={r.t} stroke="#142c45" strokeWidth="1.2">
                <line x1={x(i)} x2={x(i)} y1={y(r.h!)} y2={y(r.l!)} />
                <rect
                  x={x(i) - bw / 2}
                  width={bw}
                  y={y(Math.max(r.o!, r.c))}
                  height={Math.max(1, Math.abs(y(r.o!) - y(r.c)))}
                  fill={r.c >= r.o! ? '#fff' : '#142c45'}
                />
                <rect
                  x={x(i) - bw / 2}
                  width={bw}
                  y={H + VH - ((r.v ?? 0) / vmax) * (VH - 8)}
                  height={((r.v ?? 0) / vmax) * (VH - 8)}
                  fill="#9db0c3"
                  stroke="none"
                />
              </g>
            ),
          )}
          <defs>
            <pattern id="hole" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="#fceaea" />
              <line y2="6" stroke="#d98787" strokeWidth="1.5" />
            </pattern>
          </defs>
          {tags.map((l) => (
            <g key={l.k}>
              <line x1={PAD.l} x2={W - PAD.r} y1={y(l.v)} y2={y(l.v)} stroke="#257de0" strokeWidth="1.4" strokeDasharray={l.k === 'entry' ? '' : '5 4'} />
              <text x={W - PAD.r + 4} y={l.y + 4} style={{ fill: '#142c45', fontWeight: 700 }}>
                {l.v.toFixed(2)}
                <tspan dx="6" fontWeight="400">
                  {t(`chart.${l.k}`)}
                </tspan>
              </text>
            </g>
          ))}
          {marks.map((m, k) => {
            const i = rows.findLastIndex((r) => r.t <= m.t);
            return i < 0 ? null : (
              <g key={k}>
                <line x1={x(i)} x2={x(i)} y1={4} y2={H + VH} stroke="#5b6875" strokeDasharray="2 3" />
                <text
                  x={x(i) + (i > rows.length * 0.75 ? -5 : 5)}
                  y={H + 4 - (k % 3) * 14}
                  paintOrder="stroke"
                  stroke="#fff"
                  strokeWidth="3"
                  textAnchor={i > rows.length * 0.75 ? 'end' : 'start'}
                  style={{ fill: '#142c45' }}
                >
                  {t(`chart.${m.k}`)}
                </text>
              </g>
            );
          })}
          {rows.map(
            (r, i) =>
              i % every === 0 && (
                <text key={r.t} x={i ? x(i) : PAD.l} y={H + VH + 16} textAnchor={i ? 'middle' : 'start'}>
                  {label(r.t, tz)}
                </text>
              ),
          )}
          {at != null && <line x1={x(at)} x2={x(at)} y1={0} y2={H + VH} stroke="#142c45" strokeWidth=".7" />}
        </svg>
        {b && (
          <div className="tip" style={at! > rows.length / 2 ? { left: 8 } : { right: 70 }}>
            <div>{label(b.t, tz)}</div>
            {b.c == null ? (
              t('chart.missing')
            ) : (
              <span className="num">
                {`O ${b.o} H ${b.h} L ${b.l} C ${b.c}`}
                <br />
                {`V ${b.v?.toLocaleString('en-US') ?? '—'}`}
              </span>
            )}
          </div>
        )}
      </div>
      <figcaption className="row small muted">
        <span>{t('chart.caption', { cur, tz })}</span>
        <button className="btn" onClick={() => setTable(!table)}>
          {t('chart.table')}
        </button>
      </figcaption>
      {table && (
        <div className="scroll" style={{ maxHeight: 280, overflow: 'auto' }}>
          <table>
            <thead>
              <tr>
                {['time', 'open', 'high', 'low', 'close', 'volume'].map((k) => (
                  <th key={k}>{t(`chart.${k}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.t}>
                  <td>
                    <Time v={r.t} tz={tz} />
                  </td>
                  {(['o', 'h', 'l', 'c'] as const).map((k) => (
                    <td key={k}>
                      <Num v={r[k]} />
                    </td>
                  ))}
                  <td>
                    <Num v={r.v} d={0} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </figure>
  );
}

const COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
/** Equity after costs, all on one scale. At most four lines; the table beside it lists every result. */
export function Equity({ series, cur, start, tz }: { series: { name: string; points: [number, number][] }[]; cur: string; start: number; tz: string }) {
  const { t, join } = useT();
  const [at, setAt] = useState<number | null>(null);
  const shown = series.slice(0, 4).filter((s) => s.points.length > 1);
  if (!shown.length) return null;
  const all = shown.flatMap((s) => s.points);
  const [x0, x1] = [Math.min(...all.map((p) => p[0])), Math.max(...all.map((p) => p[0]))];
  const [lo, hi] = [Math.min(start, ...all.map((p) => p[1])), Math.max(start, ...all.map((p) => p[1]))];
  const H = 240;
  const x = (v: number) => PAD.l + ((v - x0) / (x1 - x0 || 1)) * (W - PAD.l - PAD.r - 10);
  const y = (v: number) => 10 + ((hi - v) / (hi - lo || 1)) * (H - 20);
  const print = (s: { points: [number, number][] }) => s.points.map((p) => p[1]).join();
  const twins = shown.filter((s) => shown.some((o) => o !== s && print(o) === print(s)));
  const near = (s: Row) => s.points.findLast((p: [number, number]) => p[0] <= at!) ?? s.points[0];
  return (
    <figure className="stack">
      {shown.length > 1 && (
        <div className="legend">
          {shown.map((s, i) => (
            <span key={s.name}>
              <i style={{ background: COLORS[i] }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <div className="chart">
        <svg
          viewBox={`0 0 ${W} ${H + 20}`}
          role="img"
          aria-label={t('chart.equity')}
          onMouseLeave={() => setAt(null)}
          onMouseMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const p = (((e.clientX - r.left) / r.width) * W - PAD.l) / (W - PAD.l - PAD.r - 10);
            setAt(p >= 0 && p <= 1 ? x0 + p * (x1 - x0) : null);
          }}
        >
          {ticks(lo, hi).map((v) => (
            <g key={v}>
              <line x1={PAD.l} x2={W - PAD.r - 10} y1={y(v)} y2={y(v)} stroke="#e8ecf0" />
              <text x={W - PAD.r - 4} y={y(v) + 4}>
                {Math.round(v).toLocaleString('en-US')}
              </text>
            </g>
          ))}
          <line x1={PAD.l} x2={W - PAD.r - 10} y1={y(start)} y2={y(start)} stroke="#5b6875" strokeDasharray="4 4" />
          {shown.map((s, i) => (
            <polyline
              key={s.name}
              points={s.points.map((p) => `${x(p[0])},${y(p[1])}`).join(' ')}
              fill="none"
              stroke={COLORS[i]}
              strokeWidth={2 + (shown.length - i - 1) * (twins.includes(s) ? 1.5 : 0)}
              strokeLinejoin="round"
            />
          ))}
          {[0, 0.25, 0.5, 0.75, 1].map((k) => (
            <text key={k} x={x(x0 + k * (x1 - x0))} y={H + 14} textAnchor={k === 0 ? 'start' : k === 1 ? 'end' : 'middle'}>
              {label(x0 + k * (x1 - x0), tz, true)}
            </text>
          ))}
          {at != null && <line x1={x(at)} x2={x(at)} y1={0} y2={H} stroke="#142c45" strokeWidth=".7" />}
        </svg>
        {at != null && (
          <div className="tip" style={x(at) > W / 2 ? { left: 8 } : { right: 80 }}>
            <div>{label(at, tz, true)}</div>
            {shown.map((s) => (
              <div key={s.name}>
                <bdi>{s.name}</bdi> <Money v={near(s)[1]} cur={cur} />
              </div>
            ))}
          </div>
        )}
      </div>
      <figcaption className="small muted">
        {t('chart.equity_caption', { cur })} {twins.length > 1 && t('chart.same_line', { names: join(twins.map((s) => s.name)) })}
      </figcaption>
    </figure>
  );
}
