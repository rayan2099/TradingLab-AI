'use client';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { marketClock, type Hours } from '@/lib/market-clock';
import { TEST_PAGE } from '@/lib/day-path';
import { LIMITS } from '@/lib/spec';
import { A, Badge, Card, Empty, Money, Num, PageHead, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { Plain } from '../table';
import { TestLog, TestNow, TestReady, isOn, useTestLine } from './quote-pilot';

type Limit = keyof typeof LIMITS;
const MAIN: Limit[] = ['risk_pct', 'max_daily_loss_pct', 'max_open'];
const MORE = (Object.keys(LIMITS) as Limit[]).filter((k) => !MAIN.includes(k));
/** Starting points for a market that has no approved limits or account yet. Nothing applies until the owner presses start. */
const SUGGESTED: Record<Limit, number> = {
  risk_pct: 1,
  max_position_pct: 40,
  max_exposure_pct: 100,
  max_open: 3,
  max_daily_loss_pct: 3,
  max_drawdown_pct: 5,
  max_data_age_min: 20,
};
const COSTS = { fee_bps: 15, min_fee: 1, slippage_bps: 5 };
/** Chosen in place of a strategy: a fixed rule on delayed Saudi prices that only tests the pipeline. */
const TEST = 'price-test';
const FIRST_PRACTICE = '2026-11-17';

/** Set the market, the money and the limits, let the agent trade, and read what it did. */
export function TradePage() {
  const { t, pick } = useT();
  const { space } = useApp();
  const router = useRouter();
  const here = usePathname();
  const sp = useSearchParams();
  const [plan, setPlan] = useState<string | null>(null);
  const wanted = sp.get('market');
  const r = useApi(`trade?${new URLSearchParams({ ...(wanted ? { market: wanted } : {}), ...(plan ? { plan } : {}) })}`, 3000);
  const d = r.data;
  const m = d && (d.markets.find((x: Row) => x.id === wanted) ?? d.markets.find((x: Row) => x.live) ?? d.markets[0]);
  const tests = useApi(space === 'work' && m?.id === 'XSAU' ? 'quote-pilot' : null, 5000).data;
  const test = tests?.pilots.find(isOn);
  // while a test runs, the form comes back only for a market with a strategy to trade
  const hidden = !!test && !d?.strategies.some((s: Row) => (s.markets ?? []).includes(m?.id));
  const choose = (id: string) => {
    setPlan(null);
    router.replace(`${here}?market=${id}`, { scroll: false });
  };
  return (
    <>
      <PageHead title={t('nav.trade')} sub={t('trade.sub')}>
        <span className="badge">{t('trade.paper')}</span>
      </PageHead>
      <State of={r}>
        {d && !m && (
          <Card title={t('trade.no_market')}>
            <p>{t('trade.no_market_text')}</p>
            {space === 'work' && <p>{t('test.free_way')}</p>}
            <div className="row">
              <A to={space === 'sandbox' ? 'overview#prepare' : 'settings/connections?add=1'} className="btn main">
                {t(space === 'sandbox' ? 'day.set_up' : 'start.connect')}
              </A>
            </div>
          </Card>
        )}
        {d && m && (
          <>
            {d.kill && (
              <p className="note bad">
                <A to="portfolio?tab=risk">{t('day.kill')}</A>
              </p>
            )}
            {test && <TestNow p={test} seen={tests!.observations.filter((x: Row) => x.pilot_id === test.id)} />}
            {m.live || m.scheduled ? (
              <Working m={m} />
            ) : hidden ? null : (
              <Setup key={`${m.id}:${m.next_date}:${d.plans[0]?.id}`} m={m} d={d} tests={tests} choose={choose} onStart={() => setPlan(null)} />
            )}
            {(m.live || m.scheduled || hidden) && d.markets.length > 1 && (
              <label className="field narrow">
                <span>{t('trade.other_market')}</span>
                <select value={m.id} onChange={(e) => choose(e.target.value)}>
                  {d.markets.map((x: Row) => (
                    <option key={x.id} value={x.id}>
                      {pick(x, 'name')}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {tests && (tests.pilots.length > 0 || !d.plans.length) && <TestLog d={tests} />}
            {!(tests && !d.plans.length) && <Log d={d} plan={d.plan_id} pick={setPlan} />}
          </>
        )}
      </State>
    </>
  );
}

/** The agent has the market: what it is doing, where to watch it, how to stop it. */
function Working({ m }: { m: Row }) {
  const { t, pick } = useT();
  const { act, busy } = useAct();
  return (
    <Card
      className="hot"
      title={t(m.live ? 'trade.is_trading' : 'trade.is_waiting', { market: pick(m, 'name') })}
      extra={<Badge v={m.live ? 'active' : 'queued'} k="trade_state" live={!!m.live} />}
    >
      {m.live ? (
        <p>
          {t(`mode.${m.live.mode}`)} · <bdi>{m.live.date}</bdi> · {t(m.live.status === 'paused' ? 'status.paused' : `phase.${m.live.phase}`)} ·{' '}
          {t('trade.open_now', { n: m.open })}
        </p>
      ) : (
        <p>
          {m.next_run_at ? (
            <>
              {t('trade.starts_at')} <Time v={m.next_run_at} tz={m.tz} zone />
            </>
          ) : (
            t('trade.arming')
          )}{' '}
          · {t(m.once ? 'trade.once' : 'trade.every')}
        </p>
      )}
      <div className="row">
        {m.live && (
          <A to={`desk?market=${m.id}&run=${m.live.id}`} className="btn main">
            {t('day.open_desk')}
          </A>
        )}
        <button className="btn stop" disabled={busy} onClick={() => act('trade.stop', { exchange_id: m.id }, m.open ? 'trade.stopping' : 'trade.stopped')}>
          {t('trade.stop')}
        </button>
      </div>
      <p className="small muted">
        {t('trade.stop_note')} <A to="portfolio?tab=risk">{t('kill.title')}</A>
      </p>
    </Card>
  );
}

const Amount = ({
  label,
  value,
  set,
  range,
  unit,
  note,
}: {
  label: string;
  value: string;
  set: (v: string) => void;
  range?: readonly [number, number];
  unit?: string;
  note?: ReactNode;
}) => (
  <label className="field">
    <span>
      {label} {unit && <bdi className="muted">{unit}</bdi>}
    </span>
    <input
      type="number"
      dir="ltr"
      inputMode="decimal"
      step="any"
      required
      min={range?.[0]}
      max={range?.[1]}
      value={value}
      onChange={(e) => set(e.target.value)}
    />
    {note && <span className="small muted">{note}</span>}
  </label>
);

function Setup({ m, d, tests, choose, onStart }: { m: Row; d: Row; tests: Row | null; choose: (id: string) => void; onStart: () => void }) {
  const { t, pick, strat } = useT();
  const { shell, space } = useApp();
  const { act, busy } = useAct();
  const demo = space === 'sandbox';
  const usable = d.strategies.filter((s: Row) => (s.markets ?? []).includes(m.id));
  const [mode, setMode] = useState(demo ? 'replay' : 'monitor');
  const [date, setDate] = useState<string>(m.next_date ?? (demo ? FIRST_PRACTICE : ''));
  const [once, setOnce] = useState(true);
  const [capital, setCapital] = useState<string | null>(null);
  const [limits, setLimits] = useState<Record<string, string>>(() =>
    Object.fromEntries((Object.keys(LIMITS) as Limit[]).map((k) => [k, String(m.limits?.[k] ?? SUGGESTED[k])])),
  );
  const [costs, setCosts] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(COSTS).map(([k, v]) => [k, String(v)])));
  const [strategy, setStrategy] = useState<string>(usable.find((s: Row) => s.id === m.active_id)?.id ?? usable[0]?.id ?? '');
  const testing = !!tests && !tests.pilots.some(isOn) && (strategy === TEST || !usable.length);
  const [testDay, setTestDay] = useState('');
  const day = testDay || tests?.days[0] || '';
  const e = (shell?.exchanges as (Hours & Row)[] | undefined)?.find((x) => x.id === m.id);
  const clock = e && shell ? marketClock(e, Date.parse(shell.now)) : null;
  // the test has its own cash, so an empty account starts from the amount of the last test
  const balance = Math.round((m.cash + m.held) * 100) / 100;
  const typed = capital ?? String((testing && balance <= 0 ? tests.pilots[0]?.capital : m.account_id ? balance : '') ?? '');
  const money = Number(typed) || 0;
  const share = (k: Limit) => (money ? <Money v={(money * Number(limits[k] || 0)) / 100} cur={m.currency} /> : null);
  const numbers = (x: Record<string, string>) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, Number(v)]));
  const blocked = d.kill
    ? 'error.risk.kill_switch'
    : testing
      ? !tests.ready.feed
        ? 'error.quote.feed'
        : !tests.ready.wallet
          ? 'error.quote.wallet'
          : !day
            ? 'error.quote.date'
            : null
      : !usable.length
        ? 'trade.no_strategy'
        : m.other_agent && mode === 'monitor'
          ? 'error.trade.other_agent'
          : null;
  const start = async () => {
    if (testing) {
      await act('quote-pilot.arm', { date: day, capital: money, limits: numbers(limits), ...(m.account_id ? {} : { costs: numbers(costs) }) }, 'test.started');
      return;
    }
    const ok = await act(
      'trade.start',
      {
        exchange_id: m.id,
        capital: money,
        limits: numbers(limits),
        strategy_id: strategy,
        mode,
        once,
        ...(mode === 'replay' ? { date } : {}),
        ...(m.account_id ? {} : { costs: numbers(costs) }),
        requestId: rid(),
      },
      'trade.started',
    );
    if (ok) onStart();
  };
  const limit = (k: Limit) => (
    <Amount
      key={k}
      label={t(`limit.${k}`)}
      value={limits[k]}
      range={LIMITS[k]}
      set={(v) => setLimits({ ...limits, [k]: v })}
      note={k === 'risk_pct' || k === 'max_daily_loss_pct' ? <>= {share(k)}</> : undefined}
    />
  );
  return (
    <form
      className="card hot trade"
      onSubmit={(x) => {
        x.preventDefault();
        if (!busy && !blocked) void start();
      }}
    >
      <fieldset>
        <legend>
          <span className="mark">1</span> {t('trade.s_market')}
        </legend>
        <div className="form">
          <label className="field">
            <span>{t('col.market')}</span>
            <select value={m.id} onChange={(x) => choose(x.target.value)}>
              {d.markets.map((x: Row) => (
                <option key={x.id} value={x.id}>
                  {pick(x, 'name')} · {x.currency}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>{t('trade.when')}</span>
            <select value={testing ? 'monitor' : mode} disabled={testing} onChange={(x) => setMode(x.target.value)}>
              <option value="monitor">{t('trade.w_live')}</option>
              <option value="replay">{t(demo ? 'trade.w_practice' : 'trade.w_past')}</option>
            </select>
          </label>
          {testing ? (
            <label className="field">
              <span>{t('trade.day')}</span>
              <select value={day} onChange={(x) => setTestDay(x.target.value)}>
                {tests.days.map((x: string) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
          ) : mode === 'replay' ? (
            <label className="field">
              <span>{t('trade.day')}</span>
              <input type="date" dir="ltr" required value={date} onChange={(x) => setDate(x.target.value)} />
            </label>
          ) : (
            <label className="field">
              <span>{t('trade.repeat')}</span>
              <select value={once ? 'once' : 'every'} onChange={(x) => setOnce(x.target.value === 'once')}>
                <option value="once">{t('trade.once')}</option>
                <option value="every">{t('trade.every')}</option>
              </select>
            </label>
          )}
        </div>
        {!testing && mode === 'monitor' && clock && (
          <p className="small muted">
            {t(clock.open ? 'trade.market_open' : 'trade.market_closed')}{' '}
            {!clock.open && clock.next && <Time v={new Date(clock.next).toISOString()} tz={m.tz} zone />}
            {m.calendar_status === 'needs_verification' && ` · ${t('schedule.calendar')}`}
          </p>
        )}
        {testing && <p className="small muted">{t('test.when')}</p>}
      </fieldset>
      <fieldset>
        <legend>
          <span className="mark">2</span> {t('trade.s_money')}
        </legend>
        <div className="form">
          <Amount
            label={t('trade.capital')}
            unit={m.currency}
            value={typed}
            range={[1, 1e9]}
            set={setCapital}
            note={
              testing ? (
                t('test.capital_note')
              ) : m.account_id ? (
                <>
                  {t('trade.balance')} <Money v={m.cash + m.held} cur={m.currency} />
                </>
              ) : (
                t('trade.new_account')
              )
            }
          />
          {MAIN.map(limit)}
        </div>
        <details>
          <summary>{t('trade.more_limits')}</summary>
          <div className="form">
            {MORE.map(limit)}
            {!m.account_id &&
              Object.keys(COSTS).map((k) => (
                <Amount key={k} label={t(`field.${k}`)} value={costs[k]} range={[0, 1000]} set={(v) => setCosts({ ...costs, [k]: v })} />
              ))}
          </div>
          {!m.account_id && <p className="small muted">{t('trade.costs_note')}</p>}
        </details>
        {!m.limits && <p className="note warn">{t('trade.suggested')}</p>}
      </fieldset>
      <fieldset>
        <legend>
          <span className="mark">3</span> {t('trade.s_strategy')}
        </legend>
        {usable.length || tests ? (
          <>
            <div className="form">
              <label className="field">
                <span>{t('col.strategy')}</span>
                <select value={testing ? TEST : strategy} onChange={(x) => setStrategy(x.target.value)}>
                  {usable.map((s: Row) => (
                    <option key={s.id} value={s.id}>
                      {strat(s)}
                    </option>
                  ))}
                  {tests && !tests.pilots.some(isOn) && <option value={TEST}>{t('test.option')}</option>}
                </select>
              </label>
            </div>
            {testing && (
              <>
                <p className="note">{t('test.about')}</p>
                <TestReady ready={tests.ready} />
              </>
            )}
            <p className="small muted">
              {t('trade.unproven')} <A to="measure">{t('nav.measure')}</A>
            </p>
          </>
        ) : (
          <p className="note warn">
            {t('trade.no_strategy')} <A to="strategies">{t('nav.strategies')}</A>
          </p>
        )}
      </fieldset>
      <div className="row">
        <button className="btn main big-btn" disabled={busy || !!blocked}>
          {t(testing ? 'test.start' : 'trade.start')}
        </button>
        <span className="small muted">{t(blocked ?? 'trade.start_note')}</span>
      </div>
    </form>
  );
}

const STATUS = (p: Row): string => {
  const run = p.runs.at(-1);
  if (p.problem) return 'failed';
  if (run) return run.status === 'running' ? 'active' : run.status;
  if (p.mode === 'replay') return ['failed', 'blocked', 'cancelled'].includes(p.task_status) ? 'failed' : 'queued';
  return p.armed ? 'queued' : 'cancelled';
};

/** Every start the owner made with what applied then, and below it each step the agent took. */
function Log({ d, plan, pick }: { d: Row; plan: string | null; pick: (id: string) => void }) {
  const { t, reason, strat, lang } = useT();
  const when = new Intl.DateTimeFormat(lang === 'ar' ? 'ar-u-ca-gregory-nu-latn' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (!d.plans.length)
    return (
      <Card title={t('trade.log')}>
        <Empty k="trade_log" />
      </Card>
    );
  const p = d.plans.find((x: Row) => x.id === plan) ?? d.plans[0];
  const sum = (k: string) => p.runs.reduce((a: number, r: Row) => a + (r[k] ?? 0), 0);
  const finished = p.runs.some((r: Row) => r.status === 'done');
  return (
    <Card title={t('trade.log')} className="trade-log">
      <div data-testid="trade-log" className="stack">
        <label className="field narrow">
          <span>{t('trade.which')}</span>
          <select value={p.id} onChange={(e) => pick(e.target.value)}>
            {d.plans.map((x: Row) => (
              <option key={x.id} value={x.id}>
                {when.format(new Date(x.created_at))} · {t(`market.${x.exchange_id}`)} · {t(`mode.${x.mode}`)} {x.session_date ?? ''}
              </option>
            ))}
          </select>
        </label>
        <Plain
          rows={[
            {
              ...p,
              status: STATUS(p),
              strategy_version_id: undefined,
              net: finished ? sum('net') : null,
              trades: finished ? sum('trades') : null,
              risk: `${p.limits.risk_pct}% · ${p.limits.max_daily_loss_pct}% · ${p.limits.max_open}`,
            },
          ]}
          cols={[
            { k: 'created_at', as: 'time', label: 'trade.set_at' },
            { k: 'exchange_id', as: 'market', label: 'col.market' },
            { k: 'capital', label: 'trade.capital', cell: (x) => <Money v={x.capital} cur={x.currency} /> },
            { k: 'risk', label: 'trade.risk_col' },
            { k: 'strategy', label: 'col.strategy', cell: (x) => strat(x) },
            { k: 'status', as: 'badge:trade_state' },
            { k: 'trades', as: 'num:0' },
            { k: 'net', as: 'money:sign' },
          ]}
        />
        {p.problem && (
          <p className="note bad">
            {t('trade.failed')} {reason(p.problem, {}, 'error')}
          </p>
        )}
        {p.runs.map((r: Row) => (
          <p key={r.id} className="row small">
            <A to={`sessions/${r.id}`}>
              {t('session.title', { market: t(`market.${p.exchange_id}`) })} <bdi>{r.date}</bdi>
            </A>
            <Badge v={r.status} k="status" />
            <A to={`desk?market=${p.exchange_id}&run=${r.id}`}>{t('nav.desk')}</A>
          </p>
        ))}
        <ol className="time" aria-label={t('trade.steps')}>
          {d.log.map((x: Row) => (
            <li key={x.id} data-who={x.who}>
              <span className="badge">{t(`trade.by_${x.who}`)}</span>{' '}
              {x.who === 'agent' ? (
                <>
                  <A to={`opportunities/${x.opportunity_id}`}>
                    <bdi>{x.symbol}</bdi>
                  </A>{' '}
                  <Badge v={x.state} k="state" /> {reason(x.reason, x.params)}
                </>
              ) : (
                <>
                  {t(`action.${x.action}`)}
                  {x.detail?.op && ` · ${t(x.detail.op === 'speed' ? 'field.speed' : `op.${x.detail.op}`)}`}
                </>
              )}{' '}
              <span className="muted small">
                <Time v={x.at} tz={x.who === 'agent' ? p.tz : undefined} zone />
              </span>
            </li>
          ))}
          <li data-who="owner">
            <span className="badge">{t('trade.by_owner')}</span> {t('trade.l_start')} <Money v={p.capital} cur={p.currency} />
            {p.moved !== 0 && (
              <>
                {' '}
                ({t(p.moved > 0 ? 'trade.l_in' : 'trade.l_out')} <Money v={Math.abs(p.moved)} cur={p.currency} />)
              </>
            )}{' '}
            <span className="muted small">
              <Time v={p.created_at} zone />
            </span>
          </li>
        </ol>
        <details>
          <summary>{t('trade.all_limits')}</summary>
          <ul className="proofs">
            {(Object.keys(LIMITS) as Limit[]).map((k) => (
              <li key={k}>
                {t(`limit.${k}`)}: <Num v={p.limits[k]} />
              </li>
            ))}
          </ul>
        </details>
      </div>
    </Card>
  );
}

/** The first thing on the home page: is the agent trading, and the one button to let it. */
export function TradeHero({ d }: { d: Row }) {
  const { t, pick } = useT();
  const live = d.live[0];
  const next = d.markets[0];
  const test = d.price_test;
  const line = useTestLine();
  return (
    <section className="hero" aria-label={t('nav.trade')} data-testid="trade-hero">
      <div>
        <h2>{t('nav.trade')}</h2>
        <p>
          {live ? (
            t('trade.is_trading', { market: pick(live, 'name') })
          ) : next ? (
            <>
              {t('trade.is_waiting', { market: pick(next, 'name') })} {next.next_run_at && <Time v={next.next_run_at} tz={next.tz} zone />}
            </>
          ) : test ? (
            line(test)
          ) : (
            t('trade.hero')
          )}
        </p>
      </div>
      <div className="row">
        {live && (
          <A to={`desk?market=${live.exchange_id}&run=${live.id}`} className="btn">
            {t('day.open_desk')}
          </A>
        )}
        <A to={live ? `trade?market=${live.exchange_id}` : !next && test ? TEST_PAGE : 'trade'} className="btn main">
          {t(live || next || test ? 'trade.manage' : 'trade.go')}
        </A>
      </div>
    </section>
  );
}
