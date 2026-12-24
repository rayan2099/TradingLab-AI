'use client';
import { stepLink, type DayPath, type Proof, type Step } from '@/lib/day-path';
import { A, Badge, Card, Form, Money, Num, rid, useAct, useApp, useT, type Row } from './core';

export type Path = DayPath & { review: string | null; today: string };
const MARK = { todo: '!', now: '●', wait: '–', done: '✓' };
/** The step a page belongs to, so the strip can show where the reader is. */
const PAGE: Record<string, Step> = { desk: 'follow', sessions: 'review' };

/** The same five steps on every page: what is done, what needs the owner, and the way to the next one. */
export function DayStrip({ page }: { page: string }) {
  const { shell } = useApp();
  const { t } = useT();
  const path = shell?.path as Path | undefined;
  if (!path) return <div className="day-strip" />; // keeps its place, so the page does not jump when the steps arrive
  return (
    <nav className="day-strip" aria-label={t('day.path')} data-testid="day-strip">
      <ol>
        {path.steps.map((s) => (
          <li key={s.key} className={`${s.state} ${s.key === path.current ? 'cur' : ''}`} data-step={s.key} data-state={s.state}>
            <A to={`overview#${s.key}`} aria-current={PAGE[page] === s.key ? 'step' : undefined}>
              <span className="mark" aria-hidden>
                {MARK[s.state]}
              </span>
              <span className="name">{t(`day.${s.key}`)}</span>
              <span className="sr">{t(`step_state.${s.state}`)}</span>
            </A>
          </li>
        ))}
      </ol>
      {page === 'desk' && path.current === 'follow' ? (
        <span className="small muted">{t('day.here')}</span>
      ) : path.current ? (
        <A to={stepLink(path.current, path.review)} className="btn main" data-testid="next-step">
          {t('day.next_step', { step: t(`day.${path.current}`) })}
        </A>
      ) : (
        <span className="small muted">{t(path.closed ? 'day.all_done' : 'day.waiting')}</span>
      )}
    </nav>
  );
}

const plus = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const useTomorrow = () => {
  const { shell } = useApp();
  return plus((shell?.path as Path | undefined)?.today ?? new Date().toISOString().slice(0, 10), 1);
};

/** What the owner promised to look at again. It stays until it is finished, and says how late it is. */
export function FollowUp({ f, today }: { f: Row; today: string }) {
  const { t } = useT();
  const { act, busy } = useAct();
  return (
    <li className={`note ${f.late > 0 ? 'warn' : ''}`} data-follow={f.id}>
      <p dir="auto" className="strong">
        {f.body}
      </p>
      <p className="row small muted">
        <span>{f.late > 0 ? t('day.late', { n: f.late }) : f.due === today ? t('day.due_today') : <bdi>{f.due}</bdi>}</span>
        {f.run_id && (
          <A to={`sessions/${f.run_id}`}>
            {t(`market.${f.exchange_id}`)} <bdi>{f.session_date}</bdi>
          </A>
        )}
      </p>
      <details>
        <summary>{t('day.finish')}</summary>
        <Form
          fields={[{ k: 'outcome', label: 'day.outcome', req: false, full: true }]}
          submit="day.done"
          onSubmit={(v) => act('follow.done', { ...v, id: f.id })}
        />
      </details>
      {f.due <= today && (
        <button className="btn" disabled={busy} onClick={() => act('follow.move', { id: f.id, due: plus(today, 1) })}>
          {t('day.tomorrow')}
        </button>
      )}
    </li>
  );
}

const TONES = { none: 'off', early: 'warn', failing: 'bad', met: 'good' } as const;
/** Whether the owner's own success criteria are met, from live-market paper trades alone. */
export function Road({ goal, full }: { goal: Row; full?: boolean }) {
  const { t } = useT();
  const value = (c: Proof) => {
    if (c.value == null) return null;
    const p = { value: Math.round(c.value * 100) / 100, target: c.target };
    if (c.key === 'sample') return t(c.target == null ? 'road.count' : 'road.of', p);
    if (c.target == null) return <Num v={c.value} suffix="%" />;
    return t(c.key === 'net' ? 'road.at_least' : 'road.at_most', p);
  };
  return (
    <Card title={t('road.title')} extra={full ? null : <A to="measure">{t('road.details')}</A>}>
      <p className="small muted">{t('road.sub')}</p>
      {!goal.markets.length && <p>{t('road.empty')}</p>}
      <div className={full ? 'two' : 'stack lg'}>
        {goal.markets.map((m: Row) => (
          <section key={m.exchange_id} className="stack" data-road={m.exchange_id}>
            <div className="head">
              <h3>{t(`market.${m.exchange_id}`)}</h3>
              <span className={`badge ${TONES[m.verdict as keyof typeof TONES]}`} data-verdict={m.verdict}>
                {t(`road.${m.verdict}`)}
              </span>
            </div>
            <ul className="proofs">
              {m.checks
                .filter((c: Proof) => full || c.key === 'sample')
                .map((c: Proof) => (
                  <li key={c.key} className={c.state}>
                    <span className="mark" aria-hidden>
                      {c.state === 'met' ? '✓' : c.state === 'early' ? '…' : '○'}
                    </span>
                    <span>
                      {t(`road.${c.key}`)}
                      <span className="sr"> {t(`proof_state.${c.state}`)}</span>
                      {value(c) && <span className="small muted block">{value(c)}</span>}
                    </span>
                  </li>
                ))}
            </ul>
            {m.verdict === 'met' && <p className="note">{t('road.met_note')}</p>}
            {full && m.practice && (
              <p className="small muted">
                {t('road.practice', { n: m.practice.trades })} <Money v={m.practice.net} cur={m.currency} sign />
              </p>
            )}
          </section>
        ))}
      </div>
      <p className="small muted">
        <A to="measure">{t('road.prep', { done: goal.done, all: goal.all })}</A>
      </p>
    </Card>
  );
}

/** What happened in a finished session, what stands out, and the owner's conclusion. */
export function ReviewCard({ d }: { d: Row }) {
  const { t, reason } = useT();
  const { act } = useAct();
  const tomorrow = useTomorrow();
  const { session: s, review, trades } = d;
  const rep = s.report ?? {};
  const refused = (rep.not_taken ?? []).filter((x: Row) => x.r > 0).length;
  const hints = [
    rep.incidents > 0 && t('day.h_incidents', { n: rep.incidents }),
    rep.missed_steps > 0 && t('day.h_missed', { n: rep.missed_steps }),
    refused > 0 && t('day.h_refused', { n: refused }),
  ].filter((x) => typeof x === 'string');
  const reviewed = review && review.followed !== 'skipped';
  const form = (
    <Form
      fields={[
        {
          k: 'followed',
          type: 'select',
          label: 'day.followed_q',
          def: reviewed ? review.followed : '',
          options: [['', t('day.choose')], ...(['yes', 'partly', 'no'] as const).map((k): [string, string] => [k, t(`followed.${k}`)])],
        },
        { k: 'note', type: 'area', label: 'day.note', req: false, def: review?.note ?? '' },
        { k: 'follow_up', label: 'day.follow_up', req: false },
        { k: 'due', type: 'date', label: 'day.due', def: tomorrow },
      ]}
      submit="day.save"
      onSubmit={(v) => act('review.save', { ...v, run_id: s.id })}
    />
  );
  return (
    <Card id="review" title={t('day.review_title')} extra={<Badge v={review?.followed ?? 'open'} k="followed" />} className="hot">
      {trades.length ? (
        <ul className="stack">
          {trades.map((x: Row) => (
            <li key={x.id} className="row">
              <A to={`opportunities/${x.opportunity_id}`}>
                <bdi>{x.symbol}</bdi>
              </A>
              <Money v={x.net} cur={s.currency} sign />
              <span className="muted small">{reason(`exit_short.${x.exit_reason}`)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>{t('day.no_trades')}</p>
      )}
      <ul className="stack">
        {hints.map((h) => (
          <li key={h} className="note warn">
            {h}
          </li>
        ))}
        {!hints.length && <li className="note">{t('day.h_none')}</li>}
      </ul>
      {reviewed ? (
        <>
          {review.note && (
            <p>
              <b>{t('day.your_note')}:</b> <span dir="auto">{review.note}</span>
            </p>
          )}
          <details>
            <summary>{t('day.edit')}</summary>
            {form}
          </details>
        </>
      ) : (
        <>
          <p className="small muted">{t('day.review_how')}</p>
          {form}
        </>
      )}
    </Card>
  );
}

export const practise = (act: ReturnType<typeof useAct>['act'], market: string, date: string) =>
  act('session.start', { exchange_id: market, date, speed: 1800, requestId: rid() });
