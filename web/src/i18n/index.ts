import { AGENTS } from './agents';
import { CODES } from './codes';
import { CONNECT } from './connect';
import { DAY } from './day';
import { DESK } from './desk';
import { UI, type Pairs } from './ui';

export type Lang = 'ar' | 'en';
const flat = (i: 0 | 1) => {
  const out: Record<string, string> = {};
  for (const group of [UI, CODES, CONNECT, AGENTS, DESK, DAY] as Pairs[])
    for (const [section, keys] of Object.entries(group)) for (const [k, pair] of Object.entries(keys)) out[`${section}.${k}`] = pair[i];
  return out;
};
export const dictionaries: Record<Lang, Record<string, string>> = { ar: flat(0), en: flat(1) };

// A form field shares its column's name, and a blocked task or an error can carry a risk or data reason.
const PARENT: Record<string, string> = { field: 'col', block: 'error', error: 'reason' };
const find = (lang: Lang, key: string): string | undefined => {
  const s = dictionaries[lang][key];
  if (s !== undefined) return s;
  const dot = key.indexOf('.');
  const up = PARENT[key.slice(0, dot)];
  return up ? find(lang, up + key.slice(dot)) : undefined;
};

/** Fills {name} placeholders and picks a plural form from [one|few|many] by {n} or {trades}. An unknown key never reaches the screen as a raw key. */
export function translate(lang: Lang, key: string, params: Record<string, unknown> = {}, fallback: string | null = '—'): string {
  const s = find(lang, key);
  if (s === undefined) return fallback as string;
  const n = Number(params.n ?? params.trades);
  const form = n === 1 ? 0 : lang === 'ar' && n >= 2 && n <= 10 ? 1 : 2;
  return s
    .replace(/\[(.+?)\|(.+?)(?:\|(.+?))?\]/g, (_, one, few, many) => [one, few, many ?? few][form])
    .replace(/\{(\w+)\}(?: \{(currency)\})?/g, (_, k, cur) => {
      const v = params[k] == null ? '—' : String(params[k]);
      const text = cur ? `${v} ${params[cur] ?? ''}`.trim() : v;
      // A signed or dotted number inside Arabic text would otherwise show its minus sign on the wrong side.
      return lang === 'ar' && /^[-+]?\d/.test(text) ? `\u2066${text}\u2069` : text;
    });
}

/** Text for a coded reason, with the condition inside its parameters translated too. */
export function reasonText(lang: Lang, code: string, params: Record<string, unknown> = {}, prefix = 'reason') {
  const p = { ...params };
  if (typeof p.condition === 'string') p.condition = translate(lang, `cond.${p.condition}`);
  if (typeof p.reason === 'string') p.reason = translate(lang, `reason.${p.reason}`);
  if (typeof p.error === 'string') p.error = translate(lang, `error.${p.error}`, {}, translate(lang, 'error.internal'));
  if (typeof p.kind === 'string') p.kind = translate(lang, `kind.${p.kind}`);
  if (typeof p.exchange === 'string') p.exchange = translate(lang, `market.${p.exchange}`);
  if (prefix === 'reason' && code.startsWith('internal:')) return translate(lang, 'error.internal');
  return translate(lang, `${prefix}.${code}`, p);
}
