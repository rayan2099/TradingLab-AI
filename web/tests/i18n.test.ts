import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FIX } from '../src/i18n/connect';
import { dictionaries, reasonText, translate } from '../src/i18n';

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]));
const read = (dir: string, ext: RegExp) =>
  files(dir)
    .filter((f) => ext.test(f))
    .map((f) => readFileSync(f, 'utf8'))
    .join('\n');
const all = (re: RegExp, s: string) => [...new Set([...s.matchAll(re)].map((m) => m[1]))];
const known = (key: string) => translate('ar', key, {}, null) !== null && translate('en', key, {}, null) !== null;

const screens = read('src/components', /\.tsx$/).replace(/act\(\s*'[a-z._]+'/g, 'act(');
const server = read('src/lib', /\.ts$/) + read('src/app', /\.tsx?$/);
const worker = read('../worker/tradinglab', /\.py$/);
const sql = read('../supabase/migrations', /\.sql$/);

describe('dictionary', () => {
  it('has the same keys and placeholders in both languages', () => {
    expect(Object.keys(dictionaries.en)).toEqual(Object.keys(dictionaries.ar));
    const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();
    for (const [k, ar] of Object.entries(dictionaries.ar)) {
      expect(ar.trim(), k).not.toBe('');
      expect(holes(dictionaries.en[k]), k).toEqual(holes(ar));
    }
  });
  it('names every key written in the screens', () => {
    const quoted = all(/['"]([a-z_]+\.[a-z][A-Za-z0-9_]*)['"]/g, screens).filter((k) => !known(`kind.${k}`) && k !== 'agent.state'); // task kinds and badge groups are not keys
    const blocks = [...all(/<Empty k="([a-z_]+)"/g, screens), ...all(/empty="([a-z_]+)"/g, screens), ...all(/<List\s[^>]*?name="([a-z_]+)"/g, screens)].map(
      (k) => `empty.${k}`,
    );
    expect([...quoted, ...blocks].filter((k) => !known(k))).toEqual([]);
  });
  it('names every table column, form field and filter', () => {
    const cols = [...screens.matchAll(/\{\s*k: '([a-zA-Z_]+)'([^}]*)/g)].filter((m) => !m[2].includes('label:')).map((m) => m[1]);
    expect(cols.length).toBeGreaterThan(80);
    expect([...new Set(cols)].filter((k) => !known(`col.${k}`) && !known(`field.${k}`))).toEqual([]);
  });
  it('names every tab and filter option', () => {
    const bad: string[] = [];
    for (const [, tabs, dict] of screens.matchAll(/<Tabs\s+tabs=\{\[([^\]]+)\]\}\s+dict="([a-z_]+)"/g))
      for (const t of all(/'([a-z_]+)'/g, tabs)) if (!known(`${dict}.${t}`)) bad.push(`${dict}.${t}`);
    for (const [, opts, dict] of screens.matchAll(/opts: \[([^\]]+)\], dict: '([a-z_]+)'/g))
      for (const t of all(/'([a-z_]+)'/g, opts)) if (!known(`${dict}.${t}`)) bad.push(`${dict}.${t}`);
    expect(bad).toEqual([]);
  });
});

describe('stored codes', () => {
  it('names every error the server or database can return', () => {
    const codes = all(/(?:ApiError\(\d+, |\[\d+, )'([a-z_]+\.[a-z_]+)'/g, server);
    expect(codes.length).toBeGreaterThan(25);
    expect(codes.filter((c) => !known(`error.${c}`))).toEqual([]);
  });
  it('names every action in the log', () => {
    const names = all(/^\s*'([a-z]+\.[a-z]+)': act\(/gm, server);
    expect(names.length).toBeGreaterThan(40);
    expect(names.filter((c) => !known(`action.${c}`))).toEqual([]);
  });
  it('names every code the worker writes', () => {
    const errors = all(/(?:Refused|Blocked)\("([a-z_.]+)"/g, worker);
    const reasons = [...all(/"((?:risk|data|evidence)\.[a-z_]+)"/g, worker), ...all(/Missing\("([a-z]+)"\)/g, worker).map((x) => `data.${x}`)];
    const alerts = all(/alert\((?:self\.)?c, [^"]*"(?:info|warning|critical)", "([a-z_]+)"/g, worker);
    const events = all(/log\(c, t, "([a-z_]+)"/g, worker);
    const steps = [...worker.matchAll(/self\.move\([^,]+, "([a-z_]+)", (?:"([a-z_.]+)"|[^,]+), t, "([a-z_]+)"/g)];
    const kinds = all(/"([a-z]+\.[a-z]+)": h_/g, worker);
    expect([errors.length > 12, reasons.length > 18, alerts.length > 7, events.length > 4, steps.length > 5, kinds.length > 9]).toEqual(Array(6).fill(true));
    expect(errors.filter((c) => !known(`error.${c}`))).toEqual([]);
    expect(reasons.filter((c) => c !== 'risk.ok' && !known(`reason.${c}`))).toEqual([]);
    expect(alerts.filter((c) => !known(`alert.${c}`))).toEqual([]);
    expect(events.filter((c) => !known(`event.${c}`))).toEqual([]);
    expect(kinds.filter((c) => !known(`kind.${c}`))).toEqual([]);
    for (const [, state, why, next] of steps)
      expect([state, why, next, known(`state.${state}`), !why || why.endsWith('.') || known(`reason.${why}`), known(`next.${next}`)]).toEqual([
        state,
        why,
        next,
        true,
        true,
        true,
      ]);
  });
  it('names every reason, test and failure of an agent', () => {
    const reasons = all(/"((?:agent|compare|knowledge)\.[a-z_]+)"/g, worker.replaceAll(/"agent\.(assess|session|resume|compare|study|library)"/g, ''));
    const failed = all(/(?:yield |return \[)"([a-z_]+)"/g, read('../worker/tradinglab', /capabilities\.py$/));
    expect([reasons.length > 20, failed.length > 24]).toEqual([true, true]);
    expect(reasons.filter((c) => !known(`reason.${c}`))).toEqual([]);
    expect([...failed, 'support_wrong', 'contradiction_missed', 'missing_not_stated'].filter((c) => !known(`cap_fail.${c}`))).toEqual([]);
    const misread = all(/append\("([a-z_]+)"\)/g, read('../worker/tradinglab', /library_test\.py$/));
    expect([misread.length, misread.filter((c) => !known(`ltest_fail.${c}`))]).toEqual([6, []]);
    expect(['learn', 'observe', 'reason', 'discover', 'verify'].filter((c) => !known(`capability.${c}`))).toEqual([]);
  });
  it('explains every connection outcome and gives one next step', () => {
    const codes = [
      ...all(/(?:ConnectError|VaultError)\("([a-z0-9_.]+)"/g, worker),
      ...all(/"((?:model|feed|paper|mcp|api)\.[a-z0-9_]+)"/g, read('../worker/tradinglab', /connect\.py$/)),
    ];
    expect(codes.length).toBeGreaterThan(40);
    expect(codes.filter((c) => !known(`conn_error.${c}`))).toEqual([]);
    expect(Object.entries(FIX).filter(([why, fix]) => !known(`conn_error.${why}`) || !known(`conn_fix.${fix}`))).toEqual([]);
    expect([...all(/note\(c, conn, "([a-z_]+)"/g, worker), 'denied', 'cancelled'].filter((c) => !known(`conn_result.${c}`))).toEqual([]);
    expect(all(/&& '([a-z_0-9]+)'/g, read('src/lib', /connect\.ts$/)).filter((c) => !known(`ready_why.${c}`))).toEqual([]);
    expect(all(/'([a-z_]+)'/g, /readiness in \(([^)]*)\)/.exec(sql)![1]).filter((c) => !known(`conn.${c}`))).toEqual([]);
  });
  it('names every value the database allows', () => {
    const allowed = (table: string, column: string) => {
      const t = sql.slice(sql.indexOf(`create table tl.${table} (`));
      return all(/'([a-z_0-9]+)'/g, new RegExp(`${column} in \\(([^)]*)\\)`).exec(t)![1]);
    };
    const pairs: [string, string, string][] = [
      ['tasks', 'status', 'status'],
      ['sources', 'rights', 'rights'],
      ['sources', 'speaker', 'speaker'],
      ['sources', 'availability', 'availability'],
      ['knowledge_items', 'kind', 'library_tab'],
      ['knowledge_versions', 'author_kind', 'author'],
      ['reviews', 'verdict', 'review'],
      ['connections', 'status', 'conn'],
      ['incidents', 'kind', 'incident'],
      ['strategies', 'kind', 'strategy_kind'],
      ['strategy_stages', 'stage', 'stage'],
      ['session_runs', 'phase', 'phase'],
      ['watch_items', 'state', 'watch'],
      ['opportunities', 'state', 'state'],
      ['decisions', 'verdict', 'verdict'],
      ['decisions', 'track', 'track'],
      ['findings', 'category', 'category'],
      ['findings', 'status', 'finding'],
      ['orders', 'status', 'order'],
      ['ledger', 'kind', 'ledger'],
      ['alerts', 'severity', 'severity'],
      ['experiments', 'split', 'split'],
      ['experiments', 'kind', 'exp_kind'],
    ];
    expect(
      pairs.flatMap(([t, c, d]) =>
        allowed(t, c)
          .filter((v) => !known(`${d}.${v}`))
          .map((v) => `${d}.${v}`),
      ),
    ).toEqual([]);
  });
  it('translates codes nested inside a reason and never shows a raw key', () => {
    expect(reasonText('ar', 'condition_failed', { condition: 'volume_ratio_min' })).toBe('لم يتحقق شرط: حجم أعلى من المتوسط');
    expect(reasonText('en', 'order_refused', { symbol: 'NOOR', reason: 'risk.kill_switch' }, 'alert')).toBe(
      'The NOOR order was refused: The emergency stop is on',
    );
    expect(reasonText('en', 'not_a_code')).toBe('—');
    expect(reasonText('en', 'internal:KeyError')).toContain('internal error');
  });
});
