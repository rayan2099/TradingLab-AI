'use client';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Lang } from '@/i18n';
import { A, AppCtx, Badge, Empty, Time, useApi, useApp, useT, type Row, type Space } from './core';
import { DayStrip } from './day';
import { Logo, writeLang } from './logo';
import { AgentsPerformancePage } from './pages/agents-performance';
import { AgentPage, TaskPage } from './pages/agent';
import { LibraryPage, ItemPage, SourcePage } from './pages/library';
import { ConnectionsPage } from './pages/connections';
import { ConnectionPage, MarketsPage } from './pages/markets';
import { DeskPage } from './pages/desk';
import { MeasurePage } from './pages/overview';
import { OpportunitiesPage, OpportunityPage, SessionPage } from './pages/opportunities';
import { PortfolioPage, SettingsPage } from './pages/portfolio';
import { TodayPage } from './pages/today';
import { TradePage } from './pages/trade';
import { ObservationPage, StrategiesPage, StrategyPage } from './pages/strategies';
import { CasePage, ExperimentPage, TestingPage } from './pages/testing';

/** The pages of the day first, then those that improve the method, then those set up once. */
const NAV: [string, string[]][] = [
  ['nav.group_daily', ['overview', 'trade', 'desk', 'opportunities', 'portfolio']],
  ['nav.group_improve', ['measure', 'strategies', 'testing', 'library', 'agents-performance']],
  ['nav.group_setup', ['markets', 'agent', 'settings']],
];
const ZONE = encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone);

function route(path: string[]) {
  const [a, b, c] = path;
  switch (path.length === 1 ? a : `${a}/*`) {
    case 'overview':
      return <TodayPage />;
    case 'desk':
      return <DeskPage />;
    case 'trade':
      return <TradePage />;
    case 'measure':
      return <MeasurePage />;
    case 'agent':
      return <AgentPage />;
    case 'agents-performance':
      return <AgentsPerformancePage />;
    case 'markets':
      return <MarketsPage />;
    case 'opportunities':
      return <OpportunitiesPage />;
    case 'portfolio':
      return <PortfolioPage />;
    case 'library':
      return <LibraryPage />;
    case 'strategies':
      return <StrategiesPage />;
    case 'testing':
      return <TestingPage />;
    case 'settings':
      return <SettingsPage />;
    case 'settings/*':
      return b === 'connections' ? <ConnectionsPage /> : <Empty k="page" />;
    case 'agent/*':
      return <TaskPage id={b} />;
    case 'markets/*':
      return <ConnectionPage id={b} />;
    case 'opportunities/*':
      return <OpportunityPage id={b} />;
    case 'sessions/*':
      return <SessionPage id={b} />;
    case 'strategies/*':
      return <StrategyPage id={b} />;
    case 'observations/*':
      return <ObservationPage id={b} />;
    case 'library/*':
      return b === 'source' ? <SourcePage id={c} /> : <ItemPage id={b} />;
    case 'testing/*':
      return b === 'experiment' ? <ExperimentPage id={c} /> : b === 'case' ? <CasePage id={c} /> : <Empty k="page" />;
    default:
      return <Empty k="page" />;
  }
}

export function App({ space, path, initialLang }: { space: Space; path: string[]; initialLang: Lang }) {
  // Back restores an older render, so the document (always current) decides the language, not the old prop.
  const [lang, set] = useState<Lang>(() => (typeof document === 'undefined' ? initialLang : document.documentElement.lang === 'en' ? 'en' : 'ar'));
  const [msg, setMsg] = useState<{ m: string; bad?: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toast = useCallback((m: string, bad?: boolean) => {
    clearTimeout(timer.current);
    setMsg({ m, bad });
    timer.current = setTimeout(() => setMsg(null), bad ? 7000 : 3000);
  }, []);
  // Switching language only changes words and direction: no reload, no navigation, no task is repeated.
  const setLang = useCallback(
    (l: Lang) => {
      writeLang(l);
      set(l);
      void fetch(`/api/v1/${space}/action/profile.set`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: l }) });
    },
    [space],
  );
  const base = useMemo(() => ({ lang, setLang, space, shell: null, toast }), [lang, setLang, space, toast]);
  return (
    <AppCtx value={base}>
      <Frame path={path}>{route(path)}</Frame>
      {msg && (
        <div className={`toast ${msg.bad ? 'bad' : ''}`} role={msg.bad ? 'alert' : 'status'}>
          {msg.m}
        </div>
      )}
    </AppCtx>
  );
}

function Frame({ path, children }: { path: string[]; children: React.ReactNode }) {
  const ctx = useApp();
  const { t, lang, pick } = useT();
  const { data: shell } = useApi(`shell?tz=${ZONE}`, 4000);
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const here = usePathname();
  const sp = useSearchParams();
  const market = sp.get('market') ?? '';
  const platform = sp.get('platform') ?? '';
  // A new device takes the language saved for this person.
  const synced = useRef(false);
  useEffect(() => {
    if (!shell || synced.current) return;
    synced.current = true;
    if (shell.profile && shell.profile.lang !== lang && !document.cookie.includes('tl_lang=')) ctx.setLang(shell.profile.lang);
  }, [shell, lang, ctx]);
  const value = useMemo(() => ({ ...ctx, shell }), [ctx, shell]);
  const pickFilter = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    n.delete('page');
    router.replace(`${here}?${n}`, { scroll: false });
  };
  const active = path[0] === 'sessions' ? 'opportunities' : path[0] === 'observations' ? 'strategies' : path[0];
  const ex = (shell?.exchanges as Row[] | undefined)?.find((e) => e.id === market);
  const run = (shell?.running as Row[] | undefined)?.find((r) => !market || r.exchange_id === market);
  const account = (shell?.accounts as Row[] | undefined)?.find((a) => a.exchange_id === market);
  return (
    <AppCtx value={value}>
      <a className="skip" href="#main">
        {t('ui.skip')}
      </a>
      <div className={`frame ${path[0] === 'desk' ? 'night' : ''}`}>
        <aside className={`side ${open ? 'open' : ''}`} onClick={(e) => (e.target as HTMLElement).closest('a') && setOpen(false)}>
          <div className="head">
            <Link href={`/${ctx.space}/overview`} className="brand" aria-label="TradingLab AI">
              <Logo lang={lang} />
            </Link>
            <button className="btn menu" onClick={() => setOpen(false)}>
              {t('ui.close')}
            </button>
          </div>
          <nav className="nav" aria-label={t('ui.main_nav')}>
            {NAV.map(([group, pages]) => (
              <div key={group} role="group" aria-label={t(group)}>
                <span className="small muted">{t(group)}</span>
                {pages.map((n) => (
                  <A key={n} to={n} aria-current={n === active ? 'page' : undefined}>
                    {t(`nav.${n}`)}
                  </A>
                ))}
              </div>
            ))}
          </nav>
          <div className="spaces">
            <span className="small muted">{t('space.title')}</span>
            {(['work', 'sandbox'] as const).map((s) => (
              <Link key={s} href={`/${s}/overview`} aria-current={s === ctx.space ? 'true' : undefined}>
                {t(`space.${s}`)}
              </Link>
            ))}
          </div>
        </aside>
        <div>
          <header className="op">
            <button className="btn menu" onClick={() => setOpen(true)}>
              {t('ui.menu')}
            </button>
            <label>
              <span>{t('op.market')}</span>
              <select value={market} onChange={(e) => pickFilter('market', e.target.value)} aria-label={t('op.market')}>
                <option value="">{t('op.all_markets')}</option>
                {shell?.exchanges.map((e: Row) => (
                  <option key={e.id} value={e.id}>
                    {pick(e, 'name')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('op.platform')}</span>
              <select value={platform} onChange={(e) => pickFilter('platform', e.target.value)} aria-label={t('op.platform')}>
                <option value="">{t('op.all_platforms')}</option>
                {shell?.connections.map((c: Row) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            {account && (
              <span className="small">
                <span className="muted">{t('op.account')}</span> <bdi>{account.name}</bdi>
              </span>
            )}
            <span className="badge" data-testid="mode">
              {t(run ? `mode.${run.mode}` : ctx.space === 'sandbox' ? 'mode.sandbox' : 'mode.monitoring')}
            </span>
            {run && (
              <A to={`sessions/${run.id}`} className="small">
                {t(`market.${run.exchange_id}`)}: {t(run.status === 'paused' ? 'status.paused' : `phase.${run.phase}`)}
              </A>
            )}
            {ex && (
              <span className="small muted">
                <Time v={shell!.now} tz={ex.tz} zone />
              </span>
            )}
            <span className="end">
              {shell && shell.kills.length > 0 && (
                <A to="portfolio?tab=risk">
                  <Badge v="critical" k="kill_badge" />
                </A>
              )}
              <A to="agent?tab=alerts" className="btn">
                {t('op.alerts')} <bdi>{shell?.unread ?? 0}</bdi>
              </A>
              <button className="btn" lang={lang === 'ar' ? 'en' : 'ar'} onClick={() => ctx.setLang(lang === 'ar' ? 'en' : 'ar')} data-testid="lang">
                {lang === 'ar' ? 'English' : 'العربية'}
              </button>
            </span>
          </header>
          {ctx.space === 'sandbox' && (
            <div className="sandbox" role="note">
              {t('space.banner')}
            </div>
          )}
          {path[0] !== 'overview' && <DayStrip page={path[0]} />}
          <main id="main">{children}</main>
        </div>
      </div>
    </AppCtx>
  );
}
