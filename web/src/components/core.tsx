'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { reasonText, translate, type Lang } from '@/i18n';

/* eslint-disable @typescript-eslint/no-explicit-any -- API rows are open records; the server defines their columns */
export type Row = Record<string, any>;
export type Space = 'work' | 'sandbox';
type Ctx = { lang: Lang; setLang: (l: Lang) => void; space: Space; shell: Row | null; toast: (m: string, bad?: boolean) => void };
export const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppCtx);

export function useT() {
  const { lang } = useApp();
  const t = useCallback((key: string, params?: Row) => translate(lang, key, params), [lang]);
  const reason = useCallback((code?: string | null, params?: Row, prefix?: string) => (code ? reasonText(lang, code, params ?? {}, prefix) : '—'), [lang]);
  /** picks the right column of a bilingual pair, falling back to the other language */
  const pick = useCallback((o: Row | null | undefined, base: string) => o?.[`${base}_${lang}`] || o?.[`${base}_${lang === 'ar' ? 'en' : 'ar'}`] || '', [lang]);
  const strat = useCallback(
    (o: Row | null | undefined) =>
      o && (o.strategy_ar || o.name_ar) ? `${pick(o, o.strategy_ar ? 'strategy' : 'name')} · v${o.strategy_version ?? o.version}` : '—',
    [pick],
  );
  /** joins a list with the comma of the current language */
  const join = useCallback((xs: string[]) => xs.join(lang === 'ar' ? '، ' : ', '), [lang]);
  return { t, reason, pick, strat, join, lang };
}

/* ------------------------------------------------------------ data */
const CHANGED = 'tl:changed';
export function useApi<T = Row>(path: string | null, every = 0) {
  const { space } = useApp();
  const [s, set] = useState<{ data: T | null; error: string | null; url: string | null }>({ data: null, error: null, url: null });
  const url = path && `/api/v1/${space}/${path}`;
  const load = useCallback(async () => {
    if (!url) return;
    try {
      const r = await fetch(url, { cache: 'no-store' });
      const j = await r.json();
      if (r.status === 401) window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`);
      set((p) => (r.ok ? { data: j, error: null, url } : { data: p.url === url ? p.data : null, error: j.error, url }));
    } catch {
      set((p) => ({ data: p.url === url ? p.data : null, error: 'network', url }));
    }
  }, [url]);
  useEffect(() => {
    void load();
    window.addEventListener(CHANGED, load);
    const i = every ? setInterval(() => document.visibilityState === 'visible' && load(), every) : undefined;
    return () => {
      window.removeEventListener(CHANGED, load);
      clearInterval(i);
    };
  }, [load, every]);
  const stale = s.url !== url;
  return { data: s.data, error: stale ? null : s.error, loading: !!url && (stale || (!s.data && !s.error)), reload: load };
}

export function useAct() {
  const { space, toast } = useApp();
  const { t, lang } = useT();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const act = async (name: string, body: Row = {}, done?: string | null): Promise<Row | null> => {
    if (lock.current) return null;
    lock.current = true;
    setBusy(true);
    try {
      const r = await fetch(`/api/v1/${space}/action/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) {
        const f = (j.params?.fields as string[] | undefined)
          ?.map((x) => translate(lang, `field.${x.split('.').at(-1)}`, {}, x))
          .join(lang === 'ar' ? '، ' : ', ');
        toast(translate(lang, `error.${j.error}`, {}, t('error.server.error')) + (f ? ` (${f})` : ''), true);
        return null;
      }
      if (done !== null) toast(t(done ?? (j.task_id ? 'ui.queued' : 'ui.saved')));
      window.dispatchEvent(new Event(CHANGED));
      return j;
    } catch {
      toast(t('error.network'), true);
      return null;
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  return { act, busy };
}
export const rid = () => crypto.randomUUID();

/** Internal links keep the market and platform filters. */
export function useHref() {
  const { space } = useApp();
  const q = useSearchParams();
  return (path: string) => {
    const [p, s] = path.split('?');
    const n = new URLSearchParams(s);
    for (const k of ['market', 'platform']) if (q.get(k) && !n.has(k)) n.set(k, q.get(k)!);
    return `/${space}/${p}${n.size ? `?${n}` : ''}`;
  };
}
export function A({
  to,
  children,
  className,
  ...rest
}: { to: string; children: ReactNode; className?: string } & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  const href = useHref();
  return (
    <Link href={href(to)} className={className} prefetch={false} {...rest}>
      {children}
    </Link>
  );
}

/* ------------------------------------------------------------ values */
const loc = (l: Lang) => (l === 'ar' ? 'ar-u-ca-gregory-nu-latn' : 'en-GB');
export const Num = ({ v, d = 2, suffix = '', sign = false }: { v: number | null | undefined; d?: number; suffix?: string; sign?: boolean }) =>
  v == null || Number.isNaN(Number(v)) ? (
    <span className="muted">—</span>
  ) : (
    <bdi className="num">
      {new Intl.NumberFormat('en-US', {
        maximumFractionDigits: d,
        minimumFractionDigits: Math.min(d, 2) === 2 && d === 2 ? 2 : 0,
        signDisplay: sign ? 'exceptZero' : 'auto',
      }).format(Number(v)) + suffix}
    </bdi>
  );
export const Money = ({ v, cur, sign }: { v: number | null | undefined; cur?: string; sign?: boolean }) => (
  <Num v={v} suffix={cur ? ` ${cur}` : ''} sign={sign} />
);
export function Time({ v, tz, date = true, zone = false }: { v: string | number | null | undefined; tz?: string; date?: boolean; zone?: boolean }) {
  const { lang } = useApp();
  if (!v) return <span className="muted">—</span>;
  const d = new Date(typeof v === 'number' ? v * 1000 : v);
  return (
    <time dateTime={d.toISOString()} title={d.toISOString()}>
      {new Intl.DateTimeFormat(loc(lang), {
        ...(date ? { day: 'numeric', month: 'short', year: 'numeric' } : {}),
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
        timeZone: tz,
        ...(zone ? { timeZoneName: 'shortOffset' } : {}),
      }).format(d)}
    </time>
  );
}
export function Day({ v }: { v: string | null | undefined }) {
  const { lang } = useApp();
  return v ? (
    <time dateTime={v}>
      {new Intl.DateTimeFormat(loc(lang), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
        new Date(v.slice(0, 10) + 'T00:00:00Z'),
      )}
    </time>
  ) : (
    <span className="muted">—</span>
  );
}

const TONE: Record<string, string> = {
  good: 'builtin server simulated connected accepted done qualified ready in_position passed approved paper stored met independent active filled retested',
  warn: 'identity limited needs_setup pending needs_work blocked degraded paused abstained abstain investigating not_tested inconclusive testing warning unlabelled wait open queued unmet_data missing ungraded',
  bad: 'reauth unreachable error failed rejected reject suspended critical excluded unmet',
  off: 'cancelled expired disconnected closed development_only no_candidate_passed hypothesis unknown',
};
const ICON: Record<string, string> = { good: '✓', warn: '!', bad: '✕', off: '–', info: '•' };
export function Badge({ v, k, live }: { v: string | null | undefined; k: string; live?: boolean }) {
  const { t } = useT();
  if (!v) return <span className="muted">—</span>;
  const tone = Object.keys(TONE).find((x) => TONE[x].split(' ').includes(v)) ?? 'info';
  return (
    <span className={`badge ${tone} ${live ? 'live' : ''}`}>
      {!live && <span aria-hidden>{ICON[tone]}</span>}
      {t(`${k}.${v}`)}
    </span>
  );
}

/* ------------------------------------------------------------ blocks */
export const Card = ({
  title,
  extra,
  children,
  className = '',
  id,
}: {
  title?: ReactNode;
  extra?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) => (
  <section className={`card ${className}`} id={id}>
    {(title || extra) && (
      <div className="head">
        {title && <h2>{title}</h2>}
        {extra}
      </div>
    )}
    {children}
  </section>
);
export function PageHead({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="head">
      <div>
        <h1>{title}</h1>
        {sub && <div className="muted">{sub}</div>}
      </div>
      <div className="row">{children}</div>
    </div>
  );
}
export const Facts = ({ items }: { items: [ReactNode, ReactNode][] }) => (
  <dl className="facts">
    {items.map(([k, v], i) => (
      <div key={i}>
        <dt>{k}</dt>
        <dd>{v ?? '—'}</dd>
      </div>
    ))}
  </dl>
);
export function Empty({ k, children }: { k: string; children?: ReactNode }) {
  const { t } = useT();
  return (
    <div className="empty">
      <p>{t(`empty.${k}`)}</p>
      {children}
    </div>
  );
}
export function State({ of: r, children }: { of: { loading: boolean; error: string | null; data: unknown; reload: () => void }; children: ReactNode }) {
  const { t } = useT();
  if (r.error && !r.data)
    return (
      <div className="empty" role="alert">
        <p>{t(`error.${r.error}`)}</p>
        <button className="btn" onClick={() => r.reload()}>
          {t('ui.retry')}
        </button>
      </div>
    );
  if (r.loading || !r.data)
    return (
      <div className="empty" role="status">
        {t('ui.loading')}
      </div>
    );
  return <>{children}</>;
}

/* ------------------------------------------------------------ forms */
export type FieldDef = {
  k: string;
  type?: 'text' | 'area' | 'number' | 'date' | 'select' | 'file' | 'datetime' | 'secret';
  options?: [string, ReactNode][];
  req?: boolean;
  full?: boolean;
  def?: string | number;
  dir?: 'ltr' | 'rtl' | 'auto';
  label?: string;
  /** a name given by a provider, shown as it is */
  raw?: string;
  hint?: string;
  step?: string;
};
/** Values stay in this component, so switching language keeps an unfinished draft. */
export function Form({
  fields,
  submit,
  onSubmit,
  children,
  disabled,
  why,
}: {
  fields: FieldDef[];
  submit: string;
  onSubmit: (v: Row) => Promise<unknown>;
  children?: ReactNode;
  disabled?: boolean;
  why?: string;
}) {
  const { t } = useT();
  const init = () => Object.fromEntries(fields.map((f) => [f.k, f.def ?? (f.type === 'select' && f.req !== false ? (f.options?.[0]?.[0] ?? '') : '')]));
  const [v, set] = useState<Row>(init);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        const out: Row = {};
        for (const f of fields) {
          const raw = v[f.k] === '' && f.type === 'select' && f.req !== false ? f.options?.[0]?.[0] : v[f.k];
          if (raw === '' || raw == null) continue;
          out[f.k] = f.type === 'number' ? Number(raw) : raw;
        }
        // a key leaves the page the moment it is sent, whatever the answer is
        if (fields.some((f) => f.type === 'secret'))
          set((p) => ({ ...p, ...Object.fromEntries(fields.filter((f) => f.type === 'secret').map((f) => [f.k, ''])) }));
        const ok = await onSubmit(out);
        setBusy(false);
        if (ok) set(init());
      }}
    >
      {fields.map((f) => (
        <label key={f.k} className={`field ${f.full || f.type === 'area' ? 'full' : ''}`}>
          <span>
            {f.raw ? <bdi>{f.raw}</bdi> : t(f.label ?? `field.${f.k}`)}
            {f.req === false && <span className="muted small"> · {t('ui.optional')}</span>}
          </span>
          {f.type === 'area' ? (
            <textarea name={f.k} dir={f.dir ?? 'auto'} required={f.req !== false} value={v[f.k]} onChange={(e) => set({ ...v, [f.k]: e.target.value })} />
          ) : f.type === 'select' ? (
            <select
              name={f.k}
              value={v[f.k] || (f.req === false ? '' : f.options?.[0]?.[0])}
              onChange={(e) => set({ ...v, [f.k]: e.target.value })}
              required={f.req !== false}
            >
              {f.req === false && <option value="">—</option>}
              {f.options?.map(([a, b]) => (
                <option key={a} value={a}>
                  {b}
                </option>
              ))}
            </select>
          ) : f.type === 'file' ? (
            <input
              name={f.k}
              type="file"
              accept=".txt,.md,.csv,text/*"
              onChange={async (e) => set({ ...v, [f.k]: (await e.target.files?.[0]?.text()) ?? '' })}
            />
          ) : (
            <input
              name={f.k}
              type={f.type === 'datetime' ? 'text' : f.type === 'secret' ? 'password' : (f.type ?? 'text')}
              {...(f.type === 'secret' ? { autoComplete: 'new-password', spellCheck: false } : {})}
              step={f.step ?? 'any'}
              dir={f.dir ?? (f.type && f.type !== 'text' ? 'ltr' : 'auto')}
              required={f.req !== false}
              value={v[f.k]}
              onChange={(e) => set({ ...v, [f.k]: e.target.value })}
            />
          )}
          {f.hint && <span className="muted small">{t(f.hint)}</span>}
        </label>
      ))}
      {children}
      <div className="row full">
        <button className="btn main" disabled={busy || disabled}>
          {t(submit)}
        </button>
        {disabled && why && <span className="muted small">{t(why)}</span>}
      </div>
    </form>
  );
}
export function Fold({ k, children, open, lazy }: { k: string; children: ReactNode; open?: boolean; lazy?: boolean }) {
  const { t } = useT();
  const [seen, setSeen] = useState(!lazy); // lazy: the content exists only once opened, so two forms never share field names unseen
  return (
    <details className="card" open={open} onToggle={(e) => e.currentTarget.open && setSeen(true)}>
      <summary>{t(k)}</summary>
      {seen && children}
    </details>
  );
}
/** Asks for a written reason before an action that is recorded permanently. */
export function WithReason({
  label,
  onGo,
  tone = '',
  disabled,
  why,
}: {
  label: string;
  onGo: (reason: string) => Promise<unknown>;
  tone?: string;
  disabled?: boolean;
  why?: string;
}) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  const [r, setR] = useState('');
  if (!open)
    return (
      <span className="row">
        <button className={`btn ${tone}`} disabled={disabled} title={disabled && why ? t(why) : undefined} onClick={() => setOpen(true)}>
          {t(label)}
        </button>
        {disabled && why && <span className="muted small">{t(why)}</span>}
      </span>
    );
  return (
    <form
      className="row"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await onGo(r)) {
          setOpen(false);
          setR('');
        }
      }}
    >
      <input autoFocus required aria-label={t('field.reason')} placeholder={t('field.reason')} value={r} onChange={(e) => setR(e.target.value)} dir="auto" />
      <button className={`btn ${tone || 'main'}`}>{t(label)}</button>
      <button type="button" className="btn" onClick={() => setOpen(false)}>
        {t('ui.close')}
      </button>
    </form>
  );
}

/** Who wrote a rule or a strategy version. Rows that the isolated trial creates say so in words. */
export function Author({ x }: { x: Row }) {
  const { t } = useT();
  if (x.author_label === 'demo-setup') return <>{t('author.demo')}</>;
  return (
    <>
      <bdi>{x.author_label}</bdi> <span className="small muted">({t(`author.${x.author_kind}`)})</span>
    </>
  );
}
