'use client';
import { useState } from 'react';
import { A, Badge, Card, Empty, Facts, Fold, Form, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';

/** Which approved lessons each agent may study, how it reaches them, and what it really retrieved. */
export function AgentLessons() {
  const { t } = useT();
  const r = useApi('agents-performance/study', 5000);
  const d = r.data;
  return (
    <>
      <State of={r}>
        {d && (
          <Card title={t('study.title')} id="agent-lessons">
            <p className="muted">{t('study.note')}</p>
            {!d.groups.length && (
              <p className="note">
                <A to="library?tab=shared">{t('study.nothing_approved')}</A>
              </p>
            )}
            {!d.agents.length && <Empty k="agents" />}
            {(d.agents as Row[]).map((a) => (
              <Agent key={`${a.id}${a.grant_id}`} a={a} groups={d.groups} />
            ))}
          </Card>
        )}
      </State>
      {d && d.studies.length > 0 && <Studies rows={d.studies} />}
      <Retrievals />
    </>
  );
}

function Agent({ a, groups }: { a: Row; groups: Row[] }) {
  const { t, pick } = useT();
  const { act, busy } = useAct();
  const [on, setOn] = useState<string[]>((a.chosen as string[]).filter((k) => groups.some((g) => g.key === k)));
  const [reviewed, setReviewed] = useState(false);
  const count = groups.filter((g) => on.includes(g.key)).reduce((n, g) => n + g.n, 0);
  const choose = (keys: string[]) => {
    setReviewed(false);
    setOn(keys);
  };
  return (
    <article className="stack" data-study={a.agent_key}>
      <div className="row">
        <h3>
          <bdi>{a.display_name}</bdi>
        </h3>
        <span className="small muted">
          {t(`market.${a.exchange_id}`)} · <bdi>{a.version_key.slice(0, 8)}</bdi>
        </span>
        <Badge v={!a.allowed ? 'none' : a.can_study && a.current ? 'active' : 'closed'} k="study_status" />
        <span className="small">{t('study.allowed', { n: a.allowed })}</span>
      </div>
      {!a.can_study && <p className="note warn">{t('study.need_test')}</p>}
      {a.allowed > 0 && a.can_study && !a.current && <p className="note warn">{t('study.changed')}</p>}
      {groups.length > 0 && a.can_study && (
        <Fold k="study.choose">
          <div className="row">
            <button className="btn" disabled={busy} onClick={() => choose(groups.map((g) => g.key))}>
              {t('study.all')}
            </button>
            <button className="btn" disabled={busy} onClick={() => choose([])}>
              {t('study.none')}
            </button>
          </div>
          <fieldset className="checks">
            <legend>{t('study.lessons')}</legend>
            {groups.map((g) => (
              <label key={g.key}>
                <input
                  type="checkbox"
                  checked={on.includes(g.key)}
                  onChange={() => choose(on.includes(g.key) ? on.filter((k) => k !== g.key) : [...on, g.key])}
                />{' '}
                <bdi>{pick(g, 'title')}</bdi> ({g.n})
              </label>
            ))}
          </fieldset>
          <label>
            <input type="checkbox" name="study-reviewed" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> {t('study.reviewed')}
          </label>
          {count > 512 && <p className="note warn">{t('study.too_many')}</p>}
          <div>
            <button
              className="btn main"
              disabled={busy || !reviewed || !count || count > 512}
              onClick={() => void act('agent.lessons', { id: a.id, previous: a.grant_id, lessons: on, count, reviewed })}
            >
              {t('study.save', { n: count })}
            </button>
          </div>
        </Fold>
      )}
      {a.allowed > 0 && (
        <>
          <div>
            <button
              className="btn stop"
              disabled={busy}
              onClick={() => void act('agent.lessons', { id: a.id, previous: a.grant_id, lessons: [], count: 0, reviewed: false })}
            >
              {t('study.withdraw')}
            </button>
          </div>
          {a.can_study && a.current && (
            <Form
              submit="study.start"
              fields={[{ k: 'question', hint: 'study.question_hint', full: true }]}
              onSubmit={(v) => act('agent.study', { version_id: a.version_id, question: v.question, requestId: rid() })}
            />
          )}
          {a.can_study && a.current && <LibraryTest a={a} />}
          <Keys a={a} />
        </>
      )}
    </article>
  );
}

const SKILLS = ['retrieve', 'receive', 'understand', 'apply'];

/** The same test for every agent: entries drawn at random from every collection it may study. */
function LibraryTest({ a }: { a: Row }) {
  const { t, pick } = useT();
  const { act, busy } = useAct();
  const x = a.library_test as Row | null;
  return (
    <div className="stack">
      <div className="row">
        <button className="btn" disabled={busy} onClick={() => void act('agent.library', { version_id: a.version_id, requestId: rid() })}>
          {t(x ? 'ltest.again' : 'ltest.start')}
        </button>
        <span className="small muted">{t('ltest.note')}</span>
      </div>
      {x && (
        <div data-testid="library-test" className="stack">
          <p className="small">
            <Time v={x.created_at} /> · {t('ltest.size', { n: x.entries.length, e: x.examples })}
          </p>
          <ul className="stack">
            {SKILLS.map((k) => (
              <li key={k} data-skill={k}>
                {t(`ltest.${k}`)} <Badge v={x.passed.includes(k) ? 'passed' : 'failed'} k="cap_result" />{' '}
                <span className="small">{(x.failures[k] as string[]).map((f) => t(`ltest_fail.${f}`)).join(' · ')}</span>
              </li>
            ))}
          </ul>
          <details>
            <summary>{t('ltest.entries')}</summary>
            <ul>
              {(x.entries as Row[]).map((e) => (
                <li key={e.citation_id}>
                  <bdi>{pick(e, 'title')}</bdi>
                </li>
              ))}
            </ul>
          </details>
        </div>
      )}
    </div>
  );
}

/** For an agent that runs outside this platform. The key is held in memory only, until the page is left. */
function Keys({ a }: { a: Row }) {
  const { t } = useT();
  const { act, busy } = useAct();
  const [key, setKey] = useState('');
  return (
    <Fold k="study.outside">
      <p className="muted">{t('study.outside_note')}</p>
      <ul className="stack">
        {(a.keys as Row[]).map((k) => (
          <li key={k.id} className="row">
            <bdi className="num">…{k.hint}</bdi> <Time v={k.created_at} />
            <button className="btn stop" disabled={busy} onClick={() => void act('agent.unkey', { id: k.id })}>
              {t('study.key_off')}
            </button>
          </li>
        ))}
      </ul>
      {key && (
        <div className="note stack">
          <span>{t('study.key_once')}</span>
          <code dir="ltr" data-testid="agent-key" style={{ overflowWrap: 'anywhere' }}>
            {key}
          </code>
          <button className="btn" onClick={() => setKey('')}>
            {t('study.key_hide')}
          </button>
        </div>
      )}
      <div>
        <button className="btn" disabled={busy} onClick={async () => setKey((await act('agent.key', { version_id: a.version_id }))?.key ?? '')}>
          {t('study.key_new')}
        </button>
      </div>
    </Fold>
  );
}

function Studies({ rows }: { rows: Row[] }) {
  const { t, pick } = useT();
  return (
    <Card title={t('study.results')} id="agent-studies">
      <p className="muted">{t('study.results_note')}</p>
      {rows.map((s) => (
        <article key={s.id} className="stack">
          <div className="row">
            <b>
              <bdi>{s.display_name}</bdi>
            </b>
            <Time v={s.created_at} />
            <span className="small muted">{t(`channel.${s.channel}`)}</span>
          </div>
          {s.question && <p dir="auto">{s.question}</p>}
          <p dir="auto" className="pre">
            {s.summary}
          </p>
          <p className="small">{t('study.used', { n: s.used })}</p>
          {s.strategy_version_id && (
            <p className="small">
              {t('study.proposed')} <A to={`strategies/${s.strategy_version_id}`}>{pick(s, 'name')}</A> <Badge v={s.stage} k="stage" /> ·{' '}
              {t('study.baseline_kept')} <A to={`strategies/${s.baseline_id}`}>{pick(s, 'base')}</A>
            </p>
          )}
          {s.refused && (
            <p className="small">
              {t('study.refused')} {t(`cap_fail.${s.refused}`)}
            </p>
          )}
        </article>
      ))}
    </Card>
  );
}

function Retrievals() {
  const { t } = useT();
  const { space } = useApp();
  const [agent, setAgent] = useState('');
  return (
    <Card title={t('retrieval.title')} id="agent-retrievals">
      <p className="muted">{t('retrieval.note')}</p>
      <Pages key={agent + space} agent={agent} pickAgent={setAgent} />
    </Card>
  );
}

function Pages({ agent, pickAgent }: { agent: string; pickAgent: (a: string) => void }) {
  const { t } = useT();
  const { space } = useApp();
  const path = `agents-performance/retrievals?agent=${encodeURIComponent(agent)}`;
  const first = useApi<{ rows: Row[]; more: boolean; agents: Row[] }>(path, 5000);
  const [older, setOlder] = useState<Row[]>([]);
  const [end, setEnd] = useState(false);
  const rows = [...(first.data?.rows ?? []), ...older].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i);
  return (
    <State of={first}>
      {!rows.length && <Empty k="retrievals" />}
      {(first.data?.agents.length ?? 0) > 0 && (
        <div className="row">
          <select aria-label={t('field.agent')} value={agent} onChange={(e) => pickAgent(e.target.value)}>
            <option value="">
              {t('field.agent')}: {t('ui.all')}
            </option>
            {first.data!.agents.map((a) => (
              <option key={a.agent_key} value={a.agent_key}>
                {a.display_name}
              </option>
            ))}
          </select>
        </div>
      )}
      {(first.data?.agents ?? [])
        .filter((a) => !agent || a.agent_key === agent)
        .map((a) => (
          <p key={a.agent_key} className="small" data-retrievals={a.agent_key}>
            <b>
              <bdi>{a.display_name}</bdi>
            </b>
            : {t('retrieval.totals', { n: a.retrievals, e: a.excerpts, c: a.confirmed, s: a.sessions })}
          </p>
        ))}
      {rows.map((r) => (
        <details key={r.id} style={{ overflowWrap: 'anywhere' }}>
          <summary>
            <Time v={r.created_at} /> · <bdi>{r.display_name}</bdi> · {t(`channel.${r.channel ?? 'worker'}`)} · {t(`retrieval.${r.operation}`)} ·{' '}
            {t('retrieval.count', { n: r.results.length })}{' '}
            <Badge v={r.confirmed === null ? 'unanswered' : r.confirmed ? 'matched' : 'different'} k="receipt" />
            {r.used.length > 0 && ` · ${t('retrieval.used', { n: r.used.length })}`}
          </summary>
          <Facts
            items={[
              [t('retrieval.session'), <bdi key="s">{r.session_ref}</bdi>],
              [t('agents.version'), <bdi key="v">{r.version_key}</bdi>],
              [t('retrieval.fingerprint'), <bdi key="f">{r.manifest}</bdi>],
              [t('retrieval.receipt'), <bdi key="r">{r.id}</bdi>],
            ]}
          />
          {(r.results as Row[]).map((x) => (
            <blockquote key={x.citation_id} className="quote">
              {r.quotes?.[x.citation_id] ? (
                <p dir="auto" className="pre">
                  {r.quotes[x.citation_id]}
                </p>
              ) : (
                <p className="muted">{t('retrieval.erased')}</p>
              )}
              <footer className="small muted">
                <bdi>{x.code ?? x.title_ar}</bdi> · v{x.version} · <bdi className="num">{`${x.start_off}–${x.end_off}`}</bdi> · <bdi>{x.citation_id}</bdi>
              </footer>
            </blockquote>
          ))}
        </details>
      ))}
      {(older.length ? !end : first.data?.more) && (
        <button
          className="btn"
          onClick={async () => {
            const r = await fetch(`/api/v1/${space}/${path}&before=${encodeURIComponent(rows.at(-1)!.cursor_at)}`, { cache: 'no-store' });
            if (!r.ok) return;
            const j = (await r.json()) as { rows: Row[]; more: boolean };
            setOlder((o) => [...o, ...j.rows]);
            setEnd(!j.more);
          }}
        >
          {t('agents.more')}
        </button>
      )}
    </State>
  );
}
