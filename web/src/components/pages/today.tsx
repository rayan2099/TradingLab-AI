'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { stepLink, type Step } from '@/lib/day-path';
import { A, Badge, Card, Fold, Form, PageHead, State, Time, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { FollowUp, Road, practise, useTomorrow } from '../day';
import { Plain } from '../table';
import { Clocks } from './desk-day';
import { Alerts, SandboxStart } from './overview';

/** The first day of the scripted sandbox sessions that a new workspace practises on. */
const FIRST_PRACTICE = '2026-11-17';

/** The one page to open every day: five steps in a fixed order, what is still open, and the distance to the goal. */
export function TodayPage() {
  const { t } = useT();
  const { shell } = useApp();
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const r = useApi(`today?tz=${encodeURIComponent(tz)}`, 4000);
  const d = r.data;
  const [picked, setPicked] = useState<Step | 'none' | null>(null);
  useEffect(() => {
    const read = () => setPicked((window.location.hash.slice(1) || null) as Step | null);
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  const tomorrow = useTomorrow();
  const { act } = useAct();
  const open = picked ?? d?.current;
  // the due ones move into step five while it is open, so nothing is shown twice
  const openUps = (d?.follow ?? []).filter((f: Row) => !f.done_at && !(open === 'improve' && f.due <= d!.today));
  const finished = (d?.follow ?? []).filter((f: Row) => f.done_at);
  const body: Record<Step, (d: Row) => ReactNode> = {
    check: (x) => <Check d={x} />,
    prepare: (x) => <Prepare d={x} />,
    follow: (x) => <Follow d={x} />,
    review: (x) => <Review d={x} />,
    improve: (x) => <Improve d={x} />,
  };
  return (
    <>
      <PageHead title={t('nav.overview')} sub={t('day.sub')}>
        {shell && <Time v={shell.now} zone tz={tz} />}
      </PageHead>
      <State of={r}>
        {d && (
          <>
            {!d.current && (
              <div className="note" role="status">
                <b>{t(d.closed ? 'day.all_done' : 'day.waiting')}</b>
                <p>{t(d.closed ? 'day.closed_text' : 'day.waiting_text')}</p>
              </div>
            )}
            <div className="wide">
              <ol className="day-steps">
                {d.steps.map((s: { key: Step; state: string; n: number }, i: number) => (
                  <li key={s.key} id={s.key} className={`card ${s.state} ${s.key === d.current ? 'cur' : ''}`} data-day={s.key} data-state={s.state}>
                    <h2>
                      <button aria-expanded={open === s.key} onClick={() => setPicked(open === s.key ? 'none' : s.key)}>
                        <span className="mark" aria-hidden>
                          {s.state === 'done' ? '✓' : i + 1}
                        </span>
                        <span>
                          {t(`day.${s.key}`)}
                          {s.key === d.current && <small>{t('day.step_of', { n: i + 1 })}</small>}
                        </span>
                        <span className={`badge ${{ todo: 'warn', now: 'info', wait: 'off', done: 'good' }[s.state]}`}>
                          {t(`step_state.${s.state}`)}
                          {s.n > 0 && s.state === 'todo' && <bdi> {s.n}</bdi>}
                        </span>
                      </button>
                    </h2>
                    {open === s.key && (
                      <div className="stack">
                        <p className="muted">{t(`day.${s.key}_text`)}</p>
                        {body[s.key](d)}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              <div className="stack lg">
                <Card title={t('day.follow_ups')}>
                  {openUps.length ? (
                    <ul className="stack">
                      {openUps.map((f: Row) => (
                        <FollowUp key={f.id} f={f} today={d.today} />
                      ))}
                    </ul>
                  ) : (
                    <p className="muted">{t('day.follow_empty')}</p>
                  )}
                  {finished.length > 0 && (
                    <details>
                      <summary>{t('day.finished')}</summary>
                      <ul className="stack">
                        {finished.map((f: Row) => (
                          <li key={f.id} className="small" dir="auto">
                            ✓ {f.body}
                            {f.outcome && <span className="muted block">{f.outcome}</span>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                  <Fold k="day.add" lazy>
                    <Form
                      fields={[
                        { k: 'body', label: 'day.body', full: true },
                        { k: 'due', type: 'date', label: 'day.due', def: tomorrow },
                      ]}
                      submit="day.add"
                      onSubmit={(v) => act('follow.add', v)}
                    />
                  </Fold>
                </Card>
                <Road goal={d.goal} />
              </div>
            </div>
            <Card title={t('day.recent')} extra={<A to="opportunities?tab=sessions">{t('ui.all')}</A>}>
              <Plain
                rows={[...d.days]
                  .sort((a: Row, b: Row) => (a.session_date < b.session_date ? 1 : -1))
                  .map((x: Row) => ({ ...x, followed: x.followed ?? 'open' }))}
                link={(x) => `sessions/${x.id}`}
                cols={[
                  { k: 'session_date', as: 'day' },
                  { k: 'exchange_id', as: 'market', label: 'col.market' },
                  { k: 'mode', as: 'code:mode' },
                  { k: 'trades', as: 'num:0' },
                  { k: 'net', as: 'money:sign' },
                  { k: 'followed', as: 'badge:followed' },
                ]}
                empty="sessions"
              />
            </Card>
          </>
        )}
      </State>
    </>
  );
}

function Check({ d }: { d: Row }) {
  const { shell } = useApp();
  const { t, reason } = useT();
  const { act, busy } = useAct();
  if (!d.facts.problems) return <p>{t('day.check_ok')}</p>;
  return (
    <>
      {shell && !shell.worker?.alive && <p className="note bad">{t('day.worker_down')}</p>}
      {shell?.kills.length > 0 && (
        <p className="note bad">
          <A to="portfolio?tab=risk">{t('day.kill')}</A>
        </p>
      )}
      {d.connections.map((c: Row) => (
        <p key={c.id} className="note bad">
          <A to={`markets/${c.id}`}>{t('day.feed_down', { name: c.name })}</A>
        </p>
      ))}
      {d.tasks.map((x: Row) => (
        <p key={x.id} className="note warn">
          <Badge v={x.status} k="status" /> <A to={`agent/${x.id}`}>{x.title || t(`kind.${x.kind}`)}</A>
          {x.block_code && <span className="small block">{reason(x.block_code, {}, 'block')}</span>}
        </p>
      ))}
      {d.alerts.length > 0 && (
        <>
          <Alerts rows={d.alerts} />
          <div className="row">
            <button className="btn main" disabled={busy} onClick={() => act('alert.read', {}, 'ui.marked')}>
              {t('day.read_all')}
            </button>
            {d.alerts[0].total > d.alerts.length && <A to="agent?tab=alerts">{t('day.more', { n: d.alerts[0].total })}</A>}
          </div>
        </>
      )}
    </>
  );
}

function Prepare({ d }: { d: Row }) {
  const { shell, space } = useApp();
  const { t, pick } = useT();
  const { act, busy } = useAct();
  const demo = space === 'sandbox';
  const working = shell?.task && ['queued', 'running'].includes(shell.task.status);
  const items: [string, boolean, string][] = [
    ['day.has_feed', d.setup.feed, 'settings/connections?add=1'],
    ['day.has_strategy', d.setup.strategy, 'strategies'],
    ['day.has_limits', d.setup.limits, 'portfolio?tab=risk'],
  ];
  const feeds = async () => {
    await act('connection.add', { provider_key: 'synthetic_alpha', name: 'Alpha Feed', requestId: rid() });
  };
  return (
    <>
      {d.facts.setup > 0 && (
        <ul className="proofs">
          {items.map(([k, ok, link]) => (
            <li key={k} className={ok ? 'met' : 'unmet'}>
              <span className="mark" aria-hidden>
                {ok ? '✓' : '○'}
              </span>
              <span>
                {t(k)} {!ok && !demo && <A to={link}>{t(link.endsWith('add=1') ? 'start.connect' : 'day.set_up')}</A>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {!demo && !d.setup.strategy && (
        <div className="row">
          <A to="library?tab=sources&add=1" className="btn main">
            {t('start.source')}
          </A>
          <Link href="/sandbox/overview" className="btn">
            {t('start.sandbox')}
          </Link>
        </div>
      )}
      {working && <p className="note">{t('day.working')}</p>}
      {demo && d.facts.setup > 0 && !working && (
        <div className="row">
          {!d.setup.strategy || !d.setup.limits ? (
            <SandboxStart />
          ) : (
            <button className="btn main" disabled={busy} onClick={feeds}>
              {t('day.demo_feed')}
            </button>
          )}
        </div>
      )}
      {d.facts.setup === 0 && (
        <ul className="stack">
          {d.markets.map((m: Row) => (
            <li key={m.id} className="row">
              <b>{pick(m, 'name')}</b>
              {m.scheduled ? (
                <span>
                  {t('day.auto_on')} {m.next_run_at && <Time v={m.next_run_at} tz={m.tz} zone />}
                </span>
              ) : m.synthetic ? (
                <button
                  className="btn main"
                  disabled={busy || working || d.live.some((x: Row) => x.exchange_id === m.id)}
                  onClick={() => practise(act, m.id, m.next_date ?? FIRST_PRACTICE)}
                >
                  {t('day.practise')} <bdi>{m.next_date ?? FIRST_PRACTICE}</bdi>
                </button>
              ) : (
                <>
                  <span className="muted">{t('day.auto_off')}</span>
                  <A to="agent?tab=schedule" className="btn main">
                    {t('day.schedule')}
                  </A>
                  <A to="opportunities?tab=sessions">{t('day.pick_day')}</A>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      {demo && <p className="small muted">{t('day.practice_note')}</p>}
    </>
  );
}

function Follow({ d }: { d: Row }) {
  const { t, pick } = useT();
  return (
    <>
      {d.live.map((x: Row) => (
        <div key={x.id} className="row">
          <span>{t('day.live_line', { market: pick(x, 'name'), phase: t(`phase.${x.phase}`), open: x.open })}</span>
          <A to={`desk?market=${x.exchange_id}&run=${x.id}`} className="btn main">
            {t('day.open_desk')}
          </A>
        </div>
      ))}
      {!d.live.length && (
        <>
          <p>
            {t(d.facts.unreviewed || d.facts.reviewed_today ? 'day.follow_done' : 'day.follow_wait')} <A to="desk">{t('day.open_desk')}</A>
          </p>
          <Clocks />
        </>
      )}
    </>
  );
}

function Review({ d }: { d: Row }) {
  const { t, pick } = useT();
  const { act, busy } = useAct();
  const rows = d.days.filter((x: Row) => !x.followed).sort((a: Row, b: Row) => (a.session_date < b.session_date ? -1 : 1));
  const markets = new Set(rows.map((x: Row) => x.exchange_id)).size;
  if (!rows.length) return <p>{t('day.review_none')}</p>;
  return (
    <>
      <ul className="stack">
        {rows.slice(0, 5).map((x: Row) => (
          <li key={x.id} className="row">
            <b>{pick(x, 'name')}</b> <bdi>{x.session_date}</bdi>
            <A to={stepLink('review', x.id)} className="btn main">
              {t('day.review_go')}
            </A>
          </li>
        ))}
      </ul>
      {d.facts.unreviewed > markets && (
        <div>
          <button className="btn" disabled={busy} onClick={() => act('review.skip')}>
            {t('day.skip')}
          </button>
        </div>
      )}
    </>
  );
}

function Improve({ d }: { d: Row }) {
  const { t } = useT();
  const due = d.follow.filter((f: Row) => !f.done_at && f.due <= d.today);
  return (
    <>
      {due.length > 0 && (
        <ul className="stack">
          {due.map((f: Row) => (
            <FollowUp key={f.id} f={f} today={d.today} />
          ))}
        </ul>
      )}
      {d.next_gate && (
        <p>
          {t('day.next_gate')}{' '}
          <A to={d.next_gate.link} className="strong">
            {t(`gate.${d.next_gate.key}`)}
          </A>
        </p>
      )}
      <A to="measure">{t('nav.measure')}</A>
    </>
  );
}
