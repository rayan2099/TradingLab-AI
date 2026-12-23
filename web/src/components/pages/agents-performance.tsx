'use client';
import { useEffect, useRef, useState } from 'react';
import { mountReport } from '../../../agent-report/report.js';
import { AgentLessons } from './agent-lessons';
import { A, Badge, Card, Empty, Facts, Fold, Form, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';

const SYNTHETIC = ['atlas', 'cedar'];

export function AgentsPerformancePage() {
  const { t } = useT();
  const access = useApi('agents-performance/access', 5000);
  const d = access.data;
  return (
    <>
      <Report />
      <State of={access}>
        {d && (
          <>
            <Access checks={d.checks} />
            <Test models={d.models} />
            <AgentLessons />
            <Use checks={d.checks} schedules={d.schedules} />
            {d.tasks.length > 0 && <Recent tasks={d.tasks} />}
            <Fold k="agents.log" lazy>
              <Log />
            </Fold>
          </>
        )}
      </State>
      <p className="small muted">{t('agents.access_note')}</p>
    </>
  );
}

/** The supplied report, fed by the server: totals for the chosen scope, and details one page at a time. */
function Report() {
  const { lang, space } = useApp();
  const { t, reason } = useT();
  const host = useRef<HTMLDivElement>(null);
  const report = useRef<{ refresh: () => void; stop: () => void } | null>(null);
  const label = useRef(reason);
  useEffect(() => {
    label.current = reason;
  }, [reason]);
  useEffect(() => {
    if (!host.current) return;
    const load = async (path: string, params: Row) => {
      const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v) as [string, string][]);
      const r = await fetch(`/api/v1/${space}/agents-performance${path}?${q}`, { cache: 'no-store' }).catch(() => null);
      if (!r) throw new Error('network');
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      return j;
    };
    const r = mountReport(
      host.current,
      {
        report: (f: Row) => load('', f),
        history: (f: Row) => load('/history', f),
        label: (kind: string, code: string, params?: Row) => label.current(code, params, kind),
      },
      lang,
    );
    report.current = r;
    return () => r.stop();
  }, [lang, space]);
  return (
    <>
      <div className="row">
        <button className="btn" onClick={() => report.current?.refresh()}>
          {t('agents.refresh')}
        </button>
      </div>
      <div ref={host} data-testid="agent-report" />
    </>
  );
}

const status = (c: Row) => (c.eligible ? (c.approved ? 'active' : 'pending') : c.passed.length < 5 ? 'failed' : 'expired');
const usable = (c: Row) => status(c) === 'active';

function Access({ checks }: { checks: Row[] }) {
  const { t } = useT();
  const { act, busy } = useAct();
  return (
    <Card title={t('agents.access')} id="agent-access">
      {!checks.length && <Empty k="agents" />}
      {checks.map((c) => (
        <article key={c.id} className="stack" data-agent={c.agent_key}>
          <div className="row">
            <h3>
              <bdi>{c.display_name}</bdi>
            </h3>
            <Badge v={status(c)} k="agent_status" />
          </div>
          <Facts
            items={[
              [t('col.market'), t(`market.${c.exchange_id}`)],
              [t('agents.version'), <bdi key="v">{c.version_key}</bdi>],
              [t('agents.tested'), <Time key="t" v={c.created_at} />],
              [t('agents.expires'), <Time key="e" v={c.expires_at} />],
            ]}
          />
          <ul className="small">
            {((c.results ?? []) as Row[]).map((r) => (
              <li key={r.capability}>
                <Badge v={r.passed ? 'passed' : 'failed'} k="cap_result" /> {t(`capability.${r.capability}`)}
                {r.failures.length > 0 && <span className="muted"> · {(r.failures as string[]).map((f) => t(`cap_fail.${f}`)).join(' · ')}</span>}
              </li>
            ))}
          </ul>
          <div className="row">
            <button
              className={`btn ${c.approved ? 'stop' : 'main'}`}
              disabled={busy || (!c.approved && !c.eligible)}
              onClick={() => void act('agent.permission', { id: c.id, active: !c.approved, previous: c.permission_id })}
            >
              {t(c.approved ? 'agents.revoke' : 'agents.grant')}
            </button>
            <button
              className="btn"
              disabled={busy}
              title={c.approved ? t('agents.again_note') : undefined}
              onClick={() =>
                void act('agent.assess', {
                  exchange_id: c.exchange_id,
                  runtime: c.runtime,
                  ...(c.connection_id ? { connection_id: c.connection_id } : {}),
                  requestId: rid(),
                })
              }
            >
              {t('agents.again')}
            </button>
            {c.approved && <span className="small muted">{t('agents.again_note')}</span>}
          </div>
        </article>
      ))}
    </Card>
  );
}

function Test({ models }: { models: Row[] }) {
  const { t, pick } = useT();
  const { space, shell } = useApp();
  const { act } = useAct();
  const markets = ((shell?.exchanges ?? []) as Row[]).map((e) => [e.id, pick(e, 'name')] as [string, string]);
  const agents: [string, string][] =
    space === 'sandbox'
      ? SYNTHETIC.map((s) => [`synthetic.${s}`, t(`synthetic.${s}`)])
      : models.filter((m) => m.priced).map((m) => [m.id, `${m.name} · ${m.model}`]);
  return (
    <Fold k="agents.test">
      <p className="muted">{t('agents.test_note')}</p>
      {agents.length ? (
        <Form
          key={markets.length + agents.join()}
          submit="agents.test"
          fields={[
            { k: 'exchange_id', type: 'select', label: 'col.market', options: markets },
            { k: 'agent', type: 'select', options: agents },
          ]}
          onSubmit={(v) =>
            act('agent.assess', {
              exchange_id: v.exchange_id,
              ...(space === 'sandbox' ? { runtime: v.agent } : { runtime: 'model', connection_id: v.agent }),
              requestId: rid(),
            })
          }
        />
      ) : (
        <p className="note warn">
          <A to="settings/connections">{t('agents.no_model')}</A>
        </p>
      )}
    </Fold>
  );
}

function Use({ checks, schedules }: { checks: Row[]; schedules: Row[] }) {
  const { t, pick } = useT();
  const { shell } = useApp();
  const { act } = useAct();
  const ready = checks.filter(usable);
  const [market, setMarket] = useState('');
  const [off, setOff] = useState<string[]>([]);
  const exchanges = ((shell?.exchanges ?? []) as Row[]).filter((e) => ready.some((c) => c.exchange_id === e.id));
  const ex = exchanges.find((e) => e.id === market) ?? exchanges[0];
  if (!ex)
    return (
      <Card title={t('agents.compare')}>
        <p className="muted">{t('agents.need_grant')}</p>
      </Card>
    );
  const here = ready.filter((c) => c.exchange_id === ex.id);
  const name = (c: Row) => `${c.display_name} · ${c.version_key.slice(0, 8)}`;
  const members = here.filter((c) => !off.includes(c.permission_id));
  const rules = !off.includes('rules');
  const toggle = (k: string) => setOff((o) => (o.includes(k) ? o.filter((x) => x !== k) : [...o, k]));
  const chosen = schedules.find((s) => s.exchange_id === ex.id)?.grant_ref ?? '';
  return (
    <>
      <label className="row">
        {t('col.market')}
        <select value={ex.id} onChange={(e) => setMarket(e.target.value)} data-testid="agent-market">
          {exchanges.map((e) => (
            <option key={e.id} value={e.id}>
              {pick(e, 'name')}
            </option>
          ))}
        </select>
      </label>
      <Card title={t('agents.compare')} id="agent-compare">
        <p className="muted">{t('agents.compare_note')}</p>
        <Form
          key={ex.id}
          submit="agents.compare_go"
          disabled={members.length + Number(rules) < 2}
          why="agents.pick_two"
          fields={[
            { k: 'from', type: 'date' },
            { k: 'to', type: 'date' },
            { k: 'capital', type: 'number', def: 100000 },
          ]}
          onSubmit={(v) =>
            act('agent.compare', {
              exchange_id: ex.id,
              dates: tradingDays(v.from, v.to, ex.weekdays),
              capital: v.capital,
              permission_ids: members.map((c) => c.permission_id),
              include_rules: rules,
              requestId: rid(),
            })
          }
        >
          <fieldset className="checks full">
            <legend>{t('agents.who')}</legend>
            <label>
              <input type="checkbox" checked={rules} onChange={() => toggle('rules')} /> {t('agents.rules')}
            </label>
            {here.map((c) => (
              <label key={c.permission_id}>
                <input type="checkbox" checked={members.includes(c)} onChange={() => toggle(c.permission_id)} /> <bdi>{name(c)}</bdi>
              </label>
            ))}
          </fieldset>
        </Form>
      </Card>
      <Fold k="agents.run" lazy>
        <Form
          key={here.map((c) => c.permission_id).join()}
          submit="agents.run_go"
          fields={[
            { k: 'agent', type: 'select', options: here.map((c) => [c.permission_id, name(c)]) },
            { k: 'date', type: 'date' },
          ]}
          onSubmit={(v) => act('agent.session', { permission_id: v.agent, exchange_id: ex.id, date: v.date, speed: 1800, requestId: rid() })}
        />
      </Fold>
      <Card title={t('agents.runner')}>
        <p className="muted">{t('agents.runner_note')}</p>
        <label className="row">
          {pick(ex, 'name')}
          <select
            data-testid="agent-runner"
            value={here.some((c) => c.permission_id === chosen) ? chosen : ''}
            onChange={(e) => void act('agent.schedule', { exchange_id: ex.id, permission_id: e.target.value || null })}
          >
            <option value="">{t('agents.rules')}</option>
            {here.map((c) => (
              <option key={c.permission_id} value={c.permission_id}>
                {name(c)}
              </option>
            ))}
          </select>
        </label>
      </Card>
    </>
  );
}

/** Weekdays of the market between two dates, one more than the limit at most, so that the server can refuse a longer range. */
function tradingDays(from: string, to: string, weekdays: number[]) {
  const out: string[] = [];
  for (let d = new Date(`${from}T00:00:00Z`); d <= new Date(`${to}T00:00:00Z`) && out.length < 21; d = new Date(+d + 864e5))
    if (weekdays.includes(d.getUTCDay() || 7)) out.push(d.toISOString().slice(0, 10));
  return out;
}

function Recent({ tasks }: { tasks: Row[] }) {
  const { t, reason } = useT();
  return (
    <Card title={t('agents.recent')}>
      <ul className="small">
        {tasks.map((x) => (
          <li key={x.id}>
            <A to={`agent/${x.id}`}>{t(`kind.${x.kind}`)}</A> <Badge v={x.status} k="status" live={x.status === 'running'} /> <Time v={x.created_at} />
            {(x.error_code || x.block_code) && <span className="muted"> · {reason(x.error_code || x.block_code, {}, 'error')}</span>}
            {((x.output?.skipped ?? []) as Row[]).map((s, i) => (
              <div key={i} className="muted">
                {t('agents.skipped', { agent: s.agent, date: s.date, reason: reason(s.why) })}
              </div>
            ))}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Log() {
  const { t } = useT();
  const { space } = useApp();
  const first = useApi('agents-performance/log', 10000);
  const [older, setOlder] = useState<Row[]>([]);
  const [end, setEnd] = useState(false);
  const rows = [...((first.data?.rows ?? []) as Row[]), ...older].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
  return (
    <State of={first}>
      {!rows.length && <Empty k="agents" />}
      <ul className="small">
        {rows.map((r) => (
          <li key={r.id}>
            <Time v={r.at} /> · {t(`agent_log.${r.what}`)} · <bdi>{r.display_name}</bdi> · <bdi>{r.version_key.slice(0, 8)}</bdi> ·{' '}
            {t(`market.${r.exchange_id}`)}
            {r.what === 'tested' && ` · ${r.passed.length}/5`}
          </li>
        ))}
      </ul>
      {rows.length >= 50 && !end && (
        <button
          className="btn"
          onClick={async () => {
            const r = await fetch(`/api/v1/${space}/agents-performance/log?before=${encodeURIComponent(rows.at(-1)!.at)}`, { cache: 'no-store' });
            const more = r.ok ? ((await r.json()).rows as Row[]) : [];
            setOlder((o) => [...o, ...more]);
            setEnd(r.ok && more.length < 50);
          }}
        >
          {t('agents.more')}
        </button>
      )}
    </State>
  );
}
