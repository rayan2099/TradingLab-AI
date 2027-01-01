/** Where a test on delayed prices is started, followed and read. */
export const TEST_PAGE = 'trade?market=XSAU';
export const DESK_PAGE = 'desk?market=XSAU';
/** The five steps of the owner's day, always in this order. Shared by the server and the pages. */
export const STEPS = ['check', 'prepare', 'follow', 'review', 'improve'] as const;
export type Step = (typeof STEPS)[number];
/** todo: the owner has something to do. now: a session is running. wait: nothing to do yet. done: finished for today. */
export type StepState = 'todo' | 'now' | 'wait' | 'done';
export type DayFacts = {
  /** problems that can stop a session or hide a result */
  problems: number;
  /** things a first session cannot run without */
  setup: number;
  live: number;
  scheduled: number;
  /** finished sessions without a conclusion, whatever day they are from */
  unreviewed: number;
  reviewed_today: number;
  /** tests on delayed prices that ended today; they need no conclusion and prove nothing */
  tested: number;
  /** follow-ups due today or earlier */
  due: number;
};
export type DayPath = { steps: { key: Step; state: StepState; n: number }[]; current: Step | null; closed: boolean };

export function dayPath(f: DayFacts): DayPath {
  const ran = f.unreviewed > 0 || f.reviewed_today > 0;
  const state: Record<Step, [StepState, number]> = {
    check: [f.problems ? 'todo' : 'done', f.problems],
    prepare: [f.setup || !(f.live || f.scheduled || ran || f.tested) ? 'todo' : 'done', f.setup],
    follow: [f.live ? 'now' : ran || f.tested ? 'done' : 'wait', f.live],
    review: [f.unreviewed ? 'todo' : f.reviewed_today ? 'done' : 'wait', f.unreviewed],
    improve: [f.due ? 'todo' : ran && !f.unreviewed ? 'done' : 'wait', f.due],
  };
  const steps = STEPS.map((key) => ({ key, state: state[key][0], n: state[key][1] }));
  return { steps, current: steps.find((s) => s.state === 'todo' || s.state === 'now')?.key ?? null, closed: steps.every((s) => s.state === 'done') };
}

/** The page on which a step is done. `review` is the oldest finished session still without a conclusion; `test`: only a price test is running. */
export const stepLink = (step: Step, review?: string | null, test?: boolean) =>
  step === 'follow'
    ? test
      ? TEST_PAGE
      : 'desk'
    : step === 'prepare'
      ? 'trade'
      : step === 'review' && review
        ? `sessions/${review}#review`
        : `overview#${step}`;

/** What the paper record must show before the word profitable is used. Only trades of live-monitored sessions count. */
export type Target = { min_trades: number; min_net_return_pct: number; max_drawdown_pct: number };
export type Forward = { trades: number; net: number; capital: number; max_drawdown_pct: number | null };
export type Proof = { key: 'target' | 'final' | 'sample' | 'net' | 'drawdown'; state: 'met' | 'early' | 'unmet'; value: number | null; target: number | null };
export function proof(target: Target | null, final: boolean, f: Forward | null): { checks: Proof[]; verdict: 'none' | 'early' | 'failing' | 'met' } {
  const n = f?.trades ?? 0;
  const back = f && f.capital ? (f.net / f.capital) * 100 : null;
  const enough = !!target && n >= target.min_trades;
  // before the sample is large enough a good or bad figure proves nothing, so it is only 'early'
  const judge = (ok: boolean) => (!enough ? 'early' : ok ? 'met' : 'unmet');
  const checks: Proof[] = [
    { key: 'target', state: target ? 'met' : 'unmet', value: null, target: null },
    { key: 'final', state: final ? 'met' : 'unmet', value: null, target: null },
    { key: 'sample', state: enough ? 'met' : 'unmet', value: n, target: target?.min_trades ?? null },
    {
      key: 'net',
      state: judge(back != null && f!.net > 0 && back >= (target?.min_net_return_pct ?? 0)),
      value: back,
      target: target?.min_net_return_pct ?? null,
    },
    {
      key: 'drawdown',
      state: judge((f?.max_drawdown_pct ?? 0) <= (target?.max_drawdown_pct ?? 0)),
      value: f?.max_drawdown_pct ?? null,
      target: target?.max_drawdown_pct ?? null,
    },
  ];
  const figures = checks.slice(3);
  return {
    checks,
    verdict: checks.every((c) => c.state === 'met') ? 'met' : enough && figures.some((c) => c.state === 'unmet') ? 'failing' : n ? 'early' : 'none',
  };
}
