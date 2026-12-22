'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { A, Badge, Card, Empty, Facts, Fold, Form, PageHead, State, Time, WithReason, rid, useAct, useApi, useApp, useT, type Row } from '../core';
import { List, Plain, Tabs } from '../table';
import { SandboxStart } from './overview';

const CAPS = ['historical', 'live', 'delayed', 'alerts', 'account_read', 'paper'];

export function MarketsPage() {
  const { t, pick } = useT();
  const { shell, space } = useApp();
  const { act, busy } = useAct();
  const sp = useSearchParams();
  const tab = sp.get('tab') ?? 'connections';
  const inst = useApi('list/instruments?size=500');
  const kinds = space === 'sandbox' ? ['synthetic_alpha', 'synthetic_beta', 'webhook_alerts'] : ['file_import', 'webhook_alerts'];
  const ex = (shell?.exchanges ?? []) as Row[];
  const conns = (shell?.connections ?? []) as Row[];
  const feeds = conns.filter((c) => c.kind === 'market_data' && c.status !== 'disconnected');
  const both = async () => {
    for (const [k, n] of [
      ['synthetic_alpha', 'Alpha Feed'],
      ['synthetic_beta', 'Beta Feed'],
    ])
      if (!feeds.some((f) => f.provider_key === k)) await act('connection.add', { provider_key: k, name: n, requestId: rid() });
  };
  return (
    <>
      <PageHead title={t('nav.markets')} sub={t('markets.sub')} />
      <Tabs tabs={['connections', 'instruments', 'routing', 'incidents', 'calendar']} dict="markets_tab" />
      {tab === 'connections' && (
        <>
          {space === 'sandbox' && inst.data?.total === 0 && (
            <Card>
              <p>{t('markets.seed_first')}</p>
              <div>
                <SandboxStart />
              </div>
            </Card>
          )}
          {space === 'sandbox' && !!inst.data?.total && feeds.length < 2 && (
            <Card title={t('markets.demo_title')}>
              <p>{t('markets.demo')}</p>
              <div>
                <button className="btn main" disabled={busy} onClick={both}>
                  {t('markets.connect_both')}
                </button>
              </div>
            </Card>
          )}
          <List
            name="connections"
            link={(x) => `markets/${x.id}`}
            actions={(x) => <ConnButtons x={x} />}
            cols={[
              { k: 'name' },
              { k: 'provider_key', as: 'code:provider' },
              { k: 'status', as: 'badge:conn' },
              { k: 'caps', label: 'col.capabilities', cell: (x) => <Caps c={x.capabilities} /> },
              { k: 'last_ok_at', as: 'time' },
              { k: 'last_error', as: 'code:conn_error' },
            ]}
          />
          <Fold k="markets.add" open={sp.get('add') === '1'}>
            <Form
              fields={[{ k: 'provider_key', type: 'select', options: kinds.map((k) => [k, t(`provider.${k}`)]) }, { k: 'name' }]}
              submit="markets.add"
              onSubmit={(v) => act('connection.add', { ...v, requestId: rid() })}
            />
            <p className="small muted">{t('markets.add_note')}</p>
          </Fold>
          {space === 'work' && <ImportCard feeds={feeds} instruments={(inst.data?.rows as Row[]) ?? []} />}
        </>
      )}
      {tab === 'instruments' && (
        <>
          <List
            name="instruments"
            search
            cols={[
              { k: 'symbol', sort: true },
              { k: 'name', as: 'pick:name' },
              { k: 'exchange_id', as: 'market', label: 'col.market', sort: true },
              { k: 'currency' },
              { k: 'tick', as: 'num:4' },
              { k: 'lot', as: 'num:4' },
              { k: 'candles', as: 'num:0' },
              { k: 'last_candle', as: 'time' },
            ]}
          />
          <Fold k="instrument.add">
            <Form
              fields={[
                { k: 'exchange_id', type: 'select', options: ex.map((e) => [e.id, pick(e, 'name')]), label: 'col.market' },
                { k: 'symbol', dir: 'ltr' },
                { k: 'name_ar' },
                { k: 'name_en', dir: 'ltr' },
                { k: 'tick', type: 'number', req: false },
                { k: 'lot', type: 'number', req: false },
              ]}
              submit="instrument.add"
              onSubmit={(v) => act('instrument.add', v)}
            />
          </Fold>
        </>
      )}
      {tab === 'routing' && (
        <Card title={t('markets_tab.routing')}>
          <p className="muted">{t('routing.note')}</p>
          {ex.map((e) => (
            <Routing key={e.id + e.primary_id + e.fallback_id} e={e} feeds={feeds} />
          ))}
        </Card>
      )}
      {tab === 'incidents' && (
        <List
          name="incidents"
          filters={[{ k: 'kind', opts: ['gap', 'conflict', 'stale', 'outage', 'switch', 'late', 'calendar'], dict: 'incident' }]}
          cols={[
            { k: 'kind', as: 'code:incident' },
            { k: 'exchange_id', as: 'market', label: 'col.market' },
            { k: 'symbol' },
            { k: 'connection' },
            { k: 'opened_at', as: 'time', sort: true },
            { k: 'resolved_at', as: 'time' },
            { k: 'run_id', label: 'col.session', cell: (x) => (x.run_id ? <A to={`sessions/${x.run_id}`}>{t('ui.open')}</A> : '—') },
          ]}
        />
      )}
      {tab === 'calendar' &&
        ex.map((e) => (
          <Card key={e.id} title={pick(e, 'name')} extra={<Badge v={e.calendar_status} k="calendar" />}>
            <Facts
              items={[
                [
                  t('col.hours'),
                  e.continuous ? (
                    t('schedule.continuous')
                  ) : (
                    <bdi key="h" className="num">
                      {e.open_time.slice(0, 5)}–{e.close_time.slice(0, 5)}
                    </bdi>
                  ),
                ],
                [t('col.tz'), <bdi key="z">{e.tz}</bdi>],
                [t('col.currency'), e.currency],
                [t('calendar.now'), <Time key="n" v={shell!.now} tz={e.tz} zone />],
              ]}
            />
            <Plain
              rows={(e.days ?? []).map((d: Row) => ({ ...d, id: d.day }))}
              cols={[{ k: 'day', as: 'day' }, { k: 'kind', as: 'code:day_kind' }, { k: 'name', as: 'pick:name' }, { k: 'source' }]}
              empty="holidays"
            />
          </Card>
        ))}
    </>
  );
}

function Caps({ c }: { c: Row }) {
  const { t, join } = useT();
  const on = CAPS.filter((k) => c?.[k]);
  return on.length ? <>{join(on.map((k) => t(`cap.${k}`)))}</> : <span className="muted">{t('cap.none')}</span>;
}
function ConnButtons({ x }: { x: Row }) {
  const { act, busy } = useAct();
  const { t } = useT();
  const b = (op: string, cls = '') => (
    <button key={op} className={`btn ${cls}`} disabled={busy} onClick={() => act('connection.set', { id: x.id, op })}>
      {t(`op.${op}`)}
    </button>
  );
  if (x.status === 'disconnected') return <span className="muted">—</span>;
  return (
    <span className="row">
      {x.status === 'suspended' ? (
        b('resume')
      ) : (
        <>
          <button className="btn" disabled={busy} onClick={() => act('connection.test', { id: x.id, requestId: rid() })}>
            {t('op.test')}
          </button>
          {b('suspend')}
        </>
      )}
      {x.provider_key.startsWith('synthetic') && (x.fault ? b('repair') : b('break'))}
    </span>
  );
}
function Routing({ e, feeds }: { e: Row; feeds: Row[] }) {
  const { t, pick } = useT();
  const { act, busy } = useAct();
  const [p, setP] = useState(e.primary_id ?? '');
  const [f, setF] = useState(e.fallback_id ?? '');
  return (
    <div className="row">
      <b style={{ minWidth: 190 }}>{pick(e, 'name')}</b>
      {(
        [
          ['primary', p, setP],
          ['fallback', f, setF],
        ] as const
      ).map(([k, v, s]) => (
        <label key={k} className="row small">
          {t(`routing.${k}`)}
          <select value={v} onChange={(x) => s(x.target.value)}>
            <option value="">—</option>
            {feeds.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      ))}
      <button className="btn" disabled={busy || !p || p === f} onClick={() => act('route.set', { exchange_id: e.id, primary_id: p, fallback_id: f || null })}>
        {t('ui.save')}
      </button>
    </div>
  );
}
function ImportCard({ feeds, instruments }: { feeds: Row[]; instruments: Row[] }) {
  const { t } = useT();
  const { act } = useAct();
  const files = feeds.filter((f) => f.provider_key === 'file_import');
  const why = !files.length ? 'import.need_connection' : !instruments.length ? 'import.need_instrument' : undefined;
  return (
    <Fold k="import.title">
      <p className="muted">{t('import.note')}</p>
      <pre dir="ltr" className="note small" style={{ overflowX: 'auto' }}>
        time,open,high,low,close,volume{'\n'}2026-11-17T09:30:00-05:00,10.10,10.25,10.05,10.20,15000
      </pre>
      <Form
        disabled={!!why}
        why={why}
        submit="import.go"
        onSubmit={(v) => act('candles.import', { ...v, requestId: rid() })}
        fields={[
          { k: 'connection_id', type: 'select', label: 'field.connection', options: files.map((f) => [f.id, f.name]) },
          { k: 'instrument_id', type: 'select', label: 'field.instrument', options: instruments.map((i) => [i.id, `${i.symbol} · ${i.exchange_id}`]) },
          {
            k: 'tf',
            type: 'select',
            options: [
              ['5m', t('tf.5m')],
              ['1d', t('tf.1d')],
            ],
          },
          { k: 'csv', type: 'file' },
        ]}
      />
    </Fold>
  );
}

export function ConnectionPage({ id }: { id: string }) {
  const { t } = useT();
  const { shell } = useApp();
  const { act, busy } = useAct();
  const r = useApi(`item/connection/${id}`, 4000);
  const [hook, setHook] = useState<Row | null>(null);
  const d = r.data;
  const stopped = (shell?.kills ?? []).some((k: Row) => k.connection_id === id);
  return (
    <State of={r}>
      {d && (
        <>
          <PageHead title={d.connection.name} sub={t(`provider.${d.connection.provider_key}`)}>
            <Badge v={d.connection.status} k="conn" />
            <ConnButtons x={d.connection} />
          </PageHead>
          <Card title={t('conn.health')}>
            <Facts
              items={[
                [t('col.last_ok_at'), <Time key="a" v={d.connection.last_ok_at} />],
                [t('col.last_checked_at'), <Time key="b" v={d.connection.last_checked_at} />],
                [t('col.last_error'), d.connection.last_error ? t(`conn_error.${d.connection.last_error}`) : '—'],
                [t('conn.requests'), d.connection.requests],
                [t('conn.limit'), d.connection.capabilities.rate_limit_per_min ?? '—'],
              ]}
            />
            <div className="scroll">
              <table>
                <tbody>
                  {CAPS.map((k) => (
                    <tr key={k}>
                      <th scope="row">{t(`cap.${k}`)}</th>
                      <td>{d.connection.capabilities[k] === undefined ? t('cap.unknown') : t(d.connection.capabilities[k] ? 'ui.yes' : 'ui.no')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
          <Card title={t('kill.connection')} extra={<Badge v={stopped ? 'critical' : 'ok'} k="kill_state" />}>
            <p className="muted">{t('kill.connection_note')}</p>
            <div className="row">
              <WithReason
                label={stopped ? 'kill.release' : 'kill.stop'}
                tone={stopped ? '' : 'stop'}
                onGo={(reason) => act('kill.set', { connection_id: id, active: !stopped, reason })}
              />
              <button
                className="btn stop"
                disabled={busy || d.connection.status === 'disconnected'}
                onClick={() => act('connection.set', { id, op: 'disconnect' })}
              >
                {t('op.disconnect')}
              </button>
            </div>
          </Card>
          {d.connection.kind === 'alerts' ? (
            <Card title={t('hook.title')}>
              <p>{t('hook.note')}</p>
              {hook ? (
                <>
                  <p className="note warn">{t('hook.once')}</p>
                  <Facts
                    items={[
                      [
                        t('hook.address'),
                        <bdi key="p" dir="ltr">
                          {hook.path}
                        </bdi>,
                      ],
                      [
                        t('hook.secret'),
                        <bdi key="s" dir="ltr">
                          {hook.secret}
                        </bdi>,
                      ],
                    ]}
                  />
                </>
              ) : (
                <div>
                  <button className="btn" disabled={busy} onClick={async () => setHook(await act('webhook.secret', { id }, 'hook.shown'))}>
                    {t('hook.show')}
                  </button>
                </div>
              )}
              <Plain
                rows={d.events.map((e: Row) => ({ ...e, id: e.event_key, symbol: e.payload.symbol, message: e.payload.message }))}
                cols={[{ k: 'id', label: 'col.event_key' }, { k: 'symbol' }, { k: 'message' }, { k: 'event_at', as: 'time' }]}
                empty="events"
              />
            </Card>
          ) : (
            <>
              <Card title={t('conn.symbols')}>
                <Plain
                  rows={d.aliases}
                  cols={[{ k: 'symbol' }, { k: 'exchange_id', as: 'market', label: 'col.market' }, { k: 'provider_symbol' }]}
                  empty="instruments"
                />
              </Card>
              <Card title={t('markets_tab.incidents')}>
                <Plain
                  rows={d.incidents}
                  cols={[
                    { k: 'kind', as: 'code:incident' },
                    { k: 'exchange_id', as: 'market', label: 'col.market' },
                    { k: 'symbol' },
                    { k: 'opened_at', as: 'time' },
                    { k: 'resolved_at', as: 'time' },
                  ]}
                  empty="incidents"
                />
              </Card>
            </>
          )}
          {!d.connection.last_checked_at && <Empty k="untested" />}
        </>
      )}
    </State>
  );
}
