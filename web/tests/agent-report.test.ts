import { describe, expect, it } from 'vitest';
import { cell, comparable, matching } from '../agent-report/report.js';

const g = (agent: string, conditions: string, complete = true) => ({ agent, version: 'v', conditions, complete });

describe('agents report', () => {
  it('matches only complete versions under identical conditions', () => {
    const all = [g('a', 'x'), g('b', 'x'), g('c', 'y'), g('d', 'x', false), g('', 'x')];
    expect(matching(all).map((x: { agent: string }) => x.agent)).toEqual(['a', 'b']);
    expect(comparable([all[0], all[1]])).toBe(true);
    for (const pair of [[all[0]], [all[0], all[2]], [all[0], all[3]], [all[0], all[4]]]) expect(comparable(pair)).toBe(false);
  });
  it('writes CSV cells that a spreadsheet cannot run', () => {
    expect([cell('=1+1'), cell('a"b'), cell(-12.5), cell(null), cell('@x')]).toEqual([`"'=1+1"`, '"a""b"', '"-12.5"', '""', `"'@x"`]);
  });
});
