'use client';
import { useState } from 'react';
import { translate } from '@/i18n';
import { DESK_PAGE, TEST_PAGE } from '@/lib/day-path';
import { A, Badge, Card, Empty, Money, Num, State, Time, useAct, useApi, useT, type Row } from '../core';
import { Plain } from '../table';

const TZ = 'Asia/Riyadh';
const NAMES: Record<string, [string, string]> = { '1120': ['الراجحي', 'Al Rajhi'], '2010': ['سابك', 'SABIC'], '2222': ['أرامكو', 'Aramco'] };
const TONE: Record<string, string> = { armed: 'queued', running: 'active', done: 'done', incomplete: 'failed', stopped: 'cancelled' };
export const isOn = (p: Row) => p.status === 'armed' || p.status === 'running';

/** Codes come from the test itself, the shared risk rules or the provider connection. */
function useWhy() {
  const { lang, t } = useT();
  return (code?: string | null) =>
    code ? (['test_reason', 'reason', 'conn_error'].map((k) => translate(lang, `${k}.${code}`, {}, null)).find((x) => x) ?? t('test.other_reason')) : null;
}
/** `names` comes from the scanned lists; the three shares of the first tests have their own. */
const Share = ({ s, names }: { s: string; names?: Record<string, [string, string]> }) => {
  const { lang } = useT();
  const own = NAMES[s] ?? names?.[s];
  return (
    <span>
      {own?.[lang === 'ar' ? 0 : 1] || own?.[lang === 'ar' ? 1 : 0]} <bdi className="muted">{s}</bdi>
    </span>
  );
};
/** Realized result plus what an open position is worth at the last price seen. */
const worth = (p: Row) => {
  const s = p.state ?? {};
  const pos = s.position;
  const last = pos && s.last?.[pos.symbol]?.price;
  return { cash: s.cash ?? p.capital, pos, last, open: pos && last ? (last - pos.entry) * pos.qty - pos.fee : null, net: s.closed ? s.net : null };
};

/** A test that waits for its day or runs now: prices seen, the position, and the stop button. */
export function TestNow({ p }: { p: Row }) {
  const { t } = useT();
  const { act, busy } = useAct();
  const w = worth(p);
  const last = Object.values((p.state?.last ?? {}) as Record<string, Row>);
  return (
    <Card
      className="hot"
      title={t(p.status === 'running' ? 'test.is_running' : 'test.is_waiting')}
      extra={<Badge v={TONE[p.status]} k="test_state" live={p.status === 'running'} />}
    >
      <div data-testid="price-test" className="stack">
        <p>
          <bdi>{p.session_date}</bdi> · {t('test.hours')} · {t('trade.capital')} <Money v={p.capital} cur="SAR" />
        </p>
        {last.length > 0 && (
          <Plain
            rows={last}
            cols={[
              { k: 'symbol', cell: (x) => <Share s={x.symbol} names={p.state?.names} /> },
              { k: 'price', label: 'test.price', cell: (x) => <Money v={x.price} cur="SAR" /> },
              { k: 'market_at', label: 'test.market_at', cell: (x) => <Time v={x.market_at} tz={TZ} date={false} /> },
            ]}
          />
        )}
        {p.status === 'running' && (
          <p className="small muted">
            {t('test.seen', { ok: p.seen.ok, n: p.seen.n })}
            {!p.seen.n && ` · ${t('test.first')}`}
          </p>
        )}
        {w.pos && (
          <p className="note">
            {t('test.open')} <Share s={w.pos.symbol} names={p.state?.names} /> · <Num v={w.pos.qty} d={0} /> · {t('test.open_result')}{' '}
            <Money v={w.open} cur="SAR" sign />
          </p>
        )}
        {p.state?.pending && (
          <p className="note">
            {t(p.state.pending.side === 'buy' ? 'test.pending_buy' : 'test.pending_sell')} <Share s={p.state.pending.symbol} names={p.state?.names} />
          </p>
        )}
        <div className="row">
          <A to={DESK_PAGE} className="btn main">
            {t('day.open_desk')}
          </A>
          <button className="btn stop" disabled={busy} onClick={() => act('quote-pilot.stop', { id: p.id }, 'test.stopped')}>
            {t('test.stop')}
          </button>
        </div>
        <p className="small muted">{t('test.stop_note')}</p>
      </div>
    </Card>
  );
}

/** What still blocks a test, each with the page that fixes it. */
export function TestReady({ ready }: { ready: Row }) {
  const { t } = useT();
  const items: [string, boolean, string][] = [
    ['test.need_feed', ready.feed, 'settings/connections?add=1&provider=sahmk'],
    ['test.need_wallet', ready.wallet, 'settings/connections?add=1&provider=internal_paper'],
  ];
  if (items.every((x) => x[1])) return null;
  return (
    <ul className="proofs" data-testid="test-ready">
      {items.map(([k, ok, to]) => (
        <li key={k} className={ok ? 'met' : 'unmet'}>
          <span className="mark" aria-hidden>
            {ok ? '✓' : '○'}
          </span>
          <span>
            {t(k)}{' '}
            {!ok && (
              <>
                <A to={to}>{t('start.connect')}</A> · <A to="settings/connections">{t('test.assign')}</A>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One line for Today and other pages. */
export function useTestLine() {
  const { t } = useT();
  const why = useWhy();
  return (p: Row) => {
    if (p.status === 'armed') return t('test.line_armed', { day: p.session_date });
    const w = worth(p);
    if (p.status === 'running') return t(w.pos ? 'test.line_open' : 'test.line_running');
    if (w.net == null) return `${t(p.status === 'done' ? 'test.line_no_trade' : 'test.line_partial')} ${why(p.reason) ?? ''}`.trim();
    return t('test.line_done', { net: `${w.net > 0 ? '+' : ''}${Number(w.net).toFixed(2)} SAR` });
  };
}

/** Every test, and for the chosen one its decisions, its waits and each price that was read. */
export function TestLog({ d }: { d: Row }) {
  const { t } = useT();
  const why = useWhy();
  const [selected, setSelected] = useState('');
  const pilots = d.pilots as Row[];
  if (!pilots.length)
    return (
      <Card title={t('test.log')}>
        <Empty k="price_tests" />
      </Card>
    );
  const p = pilots.find((x) => x.id === selected) ?? pilots.find(isOn) ?? pilots[0];
  const seen = (d.observations as Row[]).filter((x) => x.pilot_id === p.id);
  const events = [...((p.state?.events ?? []) as Row[])].reverse();
  const steps = events.filter((x) => x.kind !== 'wait' && x.kind !== 'scan');
  const waits = events.filter((x) => x.kind === 'wait' || (x.kind === 'scan' && x.looking && !x.found)).length;
  const w = worth(p);
  return (
    <Card title={t('test.log')} className="trade-log">
      <div className="stack" data-testid="test-log">
        <label className="field narrow">
          <span>{t('test.which')}</span>
          <select value={p.id} onChange={(e) => setSelected(e.target.value)}>
            {pilots.map((x) => (
              <option key={x.id} value={x.id}>
                {x.session_date} · {t(`test_state.${TONE[x.status]}`)}
              </option>
            ))}
          </select>
        </label>
        <Plain
          rows={[p]}
          cols={[
            { k: 'capital', label: 'trade.capital', cell: () => <Money v={p.capital} cur="SAR" /> },
            { k: 'status', cell: () => <Badge v={TONE[p.status]} k="test_state" /> },
            {
              k: 'quotes',
              label: 'test.quotes',
              cell: () => (
                <bdi className="num">
                  {p.seen.ok} / {p.seen.n}
                </bdi>
              ),
            },
            { k: 'cash', label: 'test.cash', cell: () => <Money v={w.cash} cur="SAR" /> },
            { k: 'net', label: 'test.net', cell: () => <Money v={w.net} cur="SAR" sign /> },
          ]}
        />
        {p.reason && <p className="note warn">{why(p.reason)}</p>}
        {!isOn(p) && w.pos && (
          <p className="note warn">
            {t('test.never_closed')} <Share s={w.pos.symbol} names={p.state?.names} /> · <Num v={w.pos.qty} d={0} />
          </p>
        )}
        {steps.length > 0 ? (
          <ol className="time" aria-label={t('trade.steps')}>
            {steps.map((x, i) => (
              <li key={i} data-kind={x.kind}>
                <span className="badge">{t(`test_event.${x.kind}`)}</span> <Share s={x.symbol} names={p.state?.names} />{' '}
                {x.qty != null && (
                  <>
                    <Num v={x.qty} d={0} /> ×{' '}
                  </>
                )}
                <Money v={x.price ?? x.observed_price} cur="SAR" />
                {x.fee != null && (
                  <>
                    {' '}
                    · {t('test.fee')} <Money v={x.fee} cur="SAR" />
                  </>
                )}
                {x.net != null && (
                  <>
                    {' '}
                    · {t('test.net')} <Money v={x.net} cur="SAR" sign />
                  </>
                )}
                {x.reason && ` · ${why(x.reason)}`}{' '}
                <span className="muted small">
                  <Time v={x.at} tz={TZ} zone />
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="muted">{t(p.status === 'armed' ? 'test.not_started' : isOn(p) ? 'test.no_orders_yet' : 'test.no_orders')}</p>
        )}
        {waits > 0 && <p className="small muted">{t('test.waits', { n: waits })}</p>}
        {seen.length > 0 && (
          <details>
            <summary>{t(p.universe === 'scan' ? 'test.some_quotes' : 'test.all_quotes', { n: seen.length })}</summary>
            <Plain
              rows={seen}
              cols={[
                { k: 'symbol', cell: (x) => <Share s={x.symbol} names={p.state?.names} /> },
                { k: 'price', label: 'test.price', cell: (x) => <Money v={x.price} cur="SAR" /> },
                { k: 'volume', label: 'test.volume', cell: (x) => <Num v={x.volume} d={0} /> },
                { k: 'market_at', label: 'test.market_at', cell: (x) => <Time v={x.market_at} tz={TZ} date={false} /> },
                { k: 'received_at', label: 'test.received_at', cell: (x) => <Time v={x.received_at} tz={TZ} date={false} /> },
                { k: 'result', label: 'test.result', cell: (x) => why(x.result) },
              ]}
            />
          </details>
        )}
        <p className="small muted">{t(p.universe === 'scan' ? 'test.rule_scan' : 'test.rule')}</p>
      </div>
    </Card>
  );
}

/** The tab under Opportunities: the same test and log, started from Trade Today. */
export function QuotePilot() {
  const { t } = useT();
  const r = useApi('quote-pilot', 5000);
  const d = r.data;
  const on = d?.pilots.find(isOn);
  return (
    <State of={r}>
      {d && (
        <>
          <Card title={t('test.title')}>
            <p>{t('test.about')}</p>
            {!on && (
              <div className="row">
                <A to={TEST_PAGE} className="btn main">
                  {t('test.go')}
                </A>
              </div>
            )}
          </Card>
          {on && <TestNow p={on} />}
          <TestLog d={d} />
        </>
      )}
    </State>
  );
}
