import { translate, type Lang } from '@/i18n';

const HIDDEN = new Set([
  'id',
  'strategy_id',
  'strategy_version_id',
  'run_id',
  'opportunity_id',
  'decision_id',
  'retest_decision_id',
  'case_id',
  'a_id',
  'b_id',
  'capabilities',
  'scope',
  'link',
  'tz',
  'params',
  'stage_params',
  'checkpoint',
]);
const CODES: Record<string, string> = {
  state: 'state',
  status: 'status',
  kind: 'kind',
  review: 'review',
  reason: 'reason',
  stage: 'stage',
  stage_reason: 'reason',
  mode: 'mode',
  rights: 'rights',
  verdict: 'verdict',
  phase: 'phase',
  severity: 'severity',
  next_action: 'next',
  exit_reason: 'reason.exit_short',
  availability: 'availability',
  speaker: 'speaker',
  split: 'split',
  category: 'category',
  action: 'action',
  author_kind: 'author',
  code: 'alert',
  exchange_id: 'market',
  actor: 'actor',
};
const KINDS: Record<string, string> = {
  strategies: 'strategy_kind',
  knowledge: 'library_tab',
  incidents: 'incident',
  ledger: 'ledger',
  experiments: 'exp_kind',
};

/** Column names and codes are translated; numbers are not. */
export function exportCsv(rows: Record<string, unknown>[], lang: Lang, space: string, name = '') {
  const codes: Record<string, string> = { ...CODES, ...(KINDS[name] ? { kind: KINDS[name] } : {}) };
  const cols = Object.keys(rows[0] ?? {}).filter((k) => !HIDDEN.has(k));
  const cell = (k: string, v: unknown) => {
    if (v == null) return '';
    if (v instanceof Date) return v.toISOString();
    if (typeof v === 'boolean') return translate(lang, v ? 'ui.yes' : 'ui.no');
    if (typeof v === 'object') return JSON.stringify(v);
    if (typeof v === 'string' && codes[k]) {
      const s = translate(lang, `${codes[k]}.${v}`, {}, null);
      if (s) return s;
    }
    return String(v);
  };
  // a leading =, +, - or @ would run as a formula in a spreadsheet; numbers are left alone
  const safe = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s).replaceAll('"', '""')}"`;
  const head = [...cols.map((k) => translate(lang, `col.${k}`)), translate(lang, 'col.space')];
  const label = translate(lang, `space.${space}`) + (space === 'sandbox' ? ` (${translate(lang, 'space.synthetic')})` : '');
  return '\uFEFF' + [head, ...rows.map((r) => [...cols.map((k) => cell(k, r[k])), label])].map((r) => r.map(safe).join(',')).join('\r\n');
}
