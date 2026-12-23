'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { A, Badge, Card, Empty, Facts, Form, Num, PageHead, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { List, Plain, Tabs } from '../table';
import { AgentStatus, Alerts } from './overview';

const FLOW: [string, string[], string][] = [
  ['sources', ['sandbox.seed', 'candles.import'], 'library'],
  ['library', ['rule.extract'], 'library?tab=rule'],
  ['market', ['connection.test', 'session.start'], 'markets'],
  ['strategies', ['strategy.discover'], 'strategies'],
  ['measure', ['experiment.run', 'snapshot.build'], 'testing?tab=experiments'],
  ['errors', ['case.decide', 'case.build'], 'testing?tab=findings'],
  ['improve', ['assignment'], 'strategies?tab=observations'],
  ['retest', ['case.retest'], 'testing?tab=findings'],
];
export const KINDS = FLOW.flatMap((f) => f[1]);

export function TaskButtons({ x }: { x: Row }) {
  const { act, busy } = useAct();
  const { t } = useT();
  const ops =
    { queued: ['pause', 'cancel'], running: ['pause', 'cancel'], paused: ['resume', 'cancel'], blocked: ['retry', 'cancel'], failed: ['retry'] }[
      x.status as string
    ] ?? [];
  return (
    <span className="row">
      {ops.map((op) => (
        <button key={op} className="btn" disabled={busy} onClick={() => act('task.control', { id: x.id, op })}>
          {t(`op.${op}`)}
        </button>
      ))}
      {!ops.length && <span className="muted">—</span>}
    </span>
  );
}

export function AgentPage() {
  const { t, pick } = useT();
  const { shell, space } = useApp();
  const { act, busy } = useAct();
  const tab = useSearchParams().get('tab') ?? 'work';
  const [stage, setStage] = useState<string | null>(null);
  const model = useApi('model').data;
  const alerts = useApi(tab === 'alerts' ? 'list/alerts?size=100' : null, 5000);
  const tasks = useApi(stage ? 'list/tasks?size=200' : null, 5000);
  const cur = FLOW.find((f) => f[0] === stage);
  return (
    <>
      <PageHead title={t('nav.agent')} sub={t('agent.sub')} />
      <Tabs tabs={['work', 'schedule', 'alerts']} dict="agent_tab" />
      {tab === 'work' && (
        <>
          <AgentStatus />
          <Card title={t('agent.assign')}>
            <Form
              fields={[{ k: 'text', type: 'area', label: 'agent.assign_text' }]}
              submit="agent.send"
              onSubmit={(v) => act('assignment.add', { ...v, requestId: rid() })}
            />
            <p className="small muted">{t('agent.assign_note')}</p>
            <Examples />
            {model && !model.provider && (
              <p className="small muted">
                {t('agent.no_model')} <A to="settings/connections">{t('nav.settings')}</A>
              </p>
            )}
          </Card>
          <Card title={t('agent.flow')}>
            <div className="flow">
              {FLOW.map(([k], i) => (
                <button key={k} aria-expanded={stage === k} onClick={() => setStage(stage === k ? null : k)}>
                  <span className="small muted">{i + 1}</span>
                  <b>{t(`flow.${k}`)}</b>
                </button>
              ))}
            </div>
            {cur && (
              <div className="stack">
                <Facts
                  items={[
                    [t('flow.in'), t(`flow.${cur[0]}_in`)],
                    [t('flow.out'), t(`flow.${cur[0]}_out`)],
                    [
                      t('flow.records'),
                      <A key="a" to={cur[2]}>
                        {t('ui.open')}
                      </A>,
                    ],
                  ]}
                />
                <State of={tasks}>
                  <Plain
                    rows={(tasks.data?.rows ?? []).filter((x: Row) => cur[1].includes(x.kind)).slice(0, 8)}
                    cols={[
                      { k: 'kind', as: 'code:kind' },
                      { k: 'status', as: 'badge:status' },
                      { k: 'updated_at', as: 'time' },
                    ]}
                    link={(x) => `agent/${x.id}`}
                    empty="tasks"
                  />
                </State>
              </div>
            )}
          </Card>
          <Card title={t('agent.tasks')}>
            <List
              name="tasks"
              search
              filters={[
                { k: 'status', opts: ['queued', 'running', 'paused', 'blocked', 'done', 'failed', 'cancelled'], dict: 'status' },
                { k: 'kind', opts: KINDS, dict: 'kind' },
              ]}
              link={(x) => `agent/${x.id}`}
              actions={(x) => <TaskButtons x={x} />}
              cols={[
                { k: 'kind', as: 'code:kind' },
                { k: 'title' },
                { k: 'status', as: 'badge:status' },
                { k: 'block_code', label: 'col.stuck', cell: (x) => <Stuck x={x} /> },
                { k: 'usd', label: 'col.cost', cell: (x) => (x.usd == null ? <span className="muted">—</span> : <Num v={x.usd} d={4} suffix=" USD" />) },
                { k: 'updated_at', as: 'time', sort: true },
              ]}
            />
          </Card>
        </>
      )}
      {tab === 'schedule' && (
        <Card title={t('agent_tab.schedule')}>
          <p className="muted">{t('schedule.note')}</p>
          <State of={{ loading: !shell, error: null, data: shell, reload: () => {} }}>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {['market', 'hours', 'next_run', 'status', 'actions'].map((k) => (
                      <th key={k}>{t(`col.${k}`)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shell?.exchanges.map((e: Row) => {
                    const on = e.schedule_id && !e.paused;
                    return (
                      <tr key={e.id}>
                        <td>
                          {pick(e, 'name')}
                          {e.calendar_status === 'needs_verification' && <div className="small muted">{t('schedule.calendar')}</div>}
                        </td>
                        <td>
                          {e.continuous ? (
                            t('schedule.continuous')
                          ) : (
                            <bdi className="num">
                              {e.open_time.slice(0, 5)}–{e.close_time.slice(0, 5)}
                            </bdi>
                          )}{' '}
                          <span className="muted small">
                            <bdi>{e.tz}</bdi>
                          </span>
                        </td>
                        <td>{on ? <Time v={e.next_run_at} tz={e.tz} zone /> : '—'}</td>
                        <td>
                          <Badge v={on ? 'active' : 'paused'} k="schedule_state" />
                        </td>
                        <td>
                          <button
                            className="btn"
                            disabled={busy || (!on && !e.primary_id)}
                            title={!on && !e.primary_id ? t('schedule.need_feed') : undefined}
                            onClick={() => act('schedule.set', { exchange_id: e.id, paused: !!on })}
                          >
                            {t(on ? 'op.pause' : 'op.resume')}
                          </button>
                          {!on && !e.primary_id && <div className="small muted">{t('schedule.need_feed')}</div>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </State>
          {space === 'work' && <p className="small muted">{t('schedule.work_note')}</p>}
        </Card>
      )}
      {tab === 'alerts' && (
        <Card
          title={t('op.alerts')}
          extra={
            <button className="btn" disabled={busy} onClick={() => act('alert.read', {}, 'ui.marked')}>
              {t('ui.mark_all')}
            </button>
          }
        >
          <State of={alerts}>
            <Alerts rows={(alerts.data?.rows as Row[]) ?? []} />
          </State>
        </Card>
      )}
    </>
  );
}
/** Wordings the agent reads without a language model. The browser tests send every one of them. */
const EXAMPLES = ['discover', 'replay', 'extract', 'connections', 'snapshot', 'compare'];
function Examples() {
  const { t } = useT();
  const { space } = useApp();
  const [a, b] = (space === 'sandbox' ? ['SYNR', 'SYNN'] : ['XSAU', 'XNYS']).map((m) => t(`market.${m}`));
  return (
    <details>
      <summary>{t('assignment.examples')}</summary>
      <ul>
        {EXAMPLES.map((k) => (
          <li key={k}>{t(`assignment_example.${k}`, { a, b })}</li>
        ))}
      </ul>
    </details>
  );
}

/** What the agent understood, what it is doing about it, and a way forward when it did not understand. */
function Assignment({ d }: { d: Row }) {
  const { t, reason } = useT();
  const { act } = useAct();
  const { task, steps } = d;
  const plan = (task.checkpoint.steps as Row[] | undefined) ?? [];
  const open = task.status === 'blocked' && !plan.length;
  return (
    <Card title={t('assignment.title')}>
      <p className="quote pre" dir="auto">
        {task.input.text}
      </p>
      {plan.length > 0 && (
        <>
          <h3>{t('assignment.understood')}</h3>
          <ol>
            {plan.map((p, i) => {
              const s = steps.find((x: Row) => x.id === p.task_id);
              return (
                <li key={i}>
                  {t(`kind.${p.kind}`)} <bdi className="muted">{p.about}</bdi>{' '}
                  {s ? (
                    <>
                      <Badge v={s.status} k="status" live={s.status === 'running'} /> <A to={`agent/${s.id}`}>{t('assignment.open_step')}</A>
                      {s.status === 'blocked' && <span className="small"> {reason(s.block_code, {}, 'block')}</span>}
                      {s.status === 'failed' && (
                        <span className="small">
                          {' '}
                          <Stuck x={s} />
                        </span>
                      )}
                      {s.output && <Output o={s.output} />}
                    </>
                  ) : (
                    <span className="small muted">{t('assignment.not_started')}</span>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
      {task.checkpoint.limits?.length > 0 && (
        <p className="small muted">
          {t('assignment.limits')} <bdi>{task.checkpoint.limits.join(' · ')}</bdi>
        </p>
      )}
      {task.checkpoint.part && (
        <p>
          {t('assignment.part')} <bdi>«{task.checkpoint.part}»</bdi>
        </p>
      )}
      {(open || (task.status === 'failed' && !plan.length)) && (
        <>
          <Examples />
          <Form
            fields={[{ k: 'text', type: 'area', label: 'assignment.reword', def: task.input.text ?? '' }]}
            submit="agent.send"
            onSubmit={(v) => act('assignment.add', { ...v, replaces: task.id, requestId: rid() })}
          />
        </>
      )}
    </Card>
  );
}
function Stuck({ x }: { x: Row }) {
  const { reason, t } = useT();
  if (x.status === 'blocked') return <>{reason(x.block_code, {}, 'block')}</>;
  if (x.status === 'failed') return <>{x.error_code?.startsWith('internal') ? t('error.internal') : reason(x.error_code, {}, 'error')}</>;
  return <span className="muted">—</span>;
}

const outLink = (o: Row): [string, string][] =>
  (Object.entries({ decision_id: '', session_id: 'sessions/', experiment_id: 'testing/experiment/', case_id: 'testing/case/' }) as [string, string][])
    .filter(([k, p]) => o?.[k] && p)
    .map(([k, p]) => [k, p + o[k]]);

export function TaskPage({ id }: { id: string }) {
  const { t, reason } = useT();
  const r = useApi(`item/task/${id}`, 2500);
  const d = r.data;
  return (
    <State of={r}>
      {d && (
        <>
          <PageHead title={d.task.title || t(`kind.${d.task.kind}`)} sub={<bdi className="small">{d.task.id}</bdi>}>
            <Badge v={d.task.status} k="status" live={d.task.status === 'running'} />
            <TaskButtons x={d.task} />
          </PageHead>
          {d.task.status === 'blocked' && <p className="note warn">{reason(d.task.block_code, {}, 'block')}</p>}
          {d.task.status === 'failed' && (
            <p className="note bad">
              <Stuck x={d.task} />
            </p>
          )}
          <Card title={t('task.summary')}>
            <Facts
              items={[
                [t('col.kind'), t(`kind.${d.task.kind}`)],
                [t('col.created_at'), <Time key="c" v={d.task.created_at} />],
                [t('col.finished_at'), <Time key="f" v={d.task.finished_at} />],
                [t('col.attempts'), `${d.task.attempts} / ${d.task.max_attempts}`],
                [
                  t('col.cost'),
                  d.costs.some((c: Row) => c.kind === 'actual') ? (
                    <Num key="u" v={d.costs.filter((c: Row) => c.kind === 'actual').reduce((a: number, c: Row) => a + c.usd, 0)} d={4} suffix=" USD" />
                  ) : (
                    t('task.no_cost')
                  ),
                ],
              ]}
            />
            {d.task.output && <Output o={d.task.output} />}
          </Card>
          {d.task.kind === 'assignment' && <Assignment d={d} />}
          <Card title={t('task.log')}>
            {d.events.length ? (
              <ol className="time">
                {d.events.map((e: Row, i: number) => (
                  <li key={i}>
                    {t(`event.${e.code}`, {
                      ...e.params,
                      step: e.params.step && t(`step.${e.params.step}`),
                      kind: e.params.kind && t(`kind.${e.params.kind}`),
                      why: e.params.why && reason(e.params.why, {}, 'block'),
                      i: (e.params.i ?? 0) + 1,
                    })}{' '}
                    <span className="muted small">
                      <Time v={e.created_at} />
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <Empty k="log" />
            )}
          </Card>
          {d.calls.map((c: Row) => (
            <Card
              key={c.id}
              title={t('task.model_call')}
              extra={<span className={`badge ${c.simulated ? 'warn' : ''}`}>{t(c.simulated ? 'task.simulated' : 'task.real')}</span>}
            >
              <Facts
                items={[
                  [
                    t('task.model'),
                    <bdi key="m">
                      {c.provider}/{c.model}
                    </bdi>,
                  ],
                  [t('col.status'), <bdi key="s">{c.status}</bdi>],
                  [t('task.sent'), c.passages.filter((p: Row) => p.included).length],
                  [t('task.left_out'), c.passages.filter((p: Row) => !p.included).length],
                ]}
              />
              <Plain
                rows={c.passages}
                cols={[
                  { k: 'ordinal', as: 'num:0' },
                  {
                    k: 'title',
                    cell: (p) => (
                      <bdi>
                        {p.title} · v{p.version}
                      </bdi>
                    ),
                  },
                  { k: 'id', label: 'col.passage_id', cell: (p) => <bdi className="small">{p.id}</bdi> },
                  { k: 'reason', cell: (p) => t(`passage.${p.reason}`) },
                ]}
              />
            </Card>
          ))}
        </>
      )}
    </State>
  );
}
function Output({ o }: { o: Row }) {
  const { t } = useT();
  const simple = Object.entries(o).filter(([k, v]) => ['number', 'boolean'].includes(typeof v) || ['verdict', 'status'].includes(k));
  return (
    <div className="stack">
      <h3>{t('task.output')}</h3>
      {simple.length > 0 && (
        <Facts
          items={simple.map(([k, v]) => [
            t(`out.${k}`),
            typeof v === 'boolean' ? (
              t(v ? 'ui.yes' : 'ui.no')
            ) : k === 'verdict' ? (
              <Badge key={k} v={v} k="verdict" />
            ) : k === 'status' ? (
              <bdi key={k}>{t(`conn.${v}`)}</bdi>
            ) : (
              String(v)
            ),
          ])}
        />
      )}
      <div className="row">
        {outLink(o).map(([k, to]) => (
          <A key={k} className="btn" to={to}>
            {t(`out.${k}`)}
          </A>
        ))}
        {(o.items as string[] | undefined)?.map((x, i) => (
          <A key={x} className="btn" to={`library/${x}`}>
            {t('out.item', { n: i + 1 })}
          </A>
        ))}
        {(o.versions as string[] | undefined)?.map((x, i) => (
          <A key={x} className="btn" to={`strategies/${x}`}>
            {t('out.version', { n: i + 1 })}
          </A>
        ))}
      </div>
    </div>
  );
}
