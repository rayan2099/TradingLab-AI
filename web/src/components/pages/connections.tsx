'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { translate } from '@/i18n';
import { FIX } from '@/i18n/connect';
import { A, Badge, Card, Facts, Form, PageHead, State, Time, rid, useAct, useApi, useApp, useHref, useT, type FieldDef, type Row } from '../core';
import { SandboxStart } from './overview';

const MAP: FieldDef[] = [
  { k: 'path', dir: 'ltr', full: true, def: '/candles?symbol={symbol}&from={from}&to={to}&interval={interval}' },
  { k: 'rows', dir: 'ltr', req: false, def: 'candles' },
  { k: 't', dir: 'ltr', def: 'time' },
  { k: 'o', dir: 'ltr', def: 'open' },
  { k: 'h', dir: 'ltr', def: 'high' },
  { k: 'l', dir: 'ltr', def: 'low' },
  { k: 'c', dir: 'ltr', def: 'close' },
  { k: 'v', dir: 'ltr', req: false, def: 'volume' },
];
const mapOf = (v: Row) => Object.fromEntries(MAP.map((f) => [f.k, v[f.k]]).filter(([, x]) => x));
const keyFields = (p: Row, channel: string, auth?: string): FieldDef[] =>
  (p.key === 'custom' ? (auth === 'key' || auth === 'bearer' ? ['api_key'] : []) : ((p.channels[channel]?.fields as string[]) ?? [])).map((k) => ({
    k,
    type: 'secret',
    dir: 'ltr',
  }));
const pickKeys = (v: Row) => Object.fromEntries(['api_key', 'key_id', 'secret'].filter((k) => v[k]).map((k) => [k, v[k]]));

export function ConnectionsPage() {
  const { t, join } = useT();
  const { space, shell } = useApp();
  const { act, busy } = useAct();
  const sp = useSearchParams();
  const router = useRouter();
  const href = useHref();
  const r = useApi('connect', 2000);
  const d = r.data;
  const [going, setGoing] = useState<string | null>(null);
  const card = sp.get('card');
  const adding = sp.get('add') === '1' || !!sp.get('provider');
  const go = (q: string) => router.push(href(`settings/connections${q}`), { scroll: false });
  const conns = (d?.connections ?? []) as Row[];

  // The worker prepares the address of the provider's sign-in page; the browser goes there once, right after the owner asked.
  const wanted = going && conns.find((c) => c.id === going);
  const url = wanted && !wanted.busy ? (wanted.authorize_url as string | null) : null;
  const sent = useRef<string | null>(null);
  useEffect(() => {
    if (!url || sent.current === url) return;
    sent.current = url;
    window.location.assign(url);
  }, [url]);
  // After a save or a return from the provider, show that connection.
  const shown = !!conns.find((c) => c.id === card);
  useEffect(() => {
    if (card && shown) document.getElementById(`c-${card}`)?.scrollIntoView({ block: 'center' });
  }, [card, shown]);

  const start = async (name: string, body: Row, oauth: boolean) => {
    const j = await act(name, { ...body, requestId: rid() }, oauth ? 'connect.waiting' : 'connect.checking');
    if (!j) return null;
    setGoing(oauth ? j.id : null);
    go(`?card=${j.id}`);
    return j;
  };
  const result = sp.get('result');
  return (
    <>
      <PageHead
        title={t('connect.title')}
        sub={
          <>
            <A to="settings">{t('nav.settings')}</A> · {t('connect.sub')}
          </>
        }
      >
        {space === 'sandbox' && <span className="badge warn">{t('connect.demo')}</span>}
        {adding ? (
          <button className="btn" onClick={() => go('')}>
            {t('connect.back')}
          </button>
        ) : (
          <button className="btn main" onClick={() => go('?add=1')}>
            {t('connect.add')}
          </button>
        )}
      </PageHead>
      <State of={r}>
        {d && (
          <>
            {d.vault && (
              <div className="note bad" role="alert">
                <b>{t('connect.vault_title')}</b>
                <p>{t(`error.${d.vault}`)}</p>
              </div>
            )}
            {result && <p className="note warn">{t(`conn_result.${result}`)}</p>}
            {adding ? (
              <AddPanel d={d} start={start} />
            ) : (
              <>
                <Basics b={d.basics} />
                <h2>{t('connect.existing')}</h2>
                {!conns.length && (
                  <div className="empty">
                    <p>{t('empty.connections')}</p>
                    <button className="btn main" onClick={() => go('?add=1')}>
                      {t('connect.add')}
                    </button>
                  </div>
                )}
                {conns
                  .filter((c) => c.status !== 'disconnected' || c.id === card)
                  .map((c) => (
                    <ConnCard key={c.id} x={c} d={d} hot={c.id === card} start={start} />
                  ))}
                <Readiness />
                {conns.some((c) => c.status === 'disconnected' && c.id !== card) && (
                  <p className="muted small">
                    {t('conn.disconnected')}: {join(conns.filter((c) => c.status === 'disconnected').map((c) => c.name))}
                  </p>
                )}
              </>
            )}
            {space === 'sandbox' && shell && !shell.accounts.length && !adding && (
              <Card>
                <p>{t('markets.seed_first')}</p>
                <div>
                  <SandboxStart />
                </div>
              </Card>
            )}
            {space === 'sandbox' &&
              !adding &&
              !!shell?.accounts.length &&
              conns.filter((c) => c.provider_key.startsWith('synthetic') && c.status !== 'disconnected').length < 2 && (
                <Card title={t('markets.demo_title')}>
                  <p>{t('markets.demo')}</p>
                  <div>
                    <button
                      className="btn"
                      disabled={busy}
                      onClick={async () => {
                        for (const [k, n] of [
                          ['synthetic_alpha', 'Alpha Feed'],
                          ['synthetic_beta', 'Beta Feed'],
                        ])
                          if (!conns.some((f) => f.provider_key === k && f.status !== 'disconnected'))
                            await act('connection.add', { provider_key: k, name: n, requestId: rid() });
                      }}
                    >
                      {t('markets.connect_both')}
                    </button>
                  </div>
                </Card>
              )}
          </>
        )}
      </State>
    </>
  );
}

function BasicLine({ x, market }: { x: Row; market?: string }) {
  const { t } = useT();
  return (
    <div className="row">
      <Badge v={x.state} k="conn" />
      <span>
        {market && <>{t(`market.${market}`)}: </>}
        {x.state === 'simulated'
          ? t('connect.simulated')
          : x.state === 'builtin'
            ? t('connect.builtin', { n: x.accounts })
            : x.state === 'server'
              ? t('connect.server', { name: x.name })
              : x.name}
      </span>
      {x.last_error && <span className="muted small">{t(`conn_error.${x.last_error}`)}</span>}
    </div>
  );
}
function Basics({ b }: { b: Row }) {
  const { t } = useT();
  const box = (k: string, body: ReactNode) => (
    <section className="card" data-basic={k}>
      <h3>{t(`connect.${k}`)}</h3>
      {body}
    </section>
  );
  return (
    <section aria-label={t('connect.basics')} className="three">
      {box('model', b.model ? <BasicLine x={b.model} /> : <p className="muted">{t('connect.none_model')}</p>)}
      {box(
        'data',
        b.feeds.length ? (
          b.feeds.map((f: Row) => <BasicLine key={f.exchange_id} x={f} market={f.exchange_id} />)
        ) : (
          <p className="muted">{t('connect.none_data')}</p>
        ),
      )}
      {box('paper', b.paper ? <BasicLine x={b.paper} /> : <p className="muted">{t('connect.none_paper')}</p>)}
    </section>
  );
}

/* ------------------------------------------------------------ add */
type Start = (name: string, body: Row, oauth: boolean) => Promise<Row | null>;
function AddPanel({ d, start }: { d: Row; start: Start }) {
  const { t, pick } = useT();
  const { space, shell } = useApp();
  const { act } = useAct();
  const sp = useSearchParams();
  const router = useRouter();
  const href = useHref();
  const [link, setLink] = useState('');
  const chosen = sp.get('provider');
  const [auth, setAuth] = useState('none');
  const p = (d.providers as Row[]).find((x) => x.key === chosen);
  const channels = p ? Object.keys(p.channels) : [];
  const channel = channels.includes(sp.get('channel') ?? '') ? sp.get('channel')! : channels[0];
  const choose = (k: string, ch?: string) => router.replace(href(`settings/connections?add=1&provider=${k}${ch ? `&channel=${ch}` : ''}`), { scroll: false });
  const host = (() => {
    try {
      return new URL(link.trim()).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const known = host && (d.providers as Row[]).find((x) => x.hosts.some((h: string) => host === h || host.endsWith(`.${h}`)));
  const other = space === 'sandbox' ? ['webhook_alerts', 'synthetic_alpha', 'synthetic_beta'] : ['webhook_alerts', 'file_import'];
  const markets = ((shell?.exchanges ?? []) as Row[]).map((e) => [e.id, pick(e, 'name')] as [string, string]);
  const oauth = channel === 'mcp' && (p?.key !== 'custom' || auth === 'oauth');
  const secrets = p ? keyFields(p, channel, auth) : [];
  const locked = !!d.vault && (oauth || secrets.length > 0);
  const tile = (k: string) => (
    <button key={k} type="button" className="tile" aria-pressed={chosen === k} onClick={() => choose(k)} data-provider={k}>
      <b>{t(`provider.${k}`)}</b>
      <span className="muted small">{t(`connect_provider.${k}`)}</span>
    </button>
  );
  return (
    <>
      <Card title={t('connect.pick')}>
        <div className="tiles">{(d.providers as Row[]).map((x) => tile(x.key))}</div>
        <details open={!!chosen && other.includes(chosen)}>
          <summary>{t('connect.others')}</summary>
          <div className="tiles">{other.map(tile)}</div>
        </details>
        <label className="field">
          <span>{t('connect.paste')}</span>
          <input dir="ltr" inputMode="url" name="link" value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" />
          {!host && <span className="muted small">{t('connect.paste_hint')}</span>}
        </label>
        {host && (
          <div className="row" role="status">
            <span>{known ? t('connect.recognised', { name: t(`provider.${known.key}`) }) : t('connect.not_recognised')}</span>
            <button type="button" className="btn" onClick={() => choose(known ? known.key : 'custom')}>
              {t(`provider.${known ? known.key : 'custom'}`)}
            </button>
          </div>
        )}
      </Card>
      {chosen && !p && (
        <Card title={t(`provider.${chosen}`)}>
          <Form
            key={chosen}
            fields={[{ k: 'name', def: chosen === 'synthetic_alpha' ? 'Alpha Feed' : chosen === 'synthetic_beta' ? 'Beta Feed' : '' }]}
            submit="connect.go"
            onSubmit={async (v) => {
              const j = await act('connection.add', { ...v, provider_key: chosen, requestId: rid() });
              if (j) router.push(href(`settings/connections?card=${j.id}`), { scroll: false });
              return j;
            }}
          />
        </Card>
      )}
      {p && (
        <Card
          title={t(`provider.${p.key}`)}
          extra={
            <span className="row small">
              {p.key_url && (
                <a href={p.key_url} target="_blank" rel="noreferrer">
                  {t('connect.where_key')}
                </a>
              )}
              {p.docs_url && (
                <a href={p.docs_url} target="_blank" rel="noreferrer">
                  {t('connect.docs')}
                </a>
              )}
            </span>
          }
        >
          {p.restricted && <p className="note warn">{t('connect.restricted')}</p>}
          {space === 'sandbox' && (
            <p className="note small">
              {t('connect.demo_note')}
              {p.key === 'custom' && <> {t('connect.demo_custom')}</>}
            </p>
          )}
          {channels.length > 1 && (
            <div className="row" role="group" aria-label={t('connect.channel')}>
              {channels.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`btn ${c === channel ? 'main' : ''}`}
                  aria-pressed={c === channel}
                  onClick={() => {
                    if (c === 'api' && auth === 'oauth') setAuth('none');
                    choose(p.key, c);
                  }}
                >
                  {t(`connect.${c}${p.key === 'custom' ? '_custom' : ''}`)}
                </button>
              ))}
            </div>
          )}
          {p.key === 'custom' && (
            <label className="field">
              <span>{t('field.auth')}</span>
              <select name="auth" value={auth} onChange={(e) => setAuth(e.target.value)}>
                {(channel === 'mcp' ? ['none', 'oauth', 'bearer', 'key'] : ['none', 'bearer', 'key']).map((a) => (
                  <option key={a} value={a}>
                    {t(`auth_kind.${a}`)}
                  </option>
                ))}
              </select>
            </label>
          )}
          {p.key === 'custom' && channel === 'api' && (
            <p className="muted small">{t('connect.map_note', { symbol: '{symbol}', from: '{from}', to: '{to}', interval: '{interval}' })}</p>
          )}
          <Form
            key={`${p.key}${channel}${auth}`}
            disabled={locked}
            why={locked ? `error.${d.vault}` : undefined}
            fields={[
              ...(p.key === 'custom' ? [{ k: 'endpoint', dir: 'ltr' as const, full: true, def: link.trim() }] : []),
              ...secrets,
              ...(p.key === 'custom' && auth === 'key' ? [{ k: 'auth_header', dir: 'ltr' as const, def: 'X-API-Key' }] : []),
              ...(p.key === 'custom' && channel === 'api'
                ? [{ k: 'exchange_id', type: 'select' as const, options: markets, label: 'col.market' }, { k: 'symbol', dir: 'ltr' as const }, ...MAP]
                : []),
            ]}
            submit={oauth ? 'connect.signin' : 'connect.go'}
            onSubmit={(v) => {
              const custom = p.key === 'custom';
              return start(
                'connect.add',
                {
                  provider_key: p.key,
                  channel,
                  creds: pickKeys(v),
                  ...(custom ? { endpoint: v.endpoint, auth, auth_header: v.auth_header } : {}),
                  ...(custom && channel === 'api' ? { api_map: mapOf(v), exchange_id: v.exchange_id, symbol: v.symbol } : {}),
                },
                oauth,
              );
            }}
          >
            {secrets.length > 0 && <p className="muted small full">{t('connect.keys_note')}</p>}
          </Form>
          {p.reviewed_on && <p className="muted small">{t('connect.reviewed', { day: p.reviewed_on })}</p>}
        </Card>
      )}
    </>
  );
}

/* ------------------------------------------------------------ one connection */
function Delay({ s, delayed }: { s: number | null; delayed?: boolean }) {
  const { t } = useT();
  if (s == null) return <span className="muted">{delayed === false ? t('connect.no_delay') : '—'}</span>;
  return <>{s < 60 ? t('connect.no_delay') : t('connect.minutes', { n: Math.round(s / 60) })}</>;
}
function ConnCard({ x, d, hot, start }: { x: Row; d: Row; hot: boolean; start: Start }) {
  const { t, join } = useT();
  const { space } = useApp();
  const { act, busy } = useAct();
  const router = useRouter();
  const href = useHref();
  const [open, setOpen] = useState<string | null>(null);
  const p = (d.providers as Row[]).find((k) => k.key === x.provider_key);
  const gone = x.status === 'disconnected';
  const quick = !!p;
  const caps = x.capabilities as Row;
  const roles = [...x.routes, ...x.roles] as Row[];
  const keyed = p ? keyFields(p, x.channel, x.auth_kind) : [];
  const fix = x.last_error && !gone && x.status !== 'suspended' ? (FIX[x.last_error] ?? 'recheck') : null;
  const lc = x.last_change as Row | null;
  const more =
    p &&
    Object.keys(p.channels).filter(
      (c) => p.key !== 'custom' && !(d.connections as Row[]).some((k) => k.provider_key === p.key && k.channel === c && k.status !== 'disconnected'),
    );
  const say = (r: Row) =>
    `${t(`conn_role.${r.role}`)}${r.exchange_id ? ` · ${t(`market.${r.exchange_id}`)}` : ''}${r.mode && r.mode !== 'any' ? ` · ${t(`conn_mode.${r.mode}`)}` : ''}`;
  const recheck = () => act('connection.test', { id: x.id, requestId: rid() }, 'connect.checking');
  const sign = () => start('connect.signin', { id: x.id }, true);
  const doFix: Record<string, () => void> = {
    recheck,
    rotate: () => setOpen('rotate'),
    signin: sign,
    map: () => setOpen('edit'),
    model: () => setOpen('use'),
    tool: () => setOpen('tools'),
    budget: () => router.push(href('settings')),
    account: () => router.push(href('portfolio')),
    policy: () => router.push(href('portfolio?tab=risk')),
    feed: () => router.push(href('settings/connections')),
    resume: () => act('connection.set', { id: x.id, op: 'resume' }),
  };
  // the map can only be corrected on a custom price API; elsewhere an unknown reply is retried
  const step = fix === 'map' && !(x.provider_key === 'custom' && x.channel === 'api') ? 'recheck' : fix;
  const toggle = (k: string, label = `connect.${k}`, cls = '') => (
    <button className={`btn ${cls}`} aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)}>
      {t(label)}
    </button>
  );
  const usable = x.status === 'connected' && x.kind !== 'alerts';
  return (
    <section className={`card ${hot ? 'hot' : ''}`} id={`c-${x.id}`} data-conn={x.provider_key} data-state={x.busy ? 'busy' : x.state} aria-label={x.name}>
      <div className="head">
        <h3>
          <bdi>{x.name}</bdi>{' '}
          {!x.name.includes(translate('en', `provider.${x.provider_key}`)) && <span className="muted small">{t(`provider.${x.provider_key}`)}</span>}
        </h3>
        <span className="row">
          {space === 'sandbox' && <span className="badge warn">{t('connect.demo')}</span>}
          {x.busy ? (
            <span className="badge" role="status">
              {t('connect.checking')}
            </span>
          ) : (
            <Badge v={x.state} k="conn" />
          )}
        </span>
      </div>
      {!x.busy &&
        lc &&
        (hot || lc.result === 'kept_old') &&
        ['kept_old', 'denied', 'cancelled', 'wrong_issuer', 'replaced', 'saved', 'revoked', 'erased'].includes(lc.result) && (
          <p className={`note ${['saved', 'replaced', 'revoked', 'erased'].includes(lc.result) ? '' : 'warn'}`} role="status">
            {t(`conn_result.${lc.result}`)} {lc.result === 'kept_old' && lc.reason && <span>({t(`conn_error.${lc.reason}`)})</span>}
          </p>
        )}
      {!x.busy && x.last_error && !gone && (
        <div className="row">
          <span>{t(`conn_error.${x.last_error}`)}</span>
          {step && doFix[step] ? (
            <button className="btn" disabled={busy} onClick={doFix[step]}>
              {t(`conn_fix.${step}`)}
            </button>
          ) : (
            step && <span className="muted">{t(`conn_fix.${step}`)}</span>
          )}
        </div>
      )}
      {x.authorize_url && !gone && (
        <div className="row">
          <a className="btn main" href={x.authorize_url}>
            {t('connect.continue')}
          </a>
          <button className="btn" disabled={busy} onClick={() => act('connect.cancel', { id: x.id })}>
            {t('connect.deny')}
          </button>
        </div>
      )}
      <Facts
        items={[
          [t('connect.account'), x.account_mask ? <bdi dir="ltr">{x.account_mask}</bdi> : '—'],
          [t('connect.role'), roles.length ? roles.map((r, i) => <div key={i}>{say(r)}</div>) : <span className="muted">{t('connect.no_role')}</span>],
          ...(x.kind === 'market_data'
            ? ([
                [t('connect.delay'), <Delay key="d" s={x.delay_seconds} delayed={x.last_ok_at ? caps.delayed : undefined} />],
                [t('connect.price_at'), <Time key="p" v={x.quote_at} />],
              ] as [ReactNode, ReactNode][])
            : []),
          [t('connect.last_ok'), <Time key="o" v={x.last_ok_at} />],
        ]}
      />
      {x.kind === 'market_data' && caps.markets?.length > 0 && (
        <p className="small muted">
          {t('connect.covers', { list: join(caps.markets.map((m: string) => t(`market.${m}`))) })}
          {caps.timeframes?.length > 0 && <> · {t('connect.frames', { list: join(caps.timeframes.map((f: string) => t(`tf.${f}`))) })}</>}
        </p>
      )}
      {p?.restricted && <p className="small muted">{t('connect.restricted')}</p>}
      {!gone && (
        <>
          <div className="row">
            {x.status === 'suspended' ? (
              <button className="btn" disabled={busy} onClick={doFix.resume}>
                {t('connect.resume')}
              </button>
            ) : (
              <>
                <button className="btn" disabled={busy || x.busy} onClick={recheck}>
                  {t('connect.check')}
                </button>
                {usable && quick && toggle('use', 'connect.use_it', roles.length ? '' : 'main')}
              </>
            )}
            {quick && toggle('edit')}
            {keyed.length > 0 && toggle('rotate')}
            {x.auth_kind === 'oauth' && x.status !== 'suspended' && (
              <button className="btn" disabled={busy || x.busy || !!d.vault} onClick={sign}>
                {t('connect.renew')}
              </button>
            )}
            {x.tools.length > 0 && toggle('tools')}
            {x.status !== 'suspended' && (
              <button className="btn" disabled={busy} onClick={() => act('connection.set', { id: x.id, op: 'suspend' })}>
                {t('connect.suspend')}
              </button>
            )}
            {toggle('end', 'connect.end', 'stop')}
            <A className="btn" to={`markets/${x.id}`}>
              {t('connect.details')}
            </A>
            {more && more.length > 0 && (
              <A className="btn" to={`settings/connections?add=1&provider=${p!.key}&channel=${more[0]}`}>
                {t('connect.add_channel')}: {t(`connect.${more[0]}`)}
              </A>
            )}
          </div>
          {open === 'use' && <Use x={x} />}
          {open === 'edit' && (
            <Form
              fields={[
                { k: 'name', def: x.name },
                ...(x.provider_key === 'custom' && x.channel === 'api' ? MAP.map((f) => ({ ...f, def: x.api_map[f.k] ?? '' })) : []),
              ]}
              submit="ui.save"
              onSubmit={async (v) => {
                const j = await act('connect.edit', { id: x.id, name: v.name, requestId: rid(), ...(v.path ? { api_map: mapOf(v) } : {}) });
                if (j) setOpen(null);
                return j;
              }}
            />
          )}
          {open === 'rotate' && (
            <>
              <p className="muted small">{t('connect.rotate_note')}</p>
              <Form
                fields={keyed}
                submit="connect.go"
                disabled={!!d.vault}
                why={d.vault ? `error.${d.vault}` : undefined}
                onSubmit={async (v) => {
                  const j = await act('connect.rotate', { id: x.id, creds: pickKeys(v), requestId: rid() }, 'connect.checking');
                  if (j) {
                    setOpen(null);
                    router.replace(href(`settings/connections?card=${x.id}`), { scroll: false });
                  }
                  return j;
                }}
              />
            </>
          )}
          {open === 'tools' && <Tools x={x} />}
          {open === 'end' && <End x={x} close={() => setOpen(null)} />}
        </>
      )}
    </section>
  );
}

function Use({ x }: { x: Row }) {
  const { t, join } = useT();
  const { act, busy } = useAct();
  const markets = (x.capabilities.markets ?? []) as string[];
  const roles = [...x.routes, ...x.roles] as Row[];
  const has = (role: string) => roles.some((r) => r.role === role);
  const give = (role: string, label: string) =>
    !has(role) && (
      <div>
        <button className="btn main" disabled={busy} onClick={() => act('connect.role', { id: x.id, role, on: true })}>
          {t(label)}
        </button>
      </div>
    );
  return (
    <div className="stack panel">
      {x.kind === 'model' && (
        <>
          <Form
            key={`${x.model?.name}`}
            fields={[
              { k: 'name', label: 'connect.choose_model', type: 'select', options: x.models.map((m: string) => [m, m]), def: x.model?.name },
              { k: 'usd_in', type: 'number', def: x.model?.usd_in ?? '' },
              { k: 'usd_out', type: 'number', def: x.model?.usd_out ?? '' },
            ]}
            submit="ui.save"
            onSubmit={(v) => act('connect.model', { id: x.id, ...v, requestId: rid() })}
          />
          <p className="muted small">{t('connect.price_note')}</p>
          {give('model', 'connect.use_model')}
        </>
      )}
      {x.kind === 'paper' && give('paper', 'connect.use_paper')}
      {x.kind === 'research' && give('research', 'connect.use_research')}
      {x.kind === 'market_data' && markets.length > 0 && (
        <>
          {!roles.length && (
            <p>
              {t('connect.suggest')}: {t('connect.use_data', { market: join(markets.map((m) => t(`market.${m}`))) })}
            </p>
          )}
          <Form
            fields={[
              { k: 'exchange_id', type: 'select', label: 'col.market', options: markets.map((m) => [m, t(`market.${m}`)]) },
              { k: 'role', type: 'select', options: ['market_data', 'backup'].map((r) => [r, t(`conn_role.${r}`)]) },
              { k: 'mode', type: 'select', options: ['any', 'monitor', 'replay'].map((r) => [r, t(`conn_mode.${r}`)]) },
            ]}
            submit="connect.assign"
            onSubmit={(v) => act('connect.role', { id: x.id, ...v, on: true })}
          />
        </>
      )}
      {roles.map((r, i) => (
        <div className="row" key={i}>
          <span>
            {t(`conn_role.${r.role}`)}
            {r.exchange_id && <> · {t(`market.${r.exchange_id}`)}</>}
            {r.mode && <> · {t(`conn_mode.${r.mode}`)}</>}
          </span>
          <button
            className="btn"
            disabled={busy}
            onClick={() => act('connect.role', { id: x.id, role: r.role, exchange_id: r.exchange_id, mode: r.mode ?? 'any', on: false })}
          >
            {t('connect.remove')}
          </button>
        </div>
      ))}
    </div>
  );
}

function Tools({ x }: { x: Row }) {
  const { t } = useT();
  const { act } = useAct();
  const reading = (x.tools as Row[]).filter((k) => k.read_only && !k.mirrored);
  const [name, setName] = useState<string>(x.check_tool?.name ?? reading[0]?.name ?? '');
  const tool = reading.find((k) => k.name === name);
  return (
    <div className="stack panel">
      <ul className="stack">
        {(x.tools as Row[]).map((k) => (
          <li key={k.name} className="row">
            <bdi dir="ltr">{k.name}</bdi>
            <span className={`badge ${k.allowed ? 'good' : 'off'}`}>{t(k.allowed ? 'connect.tool_ok' : 'connect.tool_no')}</span>
          </li>
        ))}
      </ul>
      {x.provider_key === 'custom' && reading.length > 0 && (
        <>
          <label className="field">
            <span>{t('connect.choose_tool')}</span>
            <select name="tool" value={name} onChange={(e) => setName(e.target.value)}>
              {reading.map((k) => (
                <option key={k.name}>{k.name}</option>
              ))}
            </select>
          </label>
          <Form
            key={name}
            fields={(tool?.required ?? []).map((k: string) => ({ k: `arg_${k}`, raw: k, dir: 'ltr' as const }))}
            submit="connect.go"
            onSubmit={(v) =>
              act('connect.tool', {
                id: x.id,
                tool: name,
                args: Object.fromEntries(Object.entries(v).map(([k, s]) => [k.slice(4), String(s)])),
                requestId: rid(),
              })
            }
          />
        </>
      )}
    </div>
  );
}

function End({ x, close }: { x: Row; close: () => void }) {
  const { t, strat } = useT();
  const { act } = useAct();
  const r = useApi(`connect/impact/${x.id}`);
  const d = r.data;
  const market = (m: string) => t(`market.${m}`);
  const list = d
    ? [
        ...d.routes.map((k: Row) => t('connect.end_route', { market: market(k.exchange_id), role: t(`conn_role.${k.role}`) })),
        ...d.roles.map((k: Row) => t(`conn_role.${k.role}`)),
        ...d.sessions.map((k: Row) => t('connect.end_session', { market: market(k.exchange_id) })),
        ...d.schedules.map((k: Row) => t('connect.end_schedule', { market: market(k.exchange_id) })),
        ...d.strategies.map((k: Row) => t('connect.end_strategy', { name: strat(k), market: market(k.exchange_id) })),
      ]
    : [];
  return (
    <div className="stack panel" role="group" aria-label={t('connect.end_title')}>
      <h4>{t('connect.end_title')}</h4>
      <State of={r}>
        {d && (
          <>
            {list.length ? (
              <>
                <p>{t('connect.end_effect')}</p>
                <ul className="bullets">
                  {list.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              </>
            ) : (
              <p>{t('connect.end_none')}</p>
            )}
            <p className="muted small">{t('connect.end_keep')}</p>
            <Form
              fields={
                d.replacements.length && (d.routes.length || d.roles.length)
                  ? [
                      {
                        k: 'replacement_id',
                        type: 'select',
                        req: false,
                        label: 'connect.replace_with',
                        options: d.replacements.map((k: Row) => [k.id, k.name]),
                      },
                    ]
                  : []
              }
              submit="connect.end"
              onSubmit={async (v) => {
                const j = await act('connect.end', { id: x.id, replacement_id: v.replacement_id ?? null, requestId: rid() });
                if (j) close();
                return j;
              }}
            >
              <button type="button" className="btn" onClick={close}>
                {t('ui.close')}
              </button>
            </Form>
          </>
        )}
      </State>
    </div>
  );
}

/* ------------------------------------------------------------ session readiness */
export function Readiness() {
  const { t, pick, join, strat } = useT();
  const sp = useSearchParams();
  const [on, setOn] = useState(false);
  const market = sp.get('market') ?? '';
  const r = useApi(on ? `connect/ready?market=${market}` : null);
  const why = (list: string[], ok: string) =>
    list.length ? (
      <ul className="bullets">
        {list.map((k) => (
          <li key={k}>{t(`ready_why.${k}`)}</li>
        ))}
      </ul>
    ) : (
      <span>{t(ok)}</span>
    );
  const tf = (xs: string[]) => (xs.length ? join(xs.map((x) => t(`tf.${x}`))) : '—');
  return (
    <Card
      title={t('connect.ready_title')}
      id="ready"
      extra={
        <button className="btn" onClick={() => (on ? r.reload() : setOn(true))}>
          {t('connect.ready_go')}
        </button>
      }
    >
      <p className="muted small">{t('connect.ready_note')}</p>
      {on && (
        <State of={r}>
          {(r.data?.markets ?? []).map((m: Row) => {
            const hurt = (m.strategies as Row[]).filter((s) => s.missing.length);
            return (
              <section key={m.id} className="panel stack" data-ready={m.id}>
                <div className="head">
                  <h3>{pick(m, 'name')}</h3>
                  <span className="row">
                    <span className={`badge ${m.monitor.length ? 'warn' : 'good'}`} data-kind="monitor">
                      {t('connect.monitoring')}: {t(m.monitor.length ? 'connect.not_ok' : 'connect.ok')}
                    </span>
                    <span className={`badge ${m.paper.length ? 'warn' : 'good'}`} data-kind="paper">
                      {t('connect.paper_ready')}: {t(m.paper.length ? 'connect.not_ok' : 'connect.ok_paper')}
                    </span>
                  </span>
                </div>
                <Facts
                  items={[
                    [
                      t('connect.source'),
                      m.source ? (
                        <span className="row">
                          <A to={`settings/connections?card=${m.source.id}`}>{m.source.name}</A> <Badge v={m.source.state} k="conn" />
                        </span>
                      ) : (
                        '—'
                      ),
                    ],
                    [t('connect.price_at'), <Time key="t" v={m.last_price_at} tz={m.tz} zone />],
                    [t('connect.delay'), <Delay key="d" s={m.delay_seconds} delayed={m.source ? false : undefined} />],
                    [t('connect.needed'), tf(m.need)],
                    [t('connect.available'), tf(m.have)],
                    [t('connect.wallet'), m.account ? <bdi>{m.account.name}</bdi> : '—'],
                    [t('connect.policy'), m.policy ? t('connect.policy_v', { v: m.policy.version }) : '—'],
                  ]}
                />
                <div className="two">
                  <div>
                    <h4>{t('connect.monitoring')}</h4>
                    {why(m.monitor, 'connect.ok')}
                  </div>
                  <div>
                    <h4>{t('connect.paper_ready')}</h4>
                    {why(m.paper, 'connect.ok_paper')}
                  </div>
                </div>
                {hurt.length > 0 && (
                  <div>
                    <p>{t('connect.affected', { tf: tf([...new Set(hurt.flatMap((s) => s.missing as string[]))]) })}</p>
                    <ul className="bullets">
                      {hurt.map((s) => (
                        <li key={s.id}>
                          <A to={`strategies/${s.id}`}>{strat(s)}</A>
                        </li>
                      ))}
                    </ul>
                    <p className="muted small">{t('connect.still')}</p>
                  </div>
                )}
              </section>
            );
          })}
        </State>
      )}
    </Card>
  );
}
