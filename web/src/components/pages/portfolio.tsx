'use client';
import { useSearchParams } from 'next/navigation';
import { totalIn, type Rate } from '@/lib/fx';
import { LIMITS } from '@/lib/spec';
import { A, Badge, Card, Empty, Facts, Fold, Form, Money, Num, PageHead, State, Time, WithReason, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { List, Plain, Tabs, type Col } from '../table';

const ACCOUNT_COLS: Col[] = [
  { k: 'name' },
  { k: 'exchange_id', as: 'market', label: 'col.market' },
  { k: 'mode', as: 'code:mode' },
  { k: 'equity', as: 'money' },
  { k: 'cash', as: 'money' },
  { k: 'held', as: 'money' },
  { k: 'realized', as: 'money:sign' },
  { k: 'unrealized', as: 'money:sign' },
  { k: 'open', as: 'num:0' },
];
const CUR = ['SAR', 'USD', 'EUR'];

export function PortfolioPage() {
  const { t } = useT();
  const tab = useSearchParams().get('tab') ?? 'accounts';
  return (
    <>
      <PageHead title={t('nav.portfolio')} sub={t('portfolio.sub')} />
      <Tabs tabs={['accounts', 'positions', 'orders', 'ledger', 'risk']} dict="portfolio_tab" />
      {tab === 'accounts' && <Accounts />}
      {tab === 'positions' && (
        <List
          name="positions"
          search
          filters={[{ k: 'open', opts: ['yes', 'no'], dict: 'open' }]}
          link={(x) => `opportunities/${x.opportunity_id}`}
          cols={[
            { k: 'symbol', sort: true },
            { k: 'exchange_id', as: 'market', label: 'col.market' },
            { k: 'account' },
            { k: 'strategy', as: 'strategy' },
            { k: 'qty', as: 'num:0' },
            { k: 'entry', as: 'money' },
            { k: 'last_price', as: 'money' },
            { k: 'exit_reason', as: 'code:reason.exit_short' },
            { k: 'fees', as: 'money' },
            { k: 'net', as: 'money:sign', sort: true },
            { k: 'unrealized', as: 'money:sign' },
            { k: 'opened_at', as: 'time', sort: true },
            { k: 'closed_at', as: 'time' },
          ]}
        />
      )}
      {tab === 'orders' && (
        <List
          name="orders"
          filters={[{ k: 'status', opts: ['pending', 'filled', 'cancelled'], dict: 'order' }]}
          link={(x) => (x.opportunity_id ? `opportunities/${x.opportunity_id}` : null)}
          cols={[
            { k: 'symbol' },
            { k: 'account' },
            { k: 'side', as: 'code:side' },
            { k: 'mode', as: 'code:mode' },
            { k: 'status', as: 'badge:order' },
            { k: 'qty', as: 'num:0' },
            { k: 'price', as: 'money' },
            { k: 'fee', as: 'money' },
            { k: 'slippage', as: 'money' },
            { k: 'reason', as: 'reason' },
            { k: 'filled_at', as: 'time' },
          ]}
        />
      )}
      {tab === 'ledger' && (
        <List
          name="ledger"
          filters={[{ k: 'kind', opts: ['deposit', 'withdrawal', 'buy', 'sell', 'fee'], dict: 'ledger' }]}
          cols={[{ k: 'account' }, { k: 'kind', as: 'code:ledger' }, { k: 'amount', as: 'money:sign', sort: true }, { k: 'at', as: 'time', sort: true }]}
        />
      )}
      {tab === 'risk' && <Risk />}
    </>
  );
}

function Accounts() {
  const { t, pick, join } = useT();
  const { shell } = useApp();
  const { act } = useAct();
  const r = useApi('list/accounts?size=100&main=yes', 4000);
  const agents = useApi('list/accounts?size=100&main=no', 10000);
  const fx = useApi('list/fx?size=200');
  const rows = (r.data?.rows ?? []) as Row[];
  const base = shell?.profile?.base_currency as string | null | undefined;
  const sum =
    base && fx.data
      ? totalIn(
          base,
          rows.map((a) => ({ amount: a.equity, currency: a.currency, label: a.name })),
          fx.data.rows as Rate[],
        )
      : null;
  const free = ((shell?.exchanges ?? []) as Row[]).filter((e) => !rows.some((a) => a.exchange_id === e.id));
  return (
    <State of={r}>
      {rows.length > 0 && (
        <Card
          title={t('portfolio.total')}
          extra={
            <label className="row small">
              {t('field.base_currency')}
              <select value={base ?? ''} onChange={(e) => act('profile.set', { base_currency: e.target.value || null })}>
                <option value="">{t('portfolio.no_base')}</option>
                {CUR.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </select>
            </label>
          }
        >
          {sum ? (
            <>
              <p className="strong" data-testid="fx-total">
                <Money v={sum.total} cur={base!} />
              </p>
              {sum.excluded.length > 0 && <p className="note warn">{t('portfolio.excluded', { names: join(sum.excluded) })}</p>}
              {sum.used.map((u) => (
                <p key={u.base + u.quote} className="small muted">
                  <bdi>
                    1 {u.base} = {u.rate} {u.quote}
                  </bdi>{' '}
                  · <Time v={u.as_of} />
                </p>
              ))}
            </>
          ) : (
            <p className="muted">{t('portfolio.pick_base')}</p>
          )}
        </Card>
      )}
      <Plain rows={rows} empty="accounts" cols={ACCOUNT_COLS} />
      {agents.data && agents.data.rows.length > 0 && (
        <Card title={t('account.agents')}>
          <p className="muted">{t('account.agents_note')}</p>
          <Plain rows={agents.data.rows} empty="accounts" cols={ACCOUNT_COLS} />
        </Card>
      )}
      {free.length > 0 && (
        <Fold k="account.add">
          <p className="muted">{t('account.note')}</p>
          <Form
            key={free.map((e) => e.id).join()}
            submit="account.add"
            onSubmit={(v) => act('account.add', v)}
            fields={[
              { k: 'exchange_id', type: 'select', label: 'col.market', options: free.map((e) => [e.id, pick(e, 'name')]) },
              { k: 'name' },
              { k: 'cash', type: 'number', label: 'field.start_cash' },
              { k: 'fee_bps', type: 'number' },
              { k: 'min_fee', type: 'number' },
              { k: 'slippage_bps', type: 'number' },
            ]}
          />
        </Fold>
      )}
      {rows.length > 0 && (
        <Fold k="cash.move">
          <Form
            fields={[
              { k: 'account_id', type: 'select', label: 'field.account', options: rows.map((a) => [a.id, a.name]) },
              { k: 'amount', type: 'number', hint: 'cash.hint' },
            ]}
            submit="cash.move"
            onSubmit={(v) => act('cash.move', { ...v, requestId: rid() })}
          />
        </Fold>
      )}
      <Fold k="fx.title">
        <p className="muted">{t('fx.note')}</p>
        <Plain
          rows={(fx.data?.rows ?? []) as Row[]}
          cols={[{ k: 'base' }, { k: 'quote' }, { k: 'rate', as: 'num:6' }, { k: 'as_of', as: 'day' }, { k: 'source' }]}
          empty="fx"
        />
        <Form
          fields={[
            { k: 'base', type: 'select', options: CUR.map((c) => [c, c]), def: 'USD' },
            { k: 'quote', type: 'select', options: CUR.map((c) => [c, c]), def: 'SAR' },
            { k: 'rate', type: 'number' },
            { k: 'as_of', type: 'date' },
            { k: 'source' },
          ]}
          submit="fx.add"
          onSubmit={(v) => act('fx.add', v)}
        />
      </Fold>
    </State>
  );
}

function Risk() {
  const { t, pick } = useT();
  const { shell } = useApp();
  const { act } = useAct();
  const r = useApi('list/risk_policies?size=200');
  const market = useSearchParams().get('market');
  const rows = (r.data?.rows ?? []) as Row[];
  const all = ((shell?.kills ?? []) as Row[]).find((k) => !k.connection_id);
  const ex = ((shell?.exchanges ?? []) as Row[]).filter((e) => !market || e.id === market);
  const keys = Object.keys(LIMITS) as (keyof typeof LIMITS)[];
  return (
    <>
      <Card title={t('kill.title')} extra={<Badge v={all ? 'critical' : 'ok'} k="kill_state" />}>
        <p>{t('kill.note')}</p>
        {all && (
          <p className="note bad">
            <bdi>{all.reason}</bdi> · <bdi>{all.actor}</bdi> · <Time v={all.created_at} />
          </p>
        )}
        <WithReason
          label={all ? 'kill.release' : 'kill.stop'}
          tone={all ? '' : 'stop'}
          onGo={(reason) => act('kill.set', { connection_id: null, active: !all, reason })}
        />
      </Card>
      <Card title={t('risk.execution')} extra={<Badge v="unmet" k="exec_state" />}>
        <p>{t('risk.execution_note')}</p>
      </Card>
      <State of={r}>
        {ex.map((e) => {
          const cur = rows.find((p) => p.exchange_id === e.id);
          return (
            <Card
              key={e.id}
              title={t('risk.limits_for', { market: pick(e, 'name') })}
              extra={<span className="small muted">{cur ? t('risk.version', { v: cur.version, who: cur.approved_by }) : t('risk.none')}</span>}
            >
              {cur ? (
                <Facts items={keys.map((k) => [t(`limit.${k}`), <Num key={k} v={cur.limits[k]} d={k.endsWith('pct') ? 1 : 0} />])} />
              ) : (
                <p className="note warn">{t('risk.missing')}</p>
              )}
              <details>
                <summary>{t(cur ? 'risk.new_version' : 'risk.approve')}</summary>
                <Form
                  key={cur?.id ?? 'none'}
                  fields={keys.map((k) => ({ k, type: 'number' as const, label: `limit.${k}`, def: cur?.limits[k] ?? '' }))}
                  submit="risk.approve"
                  onSubmit={(v) => act('policy.set', { exchange_id: e.id, limits: v })}
                />
              </details>
            </Card>
          );
        })}
      </State>
    </>
  );
}

export function SettingsPage() {
  const { t } = useT();
  const { shell, space, setLang, lang } = useApp();
  const { act, busy } = useAct();
  const m = useApi('model');
  return (
    <>
      <PageHead title={t('nav.settings')}>
        <button
          className="btn"
          onClick={async () => {
            await fetch('/api/auth/logout', { method: 'POST' });
            window.location.assign('/login');
          }}
        >
          {t('auth.logout')}
        </button>
      </PageHead>
      <Card
        title={t('connect.title')}
        extra={
          <A className="btn main" to="settings/connections">
            {t('connect.manage')}
          </A>
        }
      >
        <p>{t('connect.sub')}</p>
      </Card>
      <Card title={t('settings.profile')}>
        <div className="row">
          <span>{t('settings.lang')}</span>
          {(['ar', 'en'] as const).map((l) => (
            <button key={l} className={`btn ${l === lang ? 'main' : ''}`} aria-pressed={l === lang} lang={l} onClick={() => setLang(l)}>
              {l === 'ar' ? 'العربية' : 'English'}
            </button>
          ))}
        </div>
        <Form
          key={shell?.profile?.display_name ?? ''}
          fields={[{ k: 'display_name', def: shell?.profile?.display_name ?? '', hint: 'settings.name_hint' }]}
          submit="ui.save"
          onSubmit={(v) => act('profile.set', v)}
        />
      </Card>
      <Card title={t('settings.model')}>
        <State of={m}>
          {m.data && (
            <Facts
              items={[
                [
                  t('settings.provider'),
                  m.data.simulated ? t('settings.simulator') : m.data.provider ? <bdi key="p">{m.data.provider}</bdi> : t('settings.no_provider'),
                ],
                [t('settings.budget'), m.data.limit_usd == null ? t('settings.no_budget') : <Num key="b" v={m.data.limit_usd} suffix=" USD" />],
                [t('settings.spent'), <Num key="s" v={m.data.spent_usd} d={4} suffix=" USD" />],
                [t('settings.reserved'), <Num key="r" v={m.data.reserved_usd} d={4} suffix=" USD" />],
                [t('settings.real_calls'), m.data.real_calls],
              ]}
            />
          )}
        </State>
        <p className="muted">{t('settings.model_note')}</p>
        {space === 'work' && (
          <details>
            <summary>{t('settings.set_budget')}</summary>
            <Form
              fields={[
                { k: 'limit_usd', type: 'number' },
                { k: 'note', req: false },
              ]}
              submit="settings.set_budget"
              onSubmit={(v) => act('budget.set', v)}
            />
          </details>
        )}
      </Card>
      {space === 'sandbox' && (
        <Card title={t('settings.sandbox')}>
          <p>{t('settings.reset_note')}</p>
          <div>
            <button className="btn stop" disabled={busy} onClick={() => act('sandbox.reset')}>
              {t('settings.reset')}
            </button>
          </div>
        </Card>
      )}
      <Card title={t('settings.audit')}>
        <List
          name="audit"
          search
          cols={[
            { k: 'created_at', as: 'time', sort: true },
            { k: 'action', as: 'code:action' },
            { k: 'actor', as: 'code:actor' },
            { k: 'target', cell: (x) => <bdi className="small">{x.target ?? '—'}</bdi> },
          ]}
        />
      </Card>
      {!shell && <Empty k="page" />}
      <p>
        <A to="measure">{t('mission.how')}</A>
      </p>
    </>
  );
}
