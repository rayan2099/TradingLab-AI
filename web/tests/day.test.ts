import { describe, expect, it } from 'vitest';
import { dayPath, proof, stepLink, type DayFacts } from '../src/lib/day-path';

const calm: DayFacts = { problems: 0, setup: 0, live: 0, scheduled: 0, unreviewed: 0, reviewed_today: 0, tested: 0, due: 0 };
const at = (f: Partial<DayFacts>) => {
  const p = dayPath({ ...calm, ...f });
  return { current: p.current, closed: p.closed, states: p.steps.map((s) => s.state).join(' ') };
};

describe('the five steps of the day', () => {
  it('walks from an empty workspace to a finished day', () => {
    expect(at({ problems: 2, setup: 3 })).toEqual({ current: 'check', closed: false, states: 'todo todo wait wait wait' });
    expect(at({ setup: 1 }).current).toBe('prepare');
    expect(at({})).toEqual({ current: 'prepare', closed: false, states: 'done todo wait wait wait' });
    expect(at({ live: 1 })).toEqual({ current: 'follow', closed: false, states: 'done done now wait wait' });
    expect(at({ unreviewed: 1 })).toEqual({ current: 'review', closed: false, states: 'done done done todo wait' });
    expect(at({ reviewed_today: 1, due: 1 }).current).toBe('improve');
    expect(at({ reviewed_today: 1 })).toEqual({ current: null, closed: true, states: 'done done done done done' });
  });
  it('asks for nothing while the next session is only scheduled, and does not call that a finished day', () => {
    expect(at({ scheduled: 1 })).toEqual({ current: null, closed: false, states: 'done done wait wait wait' });
  });
  it('brings an overdue follow-up and an old unreviewed session back on a new day', () => {
    expect(at({ scheduled: 1, due: 1 }).current).toBe('improve');
    expect(at({ scheduled: 1, unreviewed: 3 }).current).toBe('review');
  });
  it('counts a price test as prepared and followed, but never as a reviewed or finished day', () => {
    expect(at({ tested: 1 })).toEqual({ current: null, closed: false, states: 'done done done wait wait' });
    expect(stepLink('follow', null, true)).toBe('trade?market=XSAU');
  });
  it('puts a problem before everything else', () => {
    expect(at({ problems: 1, live: 1, unreviewed: 1, due: 1 }).current).toBe('check');
  });
  it('links each step to the page where it is done', () => {
    expect([stepLink('check'), stepLink('prepare'), stepLink('follow'), stepLink('review'), stepLink('review', 'x')]).toEqual([
      'overview#check',
      'trade',
      'desk',
      'overview#review',
      'sessions/x#review',
    ]);
  });
});

describe('the road to profitability', () => {
  const target = { min_trades: 20, min_net_return_pct: 0, max_drawdown_pct: 10 };
  const paper = { trades: 25, net: 500, capital: 10_000, max_drawdown_pct: 4 };
  const states = (r: ReturnType<typeof proof>) => r.checks.map((c) => c.state).join(' ');
  it('claims nothing without live-market trades', () => {
    expect(proof(target, true, null).verdict).toBe('none');
  });
  it('never judges a small sample, however good it looks', () => {
    const r = proof(target, true, { ...paper, trades: 19 });
    expect([r.verdict, states(r)]).toEqual(['early', 'met met unmet early early']);
  });
  it('needs criteria and the final test as well as good figures', () => {
    expect(proof(null, true, paper).verdict).toBe('early');
    expect(proof(target, false, paper).verdict).toBe('early');
    expect(proof(target, true, paper).verdict).toBe('met');
  });
  it('says so when a large enough sample loses, breaks the drawdown limit or misses the return', () => {
    expect(proof(target, true, { ...paper, net: -1 }).verdict).toBe('failing');
    expect(proof(target, true, { ...paper, net: 0 }).verdict).toBe('failing');
    expect(proof(target, true, { ...paper, max_drawdown_pct: 11 }).verdict).toBe('failing');
    expect(proof({ ...target, min_net_return_pct: 6 }, true, paper).verdict).toBe('failing');
  });
});
