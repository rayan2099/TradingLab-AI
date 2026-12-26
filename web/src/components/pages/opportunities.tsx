'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { Candles } from '../chart';
import { A, Author, Badge, Card, Day, Empty, Facts, Fold, Form, Money, Num, PageHead, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { ReviewCard } from '../day';
import { List, Plain, Tabs } from '../table';
import { NextSession, OPP_COLS, SESSION_COLS } from './overview';
import { QuotePilot } from './quote-pilot';

const STATES = ['investigating', 'qualified', 'in_position', 'closed', 'rejected', 'abstained', 'expired'];

export function OpportunitiesPage() {
  const { t } = useT();
  const sp = useSearchParams();
  const { space } = useApp();
  const tab = sp.get('tab') ?? 'opportunities';
  return (
    <>
      <PageHead title={t('nav.opportunities')} sub={t('opp.sub')} />
      <Tabs
        tabs={space === 'work' ? ['opportunities', 'watch', 'sessions', 'decisions', 'quotes'] : ['opportunities', 'watch', 'sessions', 'decisions']}
        dict="opp_tab"
      />
      {tab === 'quotes' && space === 'work' && <QuotePilot />}
      {tab === 'opportunities' && (
        <List
          name="opportunities"
          search
          accept={['latest', 'run']}
          filters={[{ k: 'state', opts: STATES, dict: 'state' }]}
          link={(x) => `opportunities/${x.id}`}
          cols={[...OPP_COLS, { k: 'mode', as: 'code:mode' }]}
          every={3000}
        />
      )}
      {tab === 'watch' && (
        <List
          name="watch"
          search
          accept={['latest', 'run']}
          filters={[{ k: 'state', opts: ['ready', 'pending', 'excluded'], dict: 'watch' }]}
          cols={[
            { k: 'symbol', sort: true },
            { k: 'exchange_id', as: 'market', label: 'col.market' },
            { k: 'priority', as: 'num:0', sort: true },
            { k: 'state', as: 'badge:watch' },
            { k: 'reason', as: 'reason' },
            { k: 'session_date', as: 'day' },
            { k: 'updated_at', as: 'time' },
          ]}
        />
      )}
      {tab === 'sessions' && (
        <>
          <StartSession />
          <List
            name="sessions"
            filters={[
              { k: 'status', opts: ['running', 'paused', 'done', 'cancelled', 'failed'], dict: 'status' },
              { k: 'mode', opts: ['replay', 'monitor'], dict: 'mode' },
            ]}
            link={(x) => `sessions/${x.id}`}
            cols={SESSION_COLS}
            every={3000}
          />
        </>
      )}
      {tab === 'decisions' && (
        <List
          name="decisions"
          accept={['run']}
          filters={[
            { k: 'verdict', opts: ['qualified', 'reject', 'abstain', 'wait'], dict: 'verdict' },
            { k: 'track', opts: ['active', 'shadow', 'case', 'retest'], dict: 'track' },
          ]}
          link={(x) => (x.opportunity_id ? `opportunities/${x.opportunity_id}` : x.case_id ? `testing/case/${x.case_id}` : null)}
          cols={[
            { k: 'symbol' },
            { k: 'verdict', as: 'badge:verdict' },
            { k: 'reason', as: 'reason' },
            { k: 'track', as: 'code:track' },
            { k: 'strategy', as: 'strategy' },
            { k: 'cutoff', as: 'time', sort: true },
          ]}
        />
      )}
    </>
  );
}

function StartSession() {
  const { t, pick } = useT();
  const { act, busy } = useAct();
  const { shell, space } = useApp();
  const ex = ((shell?.exchanges ?? []) as Row[]).filter((e) => e.primary_id);
  const day = '2026-11-17';
  const speeds: [string, string][] = [
    ['60', '×60'],
    ['300', '×300'],
    ['1800', '×1800'],
    ['20000', '×20000'],
  ];
  const both = async () => {
    for (const e of ex) await act('session.start', { exchange_id: e.id, date: day, speed: 1800, requestId: rid() });
  };
  return (
    <Card title={t('session.start')}>
      <p className="muted">{t('session.start_note')}</p>
      {!ex.length ? (
        <p className="note warn">
          {t('session.need_feed')} <A to="markets">{t('nav.markets')}</A>
        </p>
      ) : (
        <>
          {space === 'sandbox' && ex.length > 1 && (
            <div>
              <button className="btn main" disabled={busy} onClick={both}>
                {t('session.start_both')}
              </button>
            </div>
          )}
          <Form
            key={ex.map((e) => e.id).join()}
            fields={[
              { k: 'exchange_id', type: 'select', label: 'col.market', options: ex.map((e) => [e.id, pick(e, 'name')]) },
              { k: 'date', type: 'date', def: day },
              { k: 'speed', type: 'select', options: speeds, def: '300' },
            ]}
            submit="session.go"
            onSubmit={(v) => act('session.start', { ...v, speed: Number(v.speed), requestId: rid() })}
          />
        </>
      )}
    </Card>
  );
}

export function SessionPage({ id }: { id: string }) {
  const { t, pick, reason } = useT();
  const { act, busy } = useAct();
  const r = useApi(`item/session/${id}`, 2000);
  const d = r.data;
  const s = d?.session;
  const rep = s?.report;
  const pct = s ? Math.max(0, Math.min(100, ((+new Date(s.clock) - +new Date(s.opens_at)) / (+new Date(s.closes_at) - +new Date(s.opens_at))) * 100)) : 0;
  return (
    <State of={r}>
      {d && s && (
        <>
          <PageHead
            title={t('session.title', { market: pick(s, 'name') })}
            sub={
              <>
                <Day v={s.session_date} /> · {t(`mode.${s.mode}`)}
                {s.runner && (
                  <>
                    {' '}
                    · <bdi>{s.runner}</bdi>
                  </>
                )}
              </>
            }
          >
            <Badge v={s.status} k="status" live={s.status === 'running'} />
            {!s.account_id && (
              <A to={`desk?run=${id}&market=${s.exchange_id}`} className="btn">
                {t('desk.open_here')}
              </A>
            )}
            {s.status === 'running' && (
              <button className="btn" disabled={busy} onClick={() => act('session.control', { id, op: 'pause' })}>
                {t('op.pause')}
              </button>
            )}
            {s.status === 'paused' && (
              <button className="btn main" disabled={busy} onClick={() => act('session.control', { id, op: 'resume' })}>
                {t('op.resume')}
              </button>
            )}
            {['running', 'paused'].includes(s.status) && (
              <button className="btn stop" disabled={busy} onClick={() => act('session.control', { id, op: 'cancel' })}>
                {t('op.cancel')}
              </button>
            )}
          </PageHead>
          <Card
            title={t('session.now')}
            extra={
              s.mode === 'replay' && ['running', 'paused'].includes(s.status) ? (
                <label className="row small">
                  {t('field.speed')}
                  <select value={String(s.speed)} onChange={(e) => act('session.control', { id, op: 'speed', speed: Number(e.target.value) })}>
                    {[...new Set([60, 300, 1800, 20000, s.speed])].map((x) => (
                      <option key={x} value={x}>
                        ×{x}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null
            }
          >
            <Facts
              items={[
                [t('col.phase'), t(`phase.${s.phase}`)],
                [t('session.clock'), <Time key="c" v={s.clock} tz={s.tz} zone />],
                [t('session.open'), <Time key="o" v={s.opens_at} tz={s.tz} date={false} />],
                [t('session.close'), <Time key="e" v={s.closes_at} tz={s.tz} date={false} />],
              ]}
            />
            <div className="bar" role="progressbar" aria-label={t('session.progress')} aria-valuenow={Math.round(pct)}>
              <i style={{ width: `${pct}%` }} />
            </div>
            {s.calendar_status === 'needs_verification' && <p className="note warn">{t('schedule.calendar')}</p>}
          </Card>
          {s.status === 'done' && !s.account_id && <ReviewCard key={d.review?.created_at ?? 'new'} d={d} />}
          {rep && (
            <Card title={t('report.title')}>
              <Facts
                items={[
                  [t('perf.net'), <Money key="n" v={rep.net} cur={rep.currency} sign />],
                  [t('col.fees'), <Money key="f" v={rep.fees} cur={rep.currency} />],
                  [t('report.closed'), rep.closed],
                  [t('report.watched'), rep.watched],
                  [t('report.incidents'), rep.incidents],
                  [t('report.missed_steps'), rep.missed_steps],
                ]}
              />
              <h3>{t('report.not_taken')}</h3>
              <p className="small muted">{t('report.hindsight')}</p>
              <Plain
                rows={rep.not_taken.map((x: Row) => ({ ...x, id: x.opportunity_id }))}
                link={(x) => `opportunities/${x.id}`}
                cols={[
                  { k: 'symbol' },
                  { k: 'state', as: 'badge:state' },
                  { k: 'condition', cell: (x) => (x.condition ? t(`cond.${x.condition}`) : '—') },
                  { k: 'r', as: 'num' },
                ]}
                empty="not_taken"
              />
              <h3>{t('today.next')}</h3>
              <NextSession n={{ exchange_id: s.exchange_id, next: rep.next_session }} />
            </Card>
          )}
          <Card title={t('opp_tab.opportunities')}>
            <Plain rows={d.opportunities} cols={OPP_COLS} link={(x) => `opportunities/${x.id}`} empty="today" />
          </Card>
          <Card title={t('opp_tab.watch')}>
            <Plain
              rows={d.watch}
              cols={[
                { k: 'priority', as: 'num:0' },
                { k: 'symbol' },
                { k: 'name', as: 'pick:name' },
                { k: 'state', as: 'badge:watch' },
                { k: 'reason', as: 'reason' },
              ]}
              empty="watch"
            />
          </Card>
          <Card title={t('markets_tab.incidents')}>
            <Plain
              rows={d.incidents}
              cols={[
                { k: 'kind', as: 'code:incident' },
                { k: 'symbol' },
                { k: 'connection' },
                { k: 'opened_at', as: 'time' },
                { k: 'resolved_at', as: 'time' },
              ]}
              empty="incidents"
            />
          </Card>
          {d.shadow.length > 0 && (
            <Card title={t('session.shadow')}>
              <p className="small muted">{t('session.shadow_note')}</p>
              <Plain
                rows={d.shadow.map((x: Row) => ({ ...x, tz: s.tz }))}
                cols={[
                  { k: 'symbol' },
                  { k: 'strategy', as: 'strategy' },
                  { k: 'verdict', as: 'badge:verdict' },
                  { k: 'reason', cell: (x) => reason(x.reason, x.params) },
                  { k: 'cutoff', as: 'time' },
                ]}
              />
            </Card>
          )}
        </>
      )}
    </State>
  );
}

export function Evidence({ rows }: { rows: Row[] }) {
  const { t, join } = useT();
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {['condition', 'role', 'state', 'value', 'threshold'].map((k) => (
              <th key={k} className={['value', 'threshold'].includes(k) ? 'n' : ''}>
                {t(`ev.${k}`)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((e, i) => (
            <tr key={i}>
              <td>
                {t(`cond.${e.type}`)}
                {e.component && (
                  <span className="small muted">
                    {' '}
                    · <bdi>{t(`component.${e.component}`)}</bdi>
                  </span>
                )}
                <div className="small muted">{join(Object.entries(e.params ?? {}).map(([k, v]) => `${t(`param.${k}`)} ${v}`))}</div>
              </td>
              <td>{t(`role.${e.role}`)}</td>
              <td>
                <Badge v={e.state} k="ev_state" />
              </td>
              <td className="n">
                <Num v={e.value} />
              </td>
              <td className="n">
                <Num v={e.threshold} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
export function Passages({ rows }: { rows: Row[] }) {
  const { t } = useT();
  if (!rows.length) return <Empty k="passages" />;
  return (
    <div className="stack">
      {rows.map((p) => (
        <blockquote key={p.id} className="quote">
          <p className="pre" dir="auto">
            {p.body}
          </p>
          <footer className="small muted">
            <A to={`library/source/${p.source_id}`}>{p.title}</A> · {p.author} · v{p.version} · {t('passage.n', { n: p.ordinal })} · {t(`speaker.${p.speaker}`)}
          </footer>
        </blockquote>
      ))}
    </div>
  );
}
const CATS = ['data', 'retrieval', 'understanding', 'application', 'risk', 'simulation'];
export function AddFinding({ decision }: { decision: string }) {
  const { t } = useT();
  const { act } = useAct();
  return (
    <Fold k="finding.add">
      <Form
        fields={[
          { k: 'category', type: 'select', options: CATS.map((c) => [c, t(`category.${c}`)]) },
          { k: 'note', type: 'area' },
        ]}
        submit="finding.add"
        onSubmit={(v) => act('finding.add', { ...v, decision_id: decision })}
      />
    </Fold>
  );
}
export function useNote() {
  const { t } = useT();
  return (n: string) => {
    try {
      const j = JSON.parse(n);
      if (j.expected) return t('finding.auto', { a: t(`verdict.${j.expected}`), b: t(`verdict.${j.got}`) });
    } catch {
      /* written by a person */
    }
    return n;
  };
}

export function OpportunityPage({ id }: { id: string }) {
  const { t, pick, reason, strat } = useT();
  const note = useNote();
  const r = useApi(`item/opportunity/${id}`, 3000);
  const [pickD, setPick] = useState<string | null>(null);
  const d = r.data;
  const o = d?.opportunity;
  const dec = d?.decisions.find((x: Row) => x.id === pickD) ?? d?.decisions.at(-1);
  const p = d?.position;
  const trig = dec?.evidence.find((e: Row) => e.type === 'close_above_prior_high' && e.threshold);
  const levels = p
    ? [
        { v: p.entry, k: 'entry' },
        { v: p.stop, k: 'stop' },
        { v: p.target, k: 'target' },
      ]
    : trig
      ? [{ v: trig.threshold, k: 'level' }]
      : [];
  const marks = [
    ...(dec ? [{ t: +new Date(dec.cutoff) / 1000 - 300, k: 'decision' }] : []),
    ...(p?.closed_at ? [{ t: +new Date(p.closed_at) / 1000 - 300, k: 'exit' }] : []),
  ];
  return (
    <State of={r}>
      {d && o && (
        <>
          <PageHead
            title={
              <>
                <bdi>{o.symbol}</bdi> · {pick(o, 'name')}
              </>
            }
            sub={
              <>
                {t(`market.${o.exchange_id}`)} ·{' '}
                <A to={`sessions/${o.run_id}`}>
                  <Day v={o.session_date} />
                </A>{' '}
                · {t(`mode.${o.mode}`)}
              </>
            }
          >
            <Badge v={o.state} k="state" />
          </PageHead>
          <Card title={t('opp.verdict')}>
            <p className="strong">{reason(o.reason, o.params)}</p>
            <Facts
              items={[
                [
                  t('col.strategy'),
                  <A key="s" to={`strategies/${o.strategy_version_id}`}>
                    {strat(o)}
                  </A>,
                ],
                [t('opp.author'), <Author key="w" x={o} />],
                [t('col.timeframe'), t(`tf.${o.timeframe}`)],
                [t('col.next_action'), t(`next.${o.next_action}`)],
                [t('col.updated_at'), <Time key="u" v={o.updated_at} tz={o.tz} zone />],
              ]}
            />
          </Card>
          <Card title={t('chart.title')}>
            <Candles rows={d.candles} levels={levels} marks={marks} tz={o.tz} cur={o.currency} />
          </Card>
          {p && (
            <Card title={t('position.title')} extra={<Badge v={p.closed_at ? 'closed' : 'open'} k="position" />}>
              <Facts
                items={[
                  [t('col.qty'), p.qty],
                  [t('col.entry'), <Money key="e" v={p.entry} cur={o.currency} />],
                  [t('col.stop'), <Money key="s" v={p.stop} cur={o.currency} />],
                  [t('col.target'), <Money key="t" v={p.target} cur={o.currency} />],
                  [t('col.exit'), <Money key="x" v={p.exit} cur={o.currency} />],
                  [t('col.exit_reason'), p.exit_reason ? t(`reason.exit_short.${p.exit_reason}`) : '—'],
                  [t('col.fees'), <Money key="f" v={p.fees} cur={o.currency} />],
                  [t('perf.net'), <Money key="n" v={p.net} cur={o.currency} sign />],
                ]}
              />
              <Plain
                rows={d.orders.map((x: Row, i: number) => ({ ...x, id: i, tz: o.tz, currency: o.currency }))}
                cols={[
                  { k: 'side', as: 'code:side' },
                  { k: 'status', as: 'badge:order' },
                  { k: 'qty', as: 'num:0' },
                  { k: 'price', as: 'money' },
                  { k: 'fee', as: 'money' },
                  { k: 'filled_at', as: 'time' },
                ]}
              />
            </Card>
          )}
          {dec ? (
            <Card
              title={t('opp.evidence')}
              extra={
                d.decisions.length > 1 ? (
                  <select aria-label={t('opp.pick_decision')} value={dec.id} onChange={(e) => setPick(e.target.value)}>
                    {d.decisions.map((x: Row, i: number) => (
                      <option key={x.id} value={x.id}>
                        {i + 1} · {t(`verdict.${x.verdict}`)}
                      </option>
                    ))}
                  </select>
                ) : null
              }
            >
              <Facts
                items={[
                  [t('opp.decided_at'), <Time key="c" v={dec.decided_at ?? dec.cutoff} tz={o.tz} zone />],
                  ...(dec.decided_at && dec.decided_at !== dec.cutoff
                    ? [[t('opp.data_until'), <Time key="d" v={dec.cutoff} tz={o.tz} zone />] as [string, React.ReactNode]]
                    : []),
                  [t('col.verdict'), <Badge key="v" v={dec.verdict} k="verdict" />],
                  [
                    t('opp.fingerprint'),
                    <bdi key="h" className="small" title={dec.inputs_hash}>
                      {dec.inputs_hash.slice(0, 16)}
                    </bdi>,
                  ],
                ]}
              />
              <Evidence rows={dec.evidence} />
              <p className="small muted">{t('opp.no_future')}</p>
            </Card>
          ) : (
            <Card title={t('opp.evidence')}>
              <Empty k="decision" />
            </Card>
          )}
          <Card title={t('opp.passages')}>
            <Passages rows={d.passages} />
          </Card>
          <Card title={t('opp.timeline')}>
            <ol className="time">
              {d.events.map((e: Row, i: number) => (
                <li key={i}>
                  <Badge v={e.state} k="state" /> {reason(e.reason, e.params)}{' '}
                  <span className="muted small">
                    <Time v={e.at} tz={o.tz} />
                  </span>
                </li>
              ))}
            </ol>
          </Card>
          {d.findings.length > 0 && (
            <Card title={t('testing_tab.findings')}>
              {d.findings.map((f: Row) => (
                <p key={f.id} className="note">
                  {t(`category.${f.category}`)}: {note(f.note)}
                </p>
              ))}
            </Card>
          )}
          {dec && <AddFinding decision={dec.id} />}
        </>
      )}
    </State>
  );
}
