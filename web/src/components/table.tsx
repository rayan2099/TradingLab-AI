'use client';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { A, Badge, Day, Empty, Money, Num, State, Time, useApi, useApp, useT, type Row } from './core';

export type Col = { k: string; as?: string; label?: string; cell?: (r: Row) => ReactNode; sort?: boolean };

/** Shows one value by type. `as` is "badge:state", "code:kind", "money", "time", "strategy" and so on. */
export function Cell({ r, c }: { r: Row; c: Col }) {
  const { t, reason, pick, strat } = useT();
  if (c.cell) return <>{c.cell(r)}</>;
  const v = r[c.k];
  const [as, arg] = (c.as ?? 'text').split(':');
  switch (as) {
    case 'badge':
      return <Badge v={v} k={arg} />;
    case 'code':
      return <>{v ? t(`${arg}.${v}`) : '—'}</>;
    case 'reason':
      return <>{reason(v, r.params ?? r.stage_params)}</>;
    case 'money':
      return <Money v={v} cur={r.currency} sign={arg === 'sign'} />;
    case 'num':
      return <Num v={v} d={arg ? Number(arg) : 2} />;
    case 'time':
      return <Time v={v} tz={r.tz} />;
    case 'day':
      return <Day v={v} />;
    case 'strategy':
      return <>{strat(r)}</>;
    case 'pick':
      return <bdi>{pick(r, arg)}</bdi>;
    case 'market':
      return <>{t(`market.${v}`)}</>;
    case 'bool':
      return <>{t(v ? 'ui.yes' : 'ui.no')}</>;
    default:
      return v == null || v === '' ? <span className="muted">—</span> : <bdi>{String(v)}</bdi>;
  }
}
const kind = (c: Col) => (/^(money|num)/.test(c.as ?? '') ? 'n' : c.as === 'reason' || c.k === 'why' || c.k === 'note' ? 'text' : '');

const move = (e: KeyboardEvent<HTMLElement>) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const links = [...e.currentTarget.querySelectorAll<HTMLElement>('tbody tr td:first-child a')];
  const i = links.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  links[i + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
};

export function Plain({
  rows,
  cols,
  link,
  empty = 'rows',
  actions,
}: {
  rows: Row[];
  cols: Col[];
  link?: (r: Row) => string | null;
  empty?: string;
  actions?: (r: Row) => ReactNode;
}) {
  const { t } = useT();
  if (!rows.length) return <Empty k={empty} />;
  return (
    <div className="scroll" onKeyDown={move}>
      <table className="cards" role="table">
        <thead role="rowgroup">
          <tr role="row">
            {cols.map((c) => (
              <th key={c.k + c.as} scope="col" role="columnheader" className={kind(c)}>
                {t(c.label ?? `col.${c.k}`)}
              </th>
            ))}
            {actions && (
              <th scope="col" role="columnheader">
                {t('col.actions')}
              </th>
            )}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map((r, i) => (
            <tr role="row" key={r.id ?? i}>
              {cols.map((c, j) => {
                const to = j === 0 && link?.(r);
                return (
                  <td role="cell" key={c.k + c.as} className={kind(c)} data-label={t(c.label ?? `col.${c.k}`)}>
                    {to ? (
                      <A to={to}>
                        <Cell r={r} c={c} />
                      </A>
                    ) : (
                      <Cell r={r} c={c} />
                    )}
                  </td>
                );
              })}
              {actions && (
                <td role="cell" data-label={t('col.actions')}>
                  {actions(r)}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export type Filter = { k: string; opts: string[]; dict: string };
/** Server-backed list. Search, filters, sort and page live in the address, so Back restores them. */
export function List({
  name,
  cols,
  link,
  filters = [],
  fixed = {},
  search,
  empty,
  actions,
  every = 5000,
  accept = [],
}: {
  name: string;
  cols: Col[];
  link?: (r: Row) => string | null;
  filters?: Filter[];
  fixed?: Record<string, string>;
  search?: boolean;
  empty?: string;
  actions?: (r: Row) => ReactNode;
  every?: number;
  accept?: string[];
}) {
  const { t, lang } = useT();
  const { space } = useApp();
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const qs = new URLSearchParams(fixed);
  for (const k of [...filters.map((f) => f.k), ...accept, 'market', 'platform', 'q', 'sort', 'dir', 'page'])
    if (sp.get(k) && !(k in fixed)) qs.set(k, sp.get(k)!);
  const r = useApi<{ rows: Row[]; total: number }>(`list/${name}?${qs}`, every);
  const set = (ch: Record<string, string>) => {
    const n = new URLSearchParams(sp);
    if (!('page' in ch)) n.delete('page');
    for (const [k, v] of Object.entries(ch))
      if (v) n.set(k, v);
      else n.delete(k);
    router.replace(`${path}?${n}`, { scroll: false });
  };
  const [q, setQ] = useState(sp.get('q') ?? '');
  const urlQ = sp.get('q') ?? '';
  useEffect(() => {
    if (q === urlQ) return;
    const i = setTimeout(() => set({ q }), 300);
    return () => clearTimeout(i);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only typing should trigger this
  }, [q]);
  const page = Number(sp.get('page')) || 1;
  const pages = Math.max(1, Math.ceil((r.data?.total ?? 0) / 25));
  const hidden = accept.filter((k) => sp.get(k));
  const by = sp.get('sort');
  return (
    <div className="stack">
      <div className="row">
        {search && <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('ui.search')} aria-label={t('ui.search')} dir="auto" />}
        {filters.map((f) => (
          <select key={f.k} aria-label={t(`col.${f.k}`)} value={sp.get(f.k) ?? ''} onChange={(e) => set({ [f.k]: e.target.value })}>
            <option value="">{`${t(`col.${f.k}`)}: ${t('ui.all')}`}</option>
            {f.opts.map((o) => (
              <option key={o} value={o}>
                {t(`${f.dict}.${o}`)}
              </option>
            ))}
          </select>
        ))}
        {hidden.length > 0 && (
          <button className="btn" onClick={() => set(Object.fromEntries(hidden.map((k) => [k, ''])))}>
            {t('ui.show_all')}
          </button>
        )}
        <span className="muted small" data-testid="total">
          {t('ui.total', { n: r.data?.total ?? '…' })}
        </span>
        <a className="btn" href={`/api/v1/${space}/export/${name}?${qs}&lang=${lang}`} download>
          {t('ui.export')}
        </a>
      </div>
      <State of={r}>
        {r.data && r.data.rows.length ? (
          <div className="scroll" onKeyDown={move}>
            <table className="cards" role="table">
              <thead role="rowgroup">
                <tr role="row">
                  {cols.map((c) => (
                    <th
                      key={c.k + c.as}
                      scope="col"
                      role="columnheader"
                      className={kind(c)}
                      aria-sort={by === c.k ? (sp.get('dir') === 'asc' ? 'ascending' : 'descending') : undefined}
                    >
                      {c.sort ? (
                        <button onClick={() => set({ sort: c.k, dir: by === c.k && sp.get('dir') !== 'asc' ? 'asc' : 'desc' })}>
                          {t(c.label ?? `col.${c.k}`)} <span aria-hidden>{by === c.k ? (sp.get('dir') === 'asc' ? '▲' : '▼') : '↕'}</span>
                        </button>
                      ) : (
                        t(c.label ?? `col.${c.k}`)
                      )}
                    </th>
                  ))}
                  {actions && (
                    <th scope="col" role="columnheader">
                      {t('col.actions')}
                    </th>
                  )}
                </tr>
              </thead>
              <tbody role="rowgroup">
                {r.data.rows.map((x) => (
                  <tr role="row" key={x.id}>
                    {cols.map((c, j) => {
                      const to = j === 0 && link?.(x);
                      return (
                        <td role="cell" key={c.k + c.as} className={kind(c)} data-label={t(c.label ?? `col.${c.k}`)}>
                          {to ? (
                            <A to={to}>
                              <Cell r={x} c={c} />
                            </A>
                          ) : (
                            <Cell r={x} c={c} />
                          )}
                        </td>
                      );
                    })}
                    {actions && (
                      <td role="cell" data-label={t('col.actions')}>
                        {actions(x)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty k={empty ?? name} />
        )}
      </State>
      {pages > 1 && (
        <nav className="row" aria-label={t('ui.pages')}>
          <button className="btn" disabled={page <= 1} onClick={() => set({ page: String(page - 1) })}>
            {t('ui.prev')}
          </button>
          <span>{t('ui.page_of', { a: page, b: pages })}</span>
          <button className="btn" disabled={page >= pages} onClick={() => set({ page: String(page + 1) })}>
            {t('ui.next')}
          </button>
        </nav>
      )}
    </div>
  );
}

export function Tabs({ tabs, dict, def }: { tabs: string[]; dict: string; def?: string }) {
  const { t } = useT();
  const path = usePathname().split('/').slice(2).join('/');
  const cur = useSearchParams().get('tab') ?? def ?? tabs[0];
  return (
    <nav className="tabs" aria-label={t('ui.sections')}>
      {tabs.map((x) => (
        <A key={x} to={`${path}?tab=${x}`} aria-current={x === cur ? 'page' : undefined}>
          {t(`${dict}.${x}`)}
        </A>
      ))}
    </nav>
  );
}
