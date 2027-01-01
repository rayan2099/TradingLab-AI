'use client';
import type { ReactNode } from 'react';
import { TEST_PAGE } from '@/lib/day-path';
import { marketClock, type Hours } from '@/lib/market-clock';
import { A, Time, useApp, useT, type Row } from '../core';
import type { DeskData } from '../desk-state';
import { N, Panel, fmt, tone, type Ctx } from './desk';

/** Hours and minutes, or days and hours when it is long. */
function useSpan() {
  const { t } = useT();
  return (seconds: number) => {
    const min = Math.max(0, Math.round(seconds / 60));
    const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60];
    return d ? t('desk.dur_d', { d, h }) : h ? t('desk.dur_h', { h, m }) : t('desk.dur_m', { m });
  };
}

/** What the owner asks first: which stocks, how much was won and lost, what is at risk, and how long the market has left. */
export function Glance({ x }: { x: Ctx }) {
  const { t, join } = useT();
  const span = useSpan();
  const { m, d, now, time, cash } = x;
  const { opens, closes } = d.run!;
  const [wins, losses] = [m.wins, m.closed.length - m.wins];
  const clock =
    now < opens
      ? t('desk.market_opens', { left: span(opens - now) })
      : now < closes
        ? t('desk.market_open', { left: span(closes - now) })
        : t('desk.market_closed');
  const items: [string, ReactNode, ReactNode, string?][] = [
    ['desk.market', <N key="v">{time(now)}</N>, clock],
    [
      'desk.now_trading',
      m.open.length ? join(m.open.map((p) => p.symbol)) : t('desk.none'),
      m.open.length ? <N className={tone(m.day.running)}>{cash(m.day.running, true)}</N> : t('desk.none_open'),
    ],
    ['desk.traded_today', <N key="v">{m.day.symbols.length}</N>, m.day.symbols.length ? join(m.day.symbols) : t('desk.no_trades')],
    [
      'desk.success',
      t('desk.w_l', { wins, losses }),
      m.closed.length ? t('desk.success_rate', { v: fmt((wins / m.closed.length) * 100, 0) }) : t('desk.none_closed'),
    ],
    ['desk.profit', <N key="v">{cash(m.day.profit, true)}</N>, t('desk.from_trades', { n: wins }), tone(m.day.profit)],
    ['desk.loss', <N key="v">{cash(m.day.loss, true)}</N>, t('desk.from_trades', { n: losses }), tone(m.day.loss)],
    ['desk.risk', <N key="v">{cash(m.day.risk)}</N>, t('desk.risk_note')],
    ['desk.dip', <N key="v">{cash(m.day.dip)}</N>, t('desk.dip_note')],
  ];
  return (
    <dl className="glance" data-testid="desk-glance">
      {items.map(([k, v, note, c]) => (
        <div key={k}>
          <dt>{t(k)}</dt>
          <dd className={c}>{v}</dd>
          <dd className="small muted">{note}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The real time in each market, whatever moment the desk is showing. */
export function Clocks() {
  const { t, pick } = useT();
  const span = useSpan();
  const { shell } = useApp();
  if (!shell) return null;
  const now = Date.parse(shell.now);
  return (
    <div className="clocks" role="group" aria-label={t('desk.clocks')}>
      <span className="muted">{t('desk.clocks')}</span>
      {(shell.exchanges as (Hours & Row)[]).map((e) => {
        const c = marketClock(e, now);
        const left = c.next == null ? '' : span((c.next - now) / 1000);
        const words = c.open ? (left ? 'desk.market_open' : 'desk.market_always') : left ? 'desk.market_opens' : 'desk.market_closed';
        return (
          <span key={e.id} className="chip">
            <span className={`dot ${c.open ? 'on' : ''}`} aria-hidden /> <b>{pick(e, 'name')}</b> <Time v={shell.now} tz={e.tz} date={false} />{' '}
            <span className="muted">
              {t(words, { left })}
              {e.calendar_status === 'needs_verification' && ` · ${t('desk.unverified')}`}
            </span>
          </span>
        );
      })}
    </div>
  );
}

function Table({ label, heads, children }: { label: string; heads: string[]; children: ReactNode }) {
  const { t } = useT();
  return (
    <div className="scroller" tabIndex={0} role="group" aria-label={t(label)}>
      <table className="plain wide-table">
        <thead>
          <tr>
            {heads.map((k) => (
              <th key={k}>{t(k)}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Every stock traded in this session with its times and result, and one line for each earlier day. */
export function Daily({ x }: { x: Ctx }) {
  const { t, join, pick } = useT();
  const span = useSpan();
  const { m, d, now, time, cash } = x;
  const rows = [
    ...m.open.map((p) => ({ p, end: null, price: p.price, net: p.now })),
    ...m.closed.map((p) => ({ p, end: p.closed, price: p.exit!, net: p.net! })),
  ];
  const today = rows.length ? (
    <Table label="desk.traded_today" heads={['desk.stock', 'desk.state', 'desk.result', 'col.qty', 'desk.bought_at', 'desk.sold_at', 'desk.kept']}>
      {rows.map(({ p, end, price, net }) => (
        <tr key={p.id} className={end == null ? 'now' : ''}>
          <td>
            <A to={d.run!.test ? TEST_PAGE : `opportunities/${p.opp}`}>{p.symbol}</A>{' '}
            <small className="muted">
              {pick(
                d.symbols.find((s) => s.id === p.i),
                'name',
              )}
            </small>
          </td>
          <td>{end == null ? <b className="on-air">{t('desk.now_trading')}</b> : t('desk.sold_by', { why: t(`reason.exit_short.${p.exit_reason}`) })}</td>
          <td>
            <N className={tone(net)}>
              {cash(net, true)} ({fmt((net / (p.entry * p.qty)) * 100, 1, true)}%)
            </N>
          </td>
          <td>
            <N>{fmt(p.qty, 0)}</N>
          </td>
          <td>
            <N>
              {time(p.opened)} · {cash(p.entry)}
            </N>
          </td>
          <td>
            <N>
              {time(end ?? now)} · {cash(price)}
            </N>
          </td>
          <td>{span((end ?? now) - p.opened)}</td>
        </tr>
      ))}
    </Table>
  ) : (
    <p className="muted">{t('desk.no_trades')}</p>
  );
  const line = (v: DeskData['days'][number], current = false) => (
    <tr key={v.day} className={current ? 'now' : ''}>
      <td>
        <N>{v.day}</N> {current && <small className="muted">{t('desk.today')}</small>}
      </td>
      <td>{v.symbols.length ? join(v.symbols) : t('desk.none')}</td>
      <td>{t('desk.w_l', { wins: v.wins, losses: v.trades - v.wins })}</td>
      {[v.profit, v.loss, v.net].map((n, i) => (
        <td key={i}>
          <N className={tone(n)}>{cash(n, true)}</N>
        </td>
      ))}
      <td>
        <N>{cash(v.balance)}</N>
      </td>
    </tr>
  );
  const current = {
    day: d.run!.date,
    trades: m.closed.length,
    symbols: m.day.symbols,
    wins: m.wins,
    profit: m.day.profit,
    loss: m.day.loss,
    net: m.change,
    balance: m.total,
  };
  const heads = ['desk.day', 'desk.stocks', 'desk.success', 'desk.profit', 'desk.loss', 'desk.net', 'desk.end_balance'];
  return (
    <Panel
      className="daily"
      extra={x.cur}
      tabs={[
        ['desk.traded_today', today],
        [
          'desk.by_day',
          <Table key="d" label="desk.by_day" heads={heads}>
            {line(current, true)}
            {d.days.map((v) => line(v))}
          </Table>,
        ],
      ]}
    />
  );
}
