'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { CONDITIONS, type ConditionType } from '@/lib/spec';
import {
  A,
  Badge,
  Card,
  Empty,
  Facts,
  Fold,
  Form,
  Money,
  Num,
  PageHead,
  State,
  Time,
  WithReason,
  rid,
  useAct,
  useApi,
  useApp,
  useHref,
  useT,
  type Row,
} from '../core';
import { List, Plain, Tabs } from '../table';

const KINDS = ['baseline', 'adapted', 'hybrid', 'independent'];
const STAGES = ['hypothesis', 'testing', 'independent', 'paper', 'approved', 'suspended', 'rejected'];

export function StrategiesPage() {
  const { t, pick, join } = useT();
  const { shell } = useApp();
  const { act, busy } = useAct();
  const tab = useSearchParams().get('tab') ?? 'versions';
  const [ex, setEx] = useState('');
  const exs = (shell?.exchanges ?? []) as Row[];
  return (
    <>
      <PageHead title={t('nav.strategies')} sub={t('strategies.sub')} />
      <Tabs tabs={['versions', 'compare', 'observations']} dict="strategies_tab" />
      {tab === 'versions' && (
        <>
          <Card title={t('discover.title')}>
            <p>{t('discover.note')}</p>
            <div className="row">
              <select aria-label={t('col.market')} value={ex || exs[0]?.id || ''} onChange={(e) => setEx(e.target.value)}>
                {exs.map((e) => (
                  <option key={e.id} value={e.id}>
                    {pick(e, 'name')}
                  </option>
                ))}
              </select>
              <button
                className="btn main"
                disabled={busy || !exs.length}
                onClick={() => act('discover.start', { exchange_id: ex || exs[0].id, requestId: rid() })}
              >
                {t('discover.go')}
              </button>
            </div>
          </Card>
          <List
            name="strategies"
            search
            accept={['active']}
            filters={[
              { k: 'kind', opts: KINDS, dict: 'strategy_kind' },
              { k: 'stage', opts: STAGES, dict: 'stage' },
            ]}
            link={(x) => `strategies/${x.id}`}
            cols={[
              { k: 'strategy', as: 'strategy' },
              { k: 'kind', as: 'code:strategy_kind' },
              { k: 'stage', as: 'badge:stage', sort: true },
              { k: 'active', cell: (x) => (x.active ? <Badge v="active" k="active" /> : '—') },
              { k: 'stage_reason', as: 'reason', label: 'col.reason' },
              {
                k: 'author_label',
                cell: (x) => (
                  <>
                    <bdi>{x.author_label}</bdi> <span className="muted small">({t(`author.${x.author_kind}`)})</span>
                  </>
                ),
              },
              { k: 'scope', cell: (x) => join(x.scope.exchanges.map((e: string) => t(`market.${e}`))) },
              { k: 'created_at', as: 'time', sort: true },
            ]}
          />
          <Fold k="strategy.create">
            <Create />
          </Fold>
        </>
      )}
      {tab === 'compare' && <Compare />}
      {tab === 'observations' && (
        <>
          <List
            name="observations"
            link={(x) => `observations/${x.id}`}
            cols={[
              { k: 'note', label: 'col.observation', cell: (x) => <ObsText x={x} /> },
              { k: 'supports', as: 'num:0' },
              { k: 'opposes', as: 'num:0' },
              { k: 'author_kind', as: 'code:author' },
              { k: 'created_at', as: 'time', sort: true },
            ]}
          />
          <Fold k="observation.add">
            <Form fields={[{ k: 'note', type: 'area' }]} submit="observation.add" onSubmit={(v) => act('observation.add', { ...v, requestId: rid() })} />
          </Fold>
        </>
      )}
    </>
  );
}
const ObsText = ({ x }: { x: Row }) => {
  const { reason } = useT();
  return <>{x.code ? reason(x.code, x.params, 'observation') : <span dir="auto">{x.note}</span>}</>;
};

/* ------------------------------------------------------------ rules editor */
type Cond = { id: string; role: string; type: ConditionType; [k: string]: string | number };
const fresh = (type: ConditionType, role: string, id: string): Cond => ({
  id,
  role,
  type,
  ...Object.fromEntries(Object.entries(CONDITIONS[type]).map(([k, v]) => [k, v[2]])),
});
const START: Row = {
  tf: '15m',
  conditions: [fresh('close_above_prior_high', 'trigger', 'c1'), fresh('volume_ratio_min', 'confirm', 'c2')],
  stop: { type: 'signal_low', ticks: 1 },
  target_r: 2,
  max_bars: 12,
};

function SpecEditor({ spec, set }: { spec: Row; set: (s: Row) => void }) {
  const { t } = useT();
  const cs = spec.conditions as Cond[];
  const upd = (i: number, c: Cond | null) => set({ ...spec, conditions: c ? cs.map((x, k) => (k === i ? c : x)) : cs.filter((_, k) => k !== i) });
  const num = (label: string, v: number, on: (n: number) => void) => (
    <label className="row small">
      {label}
      <input type="number" step="any" style={{ width: 90 }} dir="ltr" value={v} onChange={(e) => on(Number(e.target.value))} required />
    </label>
  );
  return (
    <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="strong">{t('spec.conditions')}</legend>
      {cs.map((c, i) => (
        <div key={c.id} className="row note">
          <select aria-label={t('ev.role')} value={c.role} onChange={(e) => upd(i, { ...c, role: e.target.value })}>
            {['trigger', 'confirm', 'context'].map((r) => (
              <option key={r} value={r}>
                {t(`role.${r}`)}
              </option>
            ))}
          </select>
          <select aria-label={t('ev.condition')} value={c.type} onChange={(e) => upd(i, fresh(e.target.value as ConditionType, c.role, c.id))}>
            {Object.keys(CONDITIONS).map((k) => (
              <option key={k} value={k}>
                {t(`cond.${k}`)}
              </option>
            ))}
          </select>
          {Object.keys(CONDITIONS[c.type]).map((k) => (
            <span key={k}>{num(t(`param.${k}`), Number(c[k]), (n) => upd(i, { ...c, [k]: n }))}</span>
          ))}
          <button type="button" className="btn" disabled={cs.length < 2} onClick={() => upd(i, null)}>
            {t('ui.remove')}
          </button>
        </div>
      ))}
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={() =>
            set({
              ...spec,
              conditions: [...cs, fresh('strong_close', 'confirm', `c${Math.max(0, ...cs.map((x) => Number(/\d+$/.exec(x.id)?.[0] ?? 0))) + 1}`)],
            })
          }
        >
          {t('spec.add')}
        </button>
      </div>
      <div className="row">
        <label className="row small">
          {t('spec.stop')}
          <select
            value={spec.stop.type}
            onChange={(e) => set({ ...spec, stop: e.target.value === 'atr' ? { type: 'atr', n: 10, mult: 1.5 } : { type: 'signal_low', ticks: 1 } })}
          >
            <option value="signal_low">{t('spec.signal_low')}</option>
            <option value="atr">{t('spec.atr')}</option>
          </select>
        </label>
        {Object.keys(spec.stop)
          .filter((k) => k !== 'type')
          .map((k) => (
            <span key={k}>{num(t(`param.${k}`), spec.stop[k], (n) => set({ ...spec, stop: { ...spec.stop, [k]: n } }))}</span>
          ))}
        {num(t('spec.target_r'), spec.target_r, (n) => set({ ...spec, target_r: n }))}
        {num(t('spec.max_bars'), spec.max_bars, (n) => set({ ...spec, max_bars: n }))}
      </div>
    </fieldset>
  );
}

function Create() {
  const { t, pick, strat } = useT();
  const { shell } = useApp();
  const { act } = useAct();
  const href = useHref();
  const router = useRouter();
  const [spec, setSpec] = useState<Row>(START);
  const [kind, setKind] = useState('independent');
  const rules = ((useApi('list/knowledge?kind=rule&approved=yes&size=200').data?.rows ?? []) as Row[]).map((r): [string, string] => [r.id, pick(r, 'title')]);
  const parents = ((useApi('list/strategies?size=200').data?.rows ?? []) as Row[]).map((r): [string, string] => [r.id, strat(r)]);
  return (
    <div className="stack">
      <label className="field">
        <span>{t('col.kind')}</span>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          {['baseline', 'adapted', 'independent'].map((k) => (
            <option key={k} value={k}>
              {t(`strategy_kind.${k}`)}
            </option>
          ))}
        </select>
      </label>
      <p className="muted small">{t(`strategy_kind_note.${kind}`)}</p>
      <Form
        key={kind + rules.length + parents.length + (shell ? 1 : 0)}
        submit="strategy.create"
        disabled={(kind === 'baseline' && !rules.length) || (kind === 'adapted' && !parents.length)}
        why={kind === 'baseline' ? 'strategy.need_rule' : 'strategy.need_parent'}
        fields={[
          { k: 'name_ar', dir: 'rtl' },
          { k: 'name_en', dir: 'ltr' },
          { k: 'exchange_id', type: 'select', label: 'col.market', options: ((shell?.exchanges ?? []) as Row[]).map((e) => [e.id, pick(e, 'name')]) },
          ...(kind === 'baseline' ? [{ k: 'rule', type: 'select' as const, options: rules, label: 'field.rule' }] : []),
          ...(kind === 'adapted' ? [{ k: 'parent_id', type: 'select' as const, options: parents, label: 'field.parent' }] : []),
          { k: 'works_ar', type: 'area', label: 'explain.works' },
          { k: 'falsify_ar', type: 'area', label: 'explain.falsify' },
        ]}
        onSubmit={async ({ rule, works_ar, falsify_ar, ...v }) => {
          const r = await act('strategy.create', { ...v, kind, spec, rule_ids: rule ? [rule] : [], explain: { works_ar, falsify_ar } });
          if (r) router.push(href(`strategies/${r.id}`));
          return r;
        }}
      >
        <div className="full">
          <SpecEditor spec={spec} set={setSpec} />
        </div>
      </Form>
    </div>
  );
}

/* ------------------------------------------------------------ readable rules and differences */
export function SpecView({ spec }: { spec: Row }) {
  const { t } = useT();
  if (spec.combine)
    return (
      <div className="stack">
        <p>{t(`combine.${spec.combine}`)}</p>
        {spec.components.map((c: Row) => (
          <div key={c.key} className="note">
            <h3>{t(`component.${c.key}`)}</h3>
            <SpecView spec={c.spec} />
          </div>
        ))}
      </div>
    );
  return (
    <ul className="stack">
      {spec.conditions.map((c: Row) => (
        <li key={c.id}>
          <b>{t(`role.${c.role}`)}:</b> <CondText c={c} />
        </li>
      ))}
      <li>
        <b>{t('spec.stop')}:</b> {spec.stop.type === 'atr' ? t('spec.atr_text', spec.stop) : t('spec.low_text', spec.stop)}
      </li>
      <li>
        <b>{t('spec.target_r')}:</b> <bdi>{spec.target_r}R</bdi> · <b>{t('spec.max_bars')}:</b> {spec.max_bars} · <b>{t('col.timeframe')}:</b>{' '}
        {t(`tf.${spec.tf}`)}
      </li>
    </ul>
  );
}
const CondText = ({ c }: { c: Row }) => {
  const { t, join } = useT();
  return (
    <>
      {t(`cond.${c.type}`)}{' '}
      <span className="muted small">({join(Object.keys(CONDITIONS[c.type as ConditionType] ?? {}).map((k) => `${t(`param.${k}`)} ${c[k]}`))})</span>
    </>
  );
};
function Diff({ rows }: { rows: Row[] }) {
  const { t } = useT();
  const show = (x: unknown) =>
    typeof x === 'object' && x ? (
      'type' in x && x.type === 'atr' ? (
        t('spec.atr_text', x as Row)
      ) : 'ticks' in x ? (
        t('spec.low_text', x as Row)
      ) : 'role' in x ? (
        <CondText c={x as Row} />
      ) : (
        '—'
      )
    ) : (
      <bdi>{String(x)}</bdi>
    );
  return (
    <ul className="stack">
      {rows.map((d, i) => (
        <li key={i} className="note">
          <b>{t(`diff.${d.op}`)}</b>
          {d.field && ` ${t(`spec.${d.field}`)}`}
          {d.condition && (
            <>
              {' '}
              <CondText c={d.condition} />
            </>
          )}
          {d.op === 'changed' && (
            <>
              {' '}
              {show(d.from)} <span className="muted">{t('diff.to')}</span> {show(d.to)}
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

export function StrategyPage({ id }: { id: string }) {
  const { t, strat, pick, reason } = useT();
  const { act, busy } = useAct();
  const router = useRouter();
  const href = useHref();
  const r = useApi(`item/strategy/${id}`, 5000);
  const [spec, setSpec] = useState<Row | null>(null);
  const d = r.data;
  const v = d?.version;
  const can = v && ['paper', 'approved'].includes(v.stage);
  return (
    <State of={r}>
      {d && v && (
        <>
          <PageHead
            title={pick(v, 'name')}
            sub={
              <>
                v{v.version} · {t(`strategy_kind.${v.kind}`)} · <bdi>{v.author_label}</bdi> ({t(`author.${v.author_kind}`)})
              </>
            }
          >
            <Badge v={v.stage} k="stage" />
            {d.siblings.length > 1 && (
              <select aria-label={t('col.version')} value={id} onChange={(e) => router.push(href(`strategies/${e.target.value}`))}>
                {d.siblings.map((s: Row) => (
                  <option key={s.id} value={s.id}>
                    v{s.strategy_version} · {t(`stage.${s.stage}`)}
                  </option>
                ))}
              </select>
            )}
          </PageHead>
          <Card title={t('strategy.plain')}>
            <Facts
              items={['origin', 'works', 'stops', 'falsify', 'change']
                .filter((k) => pick(v.explain, k))
                .map((k) => [
                  t(`explain.${k}`),
                  <span key={k} dir="auto">
                    {pick(v.explain, k)}
                  </span>,
                ])}
            />
            <p className="note">
              {t('strategy.stage_now')}: {reason(v.stage_reason, v.stage_params)}
            </p>
          </Card>
          <div className="two">
            <Card title={t('strategy.rules')}>
              <SpecView spec={v.spec} />
            </Card>
            <Card title={t('strategy.lineage')}>
              {d.observation && (
                <p>
                  {t('strategy.from_observation')}:{' '}
                  <A to={`observations/${d.observation.id}`}>
                    <ObsText x={d.observation} />
                  </A>
                </p>
              )}
              {d.parents.map((p: Row) => (
                <div key={p.id} className="stack">
                  <p>
                    {t('strategy.parent')}: <A to={`strategies/${p.id}`}>{strat(p)}</A> <Badge v={p.stage} k="stage" />
                  </p>
                  <Diff rows={p.diff} />
                </div>
              ))}
              {d.children.length > 0 && (
                <div>
                  <h3>{t('strategy.children')}</h3>
                  {d.children.map((p: Row) => (
                    <p key={p.id}>
                      <A to={`strategies/${p.id}`}>{strat(p)}</A> · {t(`strategy_kind.${p.kind}`)} <Badge v={p.stage} k="stage" />
                    </p>
                  ))}
                </div>
              )}
              {!d.observation && !d.parents.length && !d.children.length && <Empty k="lineage" />}
              {d.rules.map((x: Row) => (
                <div key={x.id} className="stack">
                  <p>
                    {t('strategy.from_rule')}:{' '}
                    <A to={`library/${x.id}`}>
                      {pick(x, 'title')} · v{x.version}
                    </A>{' '}
                    <Badge v={x.review} k="review" />
                  </p>
                  {(x.citations ?? []).map((q: Row, i: number) => (
                    <blockquote key={i} className="quote small">
                      <p className="pre" dir="auto">
                        {q.quote}
                      </p>
                      <footer className="muted">
                        <A to={`library/source/${q.source_id}`}>{q.title}</A> · <bdi>{q.author}</bdi>
                      </footer>
                    </blockquote>
                  ))}
                </div>
              ))}
            </Card>
          </div>
          <Card title={t('strategy.results')}>
            <Results rows={d.results} />
            <h3>{t('perf.paper')}</h3>
            <Plain
              rows={d.paper.map((p: Row) => ({ ...p, id: p.exchange_id }))}
              cols={[
                { k: 'exchange_id', as: 'market', label: 'col.market' },
                { k: 'trades', as: 'num:0' },
                { k: 'net', as: 'money:sign' },
                { k: 'fees', as: 'money' },
                { k: 'last', as: 'time', label: 'col.updated_at' },
              ]}
              empty="paper"
            />
          </Card>
          <Card title={t('strategy.use')}>
            {v.scope.exchanges.map((e: string) => {
              const now = d.active.find((a: Row) => a.exchange_id === e)?.version_id;
              return (
                <div key={e} className="row">
                  <b>{t(`market.${e}`)}</b>
                  {now === id ? (
                    <>
                      <Badge v="active" k="active" />
                      <WithReason label="strategy.stop_use" onGo={(why) => act('strategy.activate', { version_id: null, exchange_id: e, reason: why })} />
                    </>
                  ) : (
                    <WithReason
                      label="strategy.activate"
                      tone="main"
                      disabled={!can}
                      why="strategy.why_not"
                      onGo={(why) => act('strategy.activate', { version_id: id, exchange_id: e, reason: why })}
                    />
                  )}
                </div>
              );
            })}
            <h3>{t('strategy.history')}</h3>
            <Plain
              rows={d.activations.map((a: Row, i: number) => ({ ...a, id: i }))}
              cols={[
                { k: 'created_at', as: 'time' },
                { k: 'exchange_id', as: 'market', label: 'col.market' },
                { k: 'strategy', cell: (a) => (a.version_id ? <A to={`strategies/${a.version_id}`}>{strat(a)}</A> : t('strategy.none_active')) },
                { k: 'reason', cell: (a) => <bdi>{a.reason === 'demo_seed' ? reason(a.reason) : a.reason}</bdi> },
              ]}
              empty="activations"
              actions={(a) => {
                const now = d.active.find((x: Row) => x.exchange_id === a.exchange_id)?.version_id;
                return a.version_id && a.version_id !== now ? (
                  <WithReason
                    label="strategy.rollback"
                    onGo={(why) => act('strategy.activate', { version_id: a.version_id, exchange_id: a.exchange_id, reason: why })}
                  />
                ) : (
                  <span className="muted">—</span>
                );
              }}
            />
          </Card>
          <Card title={t('strategy.decide')}>
            <div className="row">
              <WithReason
                label="stage_do.approved"
                disabled={v.stage !== 'paper' || busy}
                why="strategy.approve_needs"
                onGo={(why) => act('strategy.stage', { version_id: id, stage: 'approved', reason: why })}
              />
              {v.stage === 'suspended' ? (
                <WithReason label="stage_do.paper" onGo={(why) => act('strategy.stage', { version_id: id, stage: 'paper', reason: why })} />
              ) : (
                <WithReason label="stage_do.suspended" onGo={(why) => act('strategy.stage', { version_id: id, stage: 'suspended', reason: why })} />
              )}
              {v.stage !== 'rejected' && (
                <WithReason label="stage_do.rejected" tone="stop" onGo={(why) => act('strategy.stage', { version_id: id, stage: 'rejected', reason: why })} />
              )}
            </div>
            <ol className="time">
              {d.stages.map((s: Row, i: number) => (
                <li key={i}>
                  <Badge v={s.stage} k="stage" /> {reason(s.reason, s.params)}{' '}
                  {s.experiment_id && <A to={`testing/experiment/${s.experiment_id}`}>{t('col.evidence')}</A>}{' '}
                  <span className="muted small">
                    {t(`actor.${s.actor}`)} · <Time v={s.created_at} />
                  </span>
                </li>
              ))}
            </ol>
          </Card>
          {!v.spec.combine && (
            <Fold k="strategy.new_version">
              <Form
                fields={[{ k: 'change_ar', type: 'area', label: 'explain.change' }]}
                submit="strategy.new_version"
                onSubmit={async (x) => {
                  const o = await act('strategy.version', { from_id: id, spec: spec ?? v.spec, ...x });
                  if (o) router.push(href(`strategies/${o.id}`));
                  return o;
                }}
              >
                <div className="full">
                  <SpecEditor spec={spec ?? v.spec} set={setSpec} />
                </div>
              </Form>
            </Fold>
          )}
        </>
      )}
    </State>
  );
}
function Results({ rows }: { rows: Row[] }) {
  const { reason } = useT();
  return (
    <Plain
      rows={rows}
      link={(x) => `testing/experiment/${x.experiment_id}`}
      empty="results"
      cols={[
        { k: 'split', as: 'code:split' },
        { k: 'exchange_id', as: 'market', label: 'col.market' },
        { k: 'outcome', as: 'badge:outcome' },
        { k: 'net', cell: (x) => <Money v={x.metrics.net} cur={x.currency} sign /> },
        { k: 'excess', label: 'perf.excess', cell: (x) => <Num v={x.metrics.excess_pct} suffix="%" sign /> },
        { k: 'max_drawdown_pct', label: 'perf.drawdown', cell: (x) => <Num v={x.metrics.max_drawdown_pct} suffix="%" /> },
        { k: 'trades', cell: (x) => x.metrics.trades },
        { k: 'why', label: 'col.reason', cell: (x) => reason(x.outcome_params.reason, x.outcome_params) },
      ]}
    />
  );
}

function Compare() {
  const { t, strat } = useT();
  const all = useApi('list/strategies?size=200');
  const rows = (all.data?.rows ?? []) as Row[];
  const [a, setA] = useState('');
  const [b, setB] = useState('');
  const ia = a || rows.at(-1)?.id;
  const ib = b || rows[0]?.id;
  return (
    <State of={all}>
      {rows.length < 2 ? (
        <Empty k="compare" />
      ) : (
        <>
          <p className="muted">{t('compare.note')}</p>
          <div className="two">
            {(
              [
                [ia, setA, 'compare.first'],
                [ib, setB, 'compare.second'],
              ] as const
            ).map(([v, s, k]) => (
              <div key={k} className="stack">
                <label className="field">
                  <span>{t(k)}</span>
                  <select value={v} onChange={(e) => s(e.target.value)}>
                    {rows.map((x) => (
                      <option key={x.id} value={x.id}>
                        {strat(x)} · {t(`market.${x.scope.exchanges[0]}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <Side id={v!} />
              </div>
            ))}
          </div>
        </>
      )}
    </State>
  );
}
function Side({ id }: { id: string }) {
  const { t, strat, pick, reason } = useT();
  const r = useApi(`item/strategy/${id}`);
  const d = r.data;
  return (
    <State of={r}>
      {d && (
        <Card title={<A to={`strategies/${id}`}>{strat(d.version)}</A>} extra={<Badge v={d.version.stage} k="stage" />}>
          <p>{t(`strategy_kind.${d.version.kind}`)}</p>
          <SpecView spec={d.version.spec} />
          <p>
            <b>{t('explain.falsify')}:</b> {pick(d.version.explain, 'falsify') || '—'}
          </p>
          {['dev', 'validation', 'final'].map((s) => {
            const x = d.results.find((y: Row) => y.split === s);
            return (
              <div key={s} className="note">
                <b>{t(`split.${s}`)}</b>{' '}
                {x ? (
                  <>
                    <Money v={x.metrics.net} cur={x.currency} sign /> · {t('perf.trades', { n: x.metrics.trades })} · {t('perf.drawdown')}{' '}
                    <Num v={x.metrics.max_drawdown_pct} suffix="%" /> <Badge v={x.outcome} k="outcome" />
                  </>
                ) : (
                  t('compare.not_run')
                )}
              </div>
            );
          })}
          <p className="note">
            {t('strategy.stage_now')}: {reason(d.version.stage_reason, d.version.stage_params)}
          </p>
        </Card>
      )}
    </State>
  );
}

export function ObservationPage({ id }: { id: string }) {
  const { t, strat } = useT();
  const r = useApi(`item/observation/${id}`);
  const d = r.data;
  const o = d?.observation;
  const list = (rows: Row[]) => (
    <Plain rows={rows.map((x, i) => ({ ...x, id: i }))} cols={[{ k: 'symbol' }, { k: 'at', as: 'time' }, { k: 'r', as: 'num' }]} empty="rows" />
  );
  return (
    <State of={r}>
      {d && o && (
        <>
          <PageHead
            title={t('col.observation')}
            sub={
              <>
                {t(`author.${o.author_kind}`)} · <Time v={o.created_at} />
              </>
            }
          />
          <Card>
            <p className="strong">
              <ObsText x={o} />
            </p>
            <p className="small muted">{t('observation.not_rule')}</p>
          </Card>
          <div className="two">
            <Card title={t('observation.for')}>{list(o.supports)}</Card>
            <Card title={t('observation.against')}>{list(o.opposes)}</Card>
          </div>
          <Card title={t('observation.led_to')}>
            {d.strategies.length ? (
              d.strategies.map((s: Row) => (
                <p key={s.id}>
                  <A to={`strategies/${s.id}`}>{strat(s)}</A> · {t(`strategy_kind.${s.kind}`)} <Badge v={s.stage} k="stage" />
                </p>
              ))
            ) : (
              <Empty k="lineage" />
            )}
          </Card>
        </>
      )}
    </State>
  );
}
