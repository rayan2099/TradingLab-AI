'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { CRITERIA } from '@/lib/spec';
import { Candles, Equity } from '../chart';
import { A, Badge, Card, Day, Empty, Facts, Fold, Form, Money, Num, PageHead, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { List, Plain, Tabs } from '../table';
import { AddFinding, Evidence, Passages, useNote } from './opportunities';

export function TestingPage() {
  const { t, pick } = useT();
  const { shell } = useApp();
  const { act } = useAct();
  const note = useNote();
  const tab = useSearchParams().get('tab') ?? 'experiments';
  const exs = ((shell?.exchanges ?? []) as Row[]).map((e): [string, string] => [e.id, pick(e, 'name')]);
  const ins = ((useApi(tab === 'cases' ? 'list/instruments?size=500' : null).data?.rows ?? []) as Row[]).map((x): [string, string] => [
    x.id,
    `${x.symbol} · ${x.exchange_id}`,
  ]);
  return (
    <>
      <PageHead title={t('nav.testing')} sub={t('testing.sub')} />
      <Tabs tabs={['experiments', 'cases', 'findings', 'snapshots', 'criteria']} dict="testing_tab" />
      {tab === 'experiments' && (
        <>
          <List
            name="experiments"
            search
            filters={[
              { k: 'split', opts: ['dev', 'validation', 'final'], dict: 'split' },
              { k: 'status', opts: ['running', 'done', 'failed'], dict: 'status' },
            ]}
            link={(x) => `testing/experiment/${x.id}`}
            cols={[
              { k: 'name' },
              { k: 'kind', as: 'code:exp_kind' },
              { k: 'exchange_id', as: 'market', label: 'col.market' },
              { k: 'split', as: 'code:split' },
              { k: 'status', as: 'badge:status' },
              { k: 'verdict', as: 'badge:outcome' },
              { k: 'trials', as: 'num:0' },
              { k: 'created_at', as: 'time', sort: true },
            ]}
          />
          <Fold k="experiment.run">
            <RunExperiment />
          </Fold>
        </>
      )}
      {tab === 'cases' && (
        <>
          <p className="muted">{t('case.note')}</p>
          <List
            name="cases"
            search
            filters={[{ k: 'decided', opts: ['yes', 'no'], dict: 'yesno' }]}
            link={(x) => `testing/case/${x.id}`}
            cols={[
              { k: 'title', as: 'pick:title' },
              { k: 'symbol' },
              { k: 'exchange_id', as: 'market', label: 'col.market' },
              { k: 'cutoff', as: 'time' },
              { k: 'data_origin', as: 'code:origin' },
              { k: 'verdict', as: 'badge:verdict' },
            ]}
          />
          <Fold k="case.build">
            <p className="muted">{t('case.build_note')}</p>
            <Form
              key={ins.length}
              fields={[
                { k: 'instrument_id', type: 'select', label: 'field.instrument', options: ins },
                { k: 'cutoff', type: 'datetime', dir: 'ltr', hint: 'case.cutoff_hint' },
              ]}
              submit="case.build"
              disabled={!ins.length}
              why="import.need_instrument"
              onSubmit={(v) => act('case.build', { ...v, requestId: rid() })}
            />
          </Fold>
        </>
      )}
      {tab === 'findings' && (
        <List
          name="findings"
          filters={[
            { k: 'status', opts: ['open', 'retested', 'closed'], dict: 'finding' },
            { k: 'category', opts: ['data', 'retrieval', 'understanding', 'application', 'risk', 'simulation'], dict: 'category' },
          ]}
          link={(x) => (x.case_id ? `testing/case/${x.case_id}` : x.opportunity_id ? `opportunities/${x.opportunity_id}` : null)}
          cols={[
            { k: 'symbol' },
            { k: 'category', as: 'code:category' },
            { k: 'note', cell: (x) => <span dir="auto">{note(x.note)}</span> },
            { k: 'verdict', as: 'badge:verdict' },
            { k: 'status', as: 'badge:finding' },
            { k: 'created_at', as: 'time', sort: true },
          ]}
        />
      )}
      {tab === 'snapshots' && (
        <>
          <p className="muted">{t('snapshot.note')}</p>
          <List
            name="snapshots"
            cols={[
              { k: 'name' },
              { k: 'exchange_id', as: 'market', label: 'col.market' },
              { k: 'sessions', cell: (x) => x.manifest.sessions },
              { k: 'coverage', cell: (x) => <Num v={x.manifest.coverage_pct} suffix="%" /> },
              { k: 'origin', cell: (x) => t(`origin.${x.manifest.origin}`) },
              {
                k: 'content_hash',
                cell: (x) => (
                  <bdi className="small" title={x.content_hash}>
                    {x.content_hash.slice(0, 12)}
                  </bdi>
                ),
              },
              { k: 'final_opened_at', cell: (x) => (x.final_opened_at ? <Time v={x.final_opened_at} /> : t('snapshot.sealed')) },
            ]}
          />
          <Fold k="snapshot.build">
            <Form
              key={exs.length}
              fields={[
                { k: 'exchange_id', type: 'select', label: 'col.market', options: exs },
                { k: 'name' },
                { k: 'from', type: 'date' },
                { k: 'to', type: 'date' },
              ]}
              submit="snapshot.build"
              onSubmit={(v) => act('snapshot.build', { ...v, requestId: rid() })}
            />
          </Fold>
        </>
      )}
      {tab === 'criteria' && <CriteriaTab />}
    </>
  );
}

function RunExperiment() {
  const { t, strat } = useT();
  const { act } = useAct();
  const snaps = (useApi('list/snapshots?size=100').data?.rows ?? []) as Row[];
  const vs = (useApi('list/strategies?size=200').data?.rows ?? []) as Row[];
  const [snap, setSnap] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const s = snaps.find((x) => x.id === snap) ?? snaps[0];
  const mine = vs.filter((v) => s && v.scope.exchanges.includes(s.exchange_id));
  const chosen = picked.filter((p) => mine.some((v) => v.id === p));
  return (
    <div className="stack">
      <p className="muted">{t('experiment.note')}</p>
      {!snaps.length ? (
        <p className="note warn">{t('experiment.need_snapshot')}</p>
      ) : (
        <>
          <label className="field">
            <span>{t('field.snapshot_id')}</span>
            <select value={s?.id} onChange={(e) => setSnap(e.target.value)}>
              {snaps.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {x.exchange_id}
                </option>
              ))}
            </select>
          </label>
          <fieldset className="checks">
            <legend className="small">{t('field.version_ids')}</legend>
            {mine.map((v) => (
              <label key={v.id}>
                <input
                  type="checkbox"
                  checked={picked.includes(v.id)}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, v.id] : picked.filter((x) => x !== v.id))}
                />
                {strat(v)} <Badge v={v.stage} k="stage" />
              </label>
            ))}
          </fieldset>
          <Form
            key={s?.id + mine.length}
            disabled={!chosen.length || chosen.length > 6}
            why="experiment.pick"
            submit="experiment.run"
            fields={[
              { k: 'name' },
              { k: 'split', type: 'select', options: ['dev', 'validation', 'final'].map((x) => [x, t(`split.${x}`)]), hint: 'experiment.final_hint' },
              { k: 'baseline_id', type: 'select', req: false, options: mine.map((v) => [v.id, strat(v)]) },
            ]}
            onSubmit={(v) => act('experiment.run', { ...v, snapshot_id: s!.id, version_ids: chosen, requestId: rid() })}
          />
        </>
      )}
    </div>
  );
}
function CriteriaTab() {
  const { t, pick } = useT();
  const { shell } = useApp();
  const { act } = useAct();
  const r = useApi('list/criteria?size=200');
  const rows = (r.data?.rows ?? []) as Row[];
  const keys = Object.keys(CRITERIA) as (keyof typeof CRITERIA)[];
  return (
    <State of={r}>
      <p className="muted">{t('criteria.note')}</p>
      {((shell?.exchanges ?? []) as Row[]).map((e) => {
        const c = rows.find((x) => x.exchange_id === e.id);
        return (
          <Card
            key={e.id}
            title={pick(e, 'name')}
            extra={
              c ? <span className="small muted">{t('risk.version', { v: c.version, who: c.approved_by })}</span> : <Badge v="pending" k="criteria_state" />
            }
          >
            {c && <Facts items={keys.map((k) => [t(`criterion.${k}`), <Num key={k} v={c.spec[k]} d={k === 'min_trades' ? 0 : 3} />])} />}
            <details>
              <summary>{t(c ? 'risk.new_version' : 'criteria.approve')}</summary>
              <Form
                key={c?.id ?? 'none'}
                fields={keys.map((k) => ({ k, type: 'number' as const, label: `criterion.${k}`, def: c?.spec[k] ?? '' }))}
                submit="criteria.approve"
                onSubmit={(v) => act('criteria.set', { exchange_id: e.id, spec: v })}
              />
            </details>
          </Card>
        );
      })}
    </State>
  );
}

export function ExperimentPage({ id }: { id: string }) {
  const { t, strat, reason } = useT();
  const r = useApi(`item/experiment/${id}`, 4000);
  const [arm, setArm] = useState<string | null>(null);
  const d = r.data;
  const e = d?.experiment;
  const name = (x: Row) => (x.strategy_ar ? strat(x) : t(`arm.${x.arm}`) !== '—' ? t(`arm.${x.arm}`) : x.arm);
  const rows = (d?.results ?? []) as Row[];
  const best = [...rows].sort((a, b) => (a.arm === 'baseline' ? -1 : b.arm === 'baseline' ? 1 : b.metrics.net - a.metrics.net));
  const show = rows.find((x) => x.id === arm);
  return (
    <State of={r}>
      {d && e && (
        <>
          <PageHead
            title={<bdi>{e.name}</bdi>}
            sub={
              <>
                {t(`split.${e.split}`)} · {t(`market.${e.exchange_id}`)}
              </>
            }
          >
            <Badge v={e.status} k="status" />
            <Badge v={e.verdict} k="outcome" />
          </PageHead>
          {e.manifest.origin === 'synthetic' && <p className="note warn">{t('experiment.synthetic')}</p>}
          <Card title={t('chart.equity')}>
            <Equity series={best.map((x) => ({ name: name(x), points: x.equity }))} cur={e.currency} start={e.config.cash} tz={e.tz} />
            {rows.length > 4 && <p className="small muted">{t('experiment.four')}</p>}
            {!rows.length && <Empty k="results" />}
          </Card>
          <Card title={t('experiment.results')}>
            <Plain
              rows={rows}
              empty="results"
              cols={[
                { k: 'arm', cell: name },
                { k: 'outcome', as: 'badge:outcome' },
                { k: 'net', cell: (x) => <Money v={x.metrics.net} cur={e.currency} sign /> },
                { k: 'costs', cell: (x) => <Money v={x.metrics.costs} cur={e.currency} /> },
                { k: 'x', label: 'perf.excess', cell: (x) => <Num v={x.metrics.excess_pct} suffix="%" sign /> },
                { k: 'dd', label: 'perf.drawdown', cell: (x) => <Num v={x.metrics.max_drawdown_pct} suffix="%" /> },
                { k: 'trades', cell: (x) => x.metrics.trades },
                { k: 'win_rate', cell: (x) => <Num v={x.metrics.win_rate == null ? null : x.metrics.win_rate * 100} suffix="%" d={0} /> },
                { k: 'avg_r', cell: (x) => <Num v={x.metrics.avg_r} sign /> },
                { k: 'why', label: 'col.reason', cell: (x) => reason(x.outcome_params.reason, x.outcome_params) },
              ]}
              actions={(x) => (
                <span className="row">
                  <button className="btn" aria-expanded={arm === x.id} onClick={() => setArm(arm === x.id ? null : x.id)}>
                    {t('col.trades')}
                  </button>
                  {x.version_id && <A to={`strategies/${x.version_id}`}>{t('col.strategy')}</A>}
                </span>
              )}
            />
            {show && (
              <div className="stack">
                <h3>{t('experiment.trades_of', { name: name(show) })}</h3>
                <List
                  key={show.id}
                  name="trades"
                  fixed={{ result: show.id }}
                  cols={[
                    { k: 'symbol' },
                    { k: 'entry_at', as: 'time', sort: true },
                    { k: 'entry', as: 'money' },
                    { k: 'exit_at', as: 'time' },
                    { k: 'exit', as: 'money' },
                    { k: 'exit_reason', as: 'code:reason.exit_short' },
                    { k: 'costs', as: 'money' },
                    { k: 'net', as: 'money:sign', sort: true },
                    { k: 'r', as: 'num', sort: true },
                  ]}
                  every={0}
                />
                <p className="small muted">
                  {t('experiment.missed', { n: show.metrics.missed.count, w: show.metrics.missed.would_win, l: show.metrics.missed.would_lose })}
                </p>
              </div>
            )}
          </Card>
          <Card title={t('experiment.setup')}>
            <Facts
              items={[
                [t('field.snapshot_id'), <bdi key="s">{e.snapshot_name}</bdi>],
                [
                  t('perf.period'),
                  <span key="p">
                    {rows[0] ? (
                      <>
                        <Day v={new Date(rows[0].metrics.start * 1000).toISOString()} /> – <Day v={new Date(rows[0].metrics.end * 1000).toISOString()} />
                      </>
                    ) : (
                      '—'
                    )}
                  </span>,
                ],
                [t('col.trials'), e.trials],
                [t('experiment.capital'), <Money key="c" v={e.config.cash} cur={e.currency} />],
                [t('field.fee_bps'), e.config.costs.fee_bps],
                [t('field.slippage_bps'), e.config.costs.slippage_bps],
                [t('experiment.engine'), <bdi key="e">{e.config.engine_version}</bdi>],
                [
                  t('experiment.data_print'),
                  <bdi key="h" className="small">
                    {e.content_hash.slice(0, 16)}
                  </bdi>,
                ],
              ]}
            />
            <p className="small muted">{t('experiment.caveats')}</p>
          </Card>
        </>
      )}
    </State>
  );
}

const bars = (b: (number | null)[][]) => b.map(([t, , o, h, l, c, v]) => ({ t: t!, o, h, l, c, v }));
export function CasePage({ id }: { id: string }) {
  const { t, pick, strat, reason } = useT();
  const { act, busy } = useAct();
  const note = useNote();
  const r = useApi(`item/case/${id}`, 2500);
  const all = (useApi('list/strategies?size=200').data?.rows ?? []) as Row[];
  const [ver, setVer] = useState('');
  const d = r.data;
  const c = d?.case;
  const vs = all.filter((v) => c && v.scope.exchanges.includes(c.exchange_id));
  const v = ver || (vs.find((x) => x.active) ?? vs[0])?.id;
  const first = d?.decisions.filter((x: Row) => x.track === 'case').at(-1);
  const cut = c ? +new Date(c.cutoff) / 1000 : 0;
  const future = d?.outcome?.future_bars ?? [];
  return (
    <State of={r}>
      {d && c && (
        <>
          <PageHead
            title={pick(c, 'title')}
            sub={
              <>
                <bdi>{c.symbol}</bdi> · {t(`market.${c.exchange_id}`)} · {t(`tf.${c.timeframe}`)} · {t(`origin.${c.data_origin}`)}
              </>
            }
          />
          <Card title={t('chart.title')}>
            <Candles rows={bars([...c.bars.slice(-34), ...future])} tz={c.tz} cur={c.currency} cutoff={future.length ? cut : undefined} />
            <p className="small muted">{t(future.length ? 'case.shaded' : 'case.hidden')}</p>
          </Card>
          <Card title={t('case.decide')}>
            <p>{t('case.how')}</p>
            <div className="row">
              <select aria-label={t('col.strategy')} value={v ?? ''} onChange={(e) => setVer(e.target.value)}>
                {vs.map((x) => (
                  <option key={x.id} value={x.id}>
                    {strat(x)}
                  </option>
                ))}
              </select>
              <button
                className="btn main"
                disabled={busy || !v || !!first}
                onClick={() => act('case.decide', { case_id: id, version_id: v, requestId: rid() })}
              >
                {t('case.go')}
              </button>
              {first && <span className="small muted">{t('case.decided')}</span>}
              {!vs.length && <span className="small muted">{t('case.need_strategy')}</span>}
            </div>
          </Card>
          {d.outcome ? (
            <Card title={t('case.answer')}>
              <div className="two">
                <div className="stack">
                  <h3>{t('case.agent')}</h3>
                  <Badge v={first?.verdict} k="verdict" />
                  <p>{first && reason(first.reason, first.params)}</p>
                </div>
                <div className="stack">
                  <h3>{t('case.reference')}</h3>
                  <Badge v={d.outcome.reference_verdict} k="verdict" />
                  <p>{pick(d.outcome, 'reference')}</p>
                </div>
              </div>
              {d.outcome.reference_verdict !== 'unlabelled' && first && (
                <p className={`note ${first.verdict === d.outcome.reference_verdict ? '' : 'bad'}`}>
                  {t(first.verdict === d.outcome.reference_verdict ? 'case.match' : 'case.differ')}
                </p>
              )}
            </Card>
          ) : (
            <Card title={t('case.answer')}>
              <Empty k="answer" />
            </Card>
          )}
          {d.decisions.map((x: Row) => (
            <Card key={x.id} title={t(`track.${x.track}`)} extra={<Badge v={x.verdict} k="verdict" />}>
              <Facts
                items={[
                  [
                    t('col.strategy'),
                    <A key="s" to={`strategies/${x.strategy_version_id}`}>
                      {strat(x)}
                    </A>,
                  ],
                  [t('col.reason'), reason(x.reason, x.params)],
                  [t('col.created_at'), <Time key="c" v={x.created_at} />],
                ]}
              />
              <Evidence rows={x.evidence} />
            </Card>
          ))}
          {d.passages.length > 0 && (
            <Card title={t('opp.passages')}>
              <Passages rows={d.passages} />
            </Card>
          )}
          {d.findings.length > 0 && (
            <Card title={t('testing_tab.findings')}>
              {d.findings.map((f: Row) => (
                <div key={f.id} className="note row">
                  <Badge v={f.status} k="finding" />
                  <b>{t(`category.${f.category}`)}</b>
                  <span dir="auto">{note(f.note)}</span>
                  {f.status === 'open' && (
                    <button className="btn" disabled={busy || !v} onClick={() => act('finding.retest', { id: f.id, version_id: v, requestId: rid() })}>
                      {t('finding.retest')}
                    </button>
                  )}
                </div>
              ))}
              <p className="small muted">{t('finding.retest_note')}</p>
            </Card>
          )}
          {first && <AddFinding decision={first.id} />}
        </>
      )}
    </State>
  );
}
