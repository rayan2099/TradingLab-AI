'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { A, Badge, Card, Day, Empty, Facts, Money, Num, PageHead, State, Time, useAct, useApi, useApp, useT, rid, type Row } from '../core';
import { Plain, type Col } from '../table';

export const OPP_COLS: Col[] = [
  { k: 'symbol', sort: true },
  { k: 'exchange_id', as: 'market', label: 'col.market' },
  { k: 'platform' },
  { k: 'strategy', as: 'strategy' },
  { k: 'state', as: 'badge:state', sort: true },
  { k: 'reason', as: 'reason' },
  { k: 'timeframe', as: 'code:tf' },
  { k: 'updated_at', as: 'time', sort: true },
  { k: 'next_action', as: 'code:next' },
];

const two = (a: React.ReactNode, b: React.ReactNode) => (
  <>
    {a}
    <br />
    <span className="muted small">{b}</span>
  </>
);
/** The same facts as the full list, in fewer columns so that the alerts fit beside them. */
function useTodayCols(): Col[] {
  const { t, strat, reason } = useT();
  return [
    OPP_COLS[0],
    { k: 'exchange_id', label: 'col.market_platform', cell: (r) => two(t(`market.${r.exchange_id}`), r.platform ?? '—') },
    { k: 'strategy', label: 'col.strategy_tf', cell: (r) => two(strat(r), t(`tf.${r.timeframe}`)) },
    { k: 'state', label: 'col.state_updated', cell: (r) => two(<Badge v={r.state} k="state" />, <Time v={r.updated_at} tz={r.tz} date={false} />) },
    {
      k: 'reason',
      as: 'reason',
      label: 'col.reason_next',
      cell: (r) => two(reason(r.reason, r.params), `${t('col.next_action')}: ${t(`next.${r.next_action}`)}`),
    },
  ];
}
const Period = ({ a, b }: { a: string; b: string }) =>
  a.slice(0, 10) === b.slice(0, 10) ? (
    <Day v={a} />
  ) : (
    <span>
      <Day v={a} /> – <Day v={b} />
    </span>
  );

export function AgentStatus() {
  const { shell, space } = useApp();
  const { t, reason } = useT();
  if (!shell) return null;
  const { worker, task, running } = shell;
  const down = !worker?.alive;
  const next = shell.exchanges
    .filter((e: Row) => e.schedule_id && !e.paused && e.next_run_at)
    .sort((a: Row, b: Row) => (a.next_run_at < b.next_run_at ? -1 : 1))[0];
  const live = running.filter((r: Row) => r.status === 'running');
  const feeds = shell.connections.filter((c: Row) => c.kind === 'market_data');
  return (
    <Card
      title={t('agent.status')}
      extra={
        <Badge
          v={down ? 'error' : live.length || task?.status === 'running' || task?.status === 'queued' ? 'active' : 'idle'}
          k="agent.state"
          live={!down && live.length > 0}
        />
      }
    >
      <Facts
        items={[
          [
            t('agent.doing'),
            live.length ? (
              live.map((r: Row) => (
                <div key={r.id}>
                  <A to={`sessions/${r.id}`}>{t('agent.following', { market: t(`market.${r.exchange_id}`) })}</A> · {t(`mode.${r.mode}`)}
                </div>
              ))
            ) : task ? (
              <A to={`agent/${task.id}`}>{task.title || t(`kind.${task.kind}`)}</A>
            ) : (
              t('agent.nothing')
            ),
          ],
          [t('agent.last_activity'), <Time key="a" v={shell.last_activity} />],
          [
            t('agent.next_run'),
            next ? (
              <>
                <Time v={next.next_run_at} tz={next.tz} zone /> · {t(`market.${next.id}`)}
              </>
            ) : (
              t('agent.no_schedule')
            ),
          ],
          [
            t('agent.data_state'),
            feeds.length ? (
              <A to="markets">{t('agent.feeds_up', { a: feeds.filter((c: Row) => c.status === 'connected').length, b: feeds.length })}</A>
            ) : (
              t('agent.no_feeds')
            ),
          ],
        ]}
      />
      {down && (
        <p className="note bad">
          {t('agent.worker_down')} {worker && <Time v={worker.at} />}
        </p>
      )}
      {task?.status === 'blocked' && (
        <p className="note warn">
          {t('agent.blocked')} <A to={`agent/${task.id}`}>{reason(task.block_code, {}, 'block')}</A>
        </p>
      )}
      {space === 'work' && !shell.connections.length && !down && <p className="muted">{t('agent.idle_reason')}</p>}
    </Card>
  );
}

export function Performance({ d }: { d: Row }) {
  const { t, strat, reason } = useT();
  return (
    <div className="two">
      <div className="stack">
        <h3>{t('perf.historical')}</h3>
        {d.historical.length ? (
          d.historical.map((h: Row) => (
            <div key={h.exchange_id} className="stack">
              <div className="row">
                <b>{t(`market.${h.exchange_id}`)}</b>
                <A to={`strategies/${h.version_id}`}>{strat(h)}</A>
                <Badge v={h.outcome} k="outcome" />
              </div>
              <Facts
                items={[
                  [
                    t('perf.net'),
                    <A key="n" to={`testing/experiment/${h.experiment_id}`}>
                      <Money v={h.metrics.net} cur={h.currency} sign />
                    </A>,
                  ],
                  [t('perf.excess'), <Num key="e" v={h.metrics.excess_pct} suffix="%" sign />],
                  [t('perf.drawdown'), <Num key="d" v={h.metrics.max_drawdown_pct} suffix="%" />],
                  [t('perf.sample'), t('perf.trades', { n: h.metrics.trades })],
                  [t('perf.period'), <Period key="p" a={new Date(h.metrics.start * 1000).toISOString()} b={new Date(h.metrics.end * 1000).toISOString()} />],
                  [t('perf.measure'), t(`split.${h.split}`)],
                ]}
              />
              <p className="small muted">{reason(h.outcome_params.reason, h.outcome_params)}</p>
            </div>
          ))
        ) : (
          <Empty k="historical" />
        )}
      </div>
      <div className="stack">
        <h3>{t('perf.paper')}</h3>
        {d.paper.length ? (
          d.paper.map((p: Row) => (
            <div key={p.exchange_id + p.mode} className="stack">
              <div className="row">
                <b>{t(`market.${p.exchange_id}`)}</b>
                <span className="badge">{t(`mode.${p.mode}`)}</span>
              </div>
              <Facts
                items={[
                  [
                    t('perf.net'),
                    <A key="n" to={`portfolio?tab=positions&open=no&market=${p.exchange_id}`}>
                      <Money v={p.net} cur={p.currency} sign />
                    </A>,
                  ],
                  [
                    t('perf.excess'),
                    <span key="e" className="muted">
                      {t('perf.no_benchmark')}
                    </span>,
                  ],
                  [t('perf.drawdown'), <Num key="d" v={p.max_drawdown_pct} suffix="%" />],
                  [t('perf.sample'), t('perf.trades', { n: p.trades })],
                  [t('perf.period'), <Period key="p" a={String(p.first)} b={String(p.last)} />],
                  [t('col.fees'), <Money key="f" v={p.fees} cur={p.currency} />],
                ]}
              />
            </div>
          ))
        ) : (
          <Empty k="paper" />
        )}
      </div>
    </div>
  );
}

const STAGES = ['connect', 'understand', 'discover', 'verify', 'paper', 'execution'];
export function Gates({ gates }: { gates: Row[] }) {
  const { t } = useT();
  const met = gates.filter((g) => g.met).length;
  return (
    <div className="stack">
      <div className="head">
        <h3>{t('gates.title')}</h3>
        <span>
          <bdi className="num">
            {met} / {gates.length}
          </bdi>
        </span>
      </div>
      <div className="bar" role="progressbar" aria-valuenow={met} aria-valuemin={0} aria-valuemax={gates.length} aria-label={t('gates.title')}>
        <i style={{ width: `${(met / gates.length) * 100}%` }} />
      </div>
      <p className="small muted">{t('gates.note')}</p>
    </div>
  );
}
function StageList({ gates }: { gates: Row[] }) {
  const { t } = useT();
  return (
    <ol className="stages">
      {STAGES.map((s) => {
        const g = gates.filter((x) => x.stage === s);
        return (
          <li key={s} className={g.every((x) => x.met) ? 'done' : ''}>
            <h3>{t(`stage_name.${s}`)}</h3>
            <ul className="stack">
              {g.map((x) => (
                <li key={x.key} className="small">
                  <A to={x.link}>{t(`gate.${x.key}`)}</A>
                  <div>
                    <Badge v={x.met ? 'met' : 'pending'} k="gate_state" />
                  </div>
                </li>
              ))}
            </ul>
          </li>
        );
      })}
    </ol>
  );
}

export function SandboxStart() {
  const { act, busy } = useAct();
  const { t } = useT();
  return (
    <button className="btn main" disabled={busy} onClick={() => act('sandbox.start', { requestId: rid() })}>
      {t('sandbox.start')}
    </button>
  );
}

export function Alerts({ rows }: { rows: Row[] }) {
  const { t, reason } = useT();
  const { act } = useAct();
  if (!rows.length) return <Empty k="alerts" />;
  return (
    <ul className="stack">
      {rows.map((a) => (
        <li key={a.id} className={`note ${a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : ''}`}>
          <div className="row small">
            <Badge v={a.severity} k="severity" />
            <span className="muted">{t(`mode.${a.mode}`)}</span>
            <Time v={a.created_at} />
          </div>
          <p>
            {a.link ? (
              <A to={a.link} onClick={() => act('alert.read', { id: a.id }, 'ui.marked')}>
                {reason(a.code, a.params, 'alert')}
              </A>
            ) : (
              reason(a.code, a.params, 'alert')
            )}
          </p>
          {!a.read_at && (
            <button className="btn" onClick={() => act('alert.read', { id: a.id }, 'ui.marked')}>
              {t('ui.mark_read')}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

export function OverviewPage() {
  const todayCols = useTodayCols();
  const { t } = useT();
  const { space } = useApp();
  const sp = useSearchParams();
  const q = new URLSearchParams();
  for (const k of ['market', 'platform']) if (sp.get(k)) q.set(k, sp.get(k)!);
  const r = useApi(`overview?${q}`, 4000);
  const [tab, setTab] = useState('today');
  const d = r.data;
  return (
    <>
      <PageHead
        title={t('nav.overview')}
        sub={
          <>
            {t('mission.summary')} <A to="measure">{t('mission.how')}</A>
          </>
        }
      />
      <AgentStatus />
      <State of={r}>
        {d && (
          <>
            {d.empty && (
              <Card title={t(space === 'sandbox' ? 'start.sandbox_title' : 'start.title')}>
                <p>{t(space === 'sandbox' ? 'start.sandbox_text' : 'start.text')}</p>
                <div className="row">
                  {space === 'sandbox' ? (
                    <SandboxStart />
                  ) : (
                    <>
                      <A className="btn main" to="library?tab=sources&add=1">
                        {t('start.source')}
                      </A>
                      <A className="btn" to="settings/connections?add=1">
                        {t('start.connect')}
                      </A>
                      <Link className="btn" href="/sandbox/overview">
                        {t('start.sandbox')}
                      </Link>
                    </>
                  )}
                </div>
              </Card>
            )}
            <Card title={t('perf.title')} extra={space === 'sandbox' ? <span className="badge warn">{t('space.synthetic')}</span> : null}>
              <Performance d={d.performance} />
              <Gates gates={d.gates} />
            </Card>
            <section className="four" aria-label={t('cards.daily')}>
              {d.daily.map((c: Row) => (
                <A key={c.key} to={c.link} className="stat" data-card={c.key}>
                  <b>{c.value}</b>
                  <span>{t(`card.${c.key}`)}</span>
                </A>
              ))}
            </section>
            <div className="wide">
              <Card title={t('today.title')}>
                <div className="tabs" role="tablist">
                  {['today', 'next', 'past', 'mission'].map((x) => (
                    <button key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}>
                      {t(`today.${x}`)}
                    </button>
                  ))}
                </div>
                {tab === 'today' && (
                  <>
                    <Plain rows={d.today.rows} cols={todayCols} link={(x) => `opportunities/${x.id}`} empty="today" />
                    {d.today.total > d.today.rows.length && (
                      <p>
                        <A to="opportunities?latest=yes">{t('today.all', { n: d.today.total })}</A>
                      </p>
                    )}
                  </>
                )}
                {tab === 'next' &&
                  (d.next.length ? (
                    <div className="stack lg">
                      {d.next.map((n: Row) => (
                        <NextSession key={n.id} n={n} />
                      ))}
                    </div>
                  ) : (
                    <Empty k="next" />
                  ))}
                {tab === 'past' && <Plain rows={d.sessions.rows} cols={SESSION_COLS} link={(x) => `sessions/${x.id}`} empty="sessions" />}
                {tab === 'mission' && (
                  <div className="four">
                    {d.mission.map((c: Row) => (
                      <A key={c.key} to={c.link} className="stat" data-card={c.key}>
                        <b>{c.value}</b>
                        <span>{t(`card.${c.key}`)}</span>
                      </A>
                    ))}
                  </div>
                )}
              </Card>
              <Card title={t('today.alerts')} extra={<A to="agent?tab=alerts">{t('ui.all')}</A>}>
                <Alerts rows={d.alerts.rows} />
              </Card>
            </div>
            <Card title={t('stages.title')}>
              <StageList gates={d.gates} />
            </Card>
          </>
        )}
      </State>
    </>
  );
}

export const SESSION_COLS: Col[] = [
  { k: 'session_date', as: 'day', sort: true },
  { k: 'exchange_id', as: 'market', label: 'col.market' },
  { k: 'mode', as: 'code:mode' },
  { k: 'status', as: 'badge:status' },
  { k: 'phase', as: 'code:phase' },
  { k: 'clock', as: 'time' },
  { k: 'net', as: 'money:sign' },
];

export function NextSession({ n }: { n: Row }) {
  const { t } = useT();
  return (
    <div className="stack">
      <div className="row">
        <b>{t(`market.${n.exchange_id}`)}</b>
        <Day v={n.next.date} />
      </div>
      <Plain
        rows={n.next.items.map((x: Row) => ({ ...x, id: x.instrument_id }))}
        cols={[{ k: 'priority', as: 'num:0' }, { k: 'symbol' }, { k: 'state', as: 'badge:watch' }, { k: 'reason', as: 'reason' }]}
        empty="watch"
      />
    </div>
  );
}

export function MeasurePage() {
  const { t } = useT();
  const r = useApi('overview');
  const cov = useApi('coverage');
  const info = useApi('measures').data;
  const d = r.data;
  const rows: [string, string, string][] = [
    ['perf', 'testing?tab=experiments', 'testing'],
    ['learning', 'strategies', 'strategies'],
    ['access', 'library?tab=coverage', 'library'],
    ['mastery', 'testing?tab=cases', 'testing'],
    ['daily', 'opportunities?tab=sessions', 'opportunities'],
    ['execution', 'portfolio?tab=risk', 'portfolio'],
  ];
  const state = (k: string): [string, string] => {
    if (!d || !cov.data) return ['not_evaluated', '—'];
    const g = (x: string) => d.gates.find((y: Row) => y.key === x)?.met;
    if (k === 'perf')
      return d.performance.historical.length
        ? [
            g('criteria_approved') ? 'measured' : 'criteria_pending',
            t('measure.r_perf', { n: d.performance.historical.reduce((a: number, h: Row) => a + h.metrics.trades, 0) }),
          ]
        : ['not_evaluated', '—'];
    if (k === 'learning') return g('candidate_exists') ? ['measured', t('measure.r_learning')] : ['not_evaluated', '—'];
    if (k === 'access')
      return [
        cov.data.original ? 'measured' : 'not_evaluated',
        cov.data.original ? t('measure.r_access', { a: cov.data.passages_sent, b: cov.data.passages }) : '—',
      ];
    if (k === 'mastery')
      return [d.mission[3].value ? 'measured' : 'not_evaluated', d.mission[3].value ? t('measure.r_mastery', { n: d.mission[3].value }) : '—'];
    if (k === 'daily') return [d.sessions.total ? 'measured' : 'not_evaluated', d.sessions.total ? t('measure.r_daily', { n: d.sessions.total }) : '—'];
    return ['not_ready', t('measure.r_execution')];
  };
  return (
    <>
      <PageHead title={t('mission.how')} sub={t('measure.sub')} />
      <Card title={t('mission.title')}>
        <p className="pre">{t('mission.full')}</p>
      </Card>
      <State of={r}>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {['axis', 'evidence', 'status', 'result', 'target', 'checked', 'next'].map((h) => (
                  <th key={h}>{t(`measure.${h}`)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(([k, link]) => {
                const [s, v] = state(k);
                return (
                  <tr key={k}>
                    <td className="strong">
                      <A to={link}>{t(`measure.${k}`)}</A>
                    </td>
                    <td>{t(`measure.${k}_ev`)}</td>
                    <td>
                      <Badge v={s} k="measure_state" />
                    </td>
                    <td>{v}</td>
                    <td>
                      {k === 'perf' && info?.criteria.length
                        ? info.criteria.map((c: Row) => (
                            <div key={c.exchange_id}>
                              {t(`market.${c.exchange_id}`)}: {t('measure.t_perf', { n: c.spec.min_trades, dd: c.spec.max_drawdown_pct })}
                            </div>
                          ))
                        : t('measure.t_none')}
                    </td>
                    <td>
                      <Time v={info?.checked[k]} />
                    </td>
                    <td>{t(`measure.${k}_next`)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {d && (
          <Card title={t('perf.title')}>
            <Performance d={d.performance} />
          </Card>
        )}
        {d && (
          <Card title={t('stages.title')}>
            <Gates gates={d.gates} />
            <StageList gates={d.gates} />
          </Card>
        )}
      </State>
    </>
  );
}
