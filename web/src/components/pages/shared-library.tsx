'use client';
import { useState } from 'react';
import { A, Badge, Card, State, useAct, useApi, useT, type Row } from '../core';
import { List, Plain } from '../table';

const RIGHTS = ['owned', 'licensed', 'permitted', 'public_domain'];

/** Everything in the library in one search: lessons, units, case studies and proposed experiments. */
export function SharedLibrary() {
  const { t } = useT();
  const r = useApi<{ collections: Row[] }>('library', 5000);
  return (
    <>
      <p className="muted">{t('shared.note')}</p>
      <State of={r}>
        {r.data?.collections.map((c) => (
          <Collection key={c.collection} c={c} />
        ))}
      </State>
      <List
        name="library"
        search
        accept={['lesson']}
        filters={[
          { k: 'collection', opts: ['AA', 'RAY'], dict: 'collection' },
          { k: 'kind', opts: ['lesson', 'concept', 'rule', 'exception', 'case', 'experiment'], dict: 'library_kind' },
          { k: 'review', opts: ['pending', 'accepted', 'rejected', 'needs_work'], dict: 'review' },
        ]}
        link={(x) => `library/${x.item_id}`}
        cols={[
          { k: 'title', as: 'pick:title' },
          { k: 'kind', as: 'code:library_kind' },
          { k: 'lesson', cell: (x) => <bdi>{x.lesson ?? '—'}</bdi> },
          { k: 'basis', cell: (x) => <Basis v={x.basis} /> },
          { k: 'review', cell: (x) => (x.review ? <Badge v={x.review} k="review" /> : x.kind === 'experiment' ? t('shared.not_run') : '—'), sort: true },
        ]}
      />
    </>
  );
}

function Collection({ c }: { c: Row }) {
  const { t } = useT();
  const { act, busy } = useAct();
  const [rights, setRights] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const waiting = c.pending > 0 || c.rights?.unknown > 0;
  return (
    <Card title={t(`collection.${c.collection}`)} id={`collection-${c.collection}`}>
      <p className="note">{t(c.collection === 'AA' ? 'shared.foundation' : 'shared.complementary')}</p>
      <dl className="facts">
        {['lessons', 'units', 'links', 'cases', 'experiments', 'citations', 'released'].map((k) => (
          <div key={k}>
            <dt>{t(`shared.${k}`)}</dt>
            <dd>
              <bdi className="num" data-testid={`shared-${k}`}>
                {c[k]}
              </bdi>
            </dd>
          </div>
        ))}
      </dl>
      {c.gaps?.length > 0 && (
        <p className="note warn">
          {t('shared.gaps')}{' '}
          {(c.gaps as Row[]).map((g) => (
            <span key={g.id}>
              <A to={`library/${g.id}`}>
                <bdi>{g.code}</bdi>
              </A>{' '}
              <span className="small">
                <bdi>{g.gap}</bdi>
              </span>
              {'. '}
            </span>
          ))}
        </p>
      )}
      {waiting && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void act('library.approve', { collection: c.collection, rights, reviewed });
          }}
        >
          <h3>{t('shared.approve_title', { n: c.pending })}</h3>
          <p className="muted">{t('shared.approve_note')}</p>
          <label>
            {t('col.rights')}{' '}
            <select name="rights" required value={rights} onChange={(e) => setRights(e.target.value)}>
              <option value="">{t('shared.choose')}</option>
              {RIGHTS.map((r) => (
                <option key={r} value={r}>
                  {t(`rights.${r}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" name="reviewed" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} /> {t('shared.reviewed')}
          </label>
          <div>
            <button className="btn main" disabled={busy || !rights || !reviewed}>
              {t('shared.approve')}
            </button>
          </div>
        </form>
      )}
    </Card>
  );
}

/** What a unit rests on, in words. One tag can hold several letters. */
export function Basis({ v }: { v?: string | null }) {
  const { t, join } = useT();
  return <>{v ? join(v.split('/').map((x) => t(`basis.${x}`))) : '—'}</>;
}

/** The place of one entry inside its collection. */
export function Connected({ c }: { c: Row }) {
  const { t } = useT();
  if (!c?.about?.collection) return null;
  const table = (rows: Row[], title: string) =>
    rows.length > 0 && (
      <Card title={`${t(title)} (${rows.length})`}>
        <Plain
          rows={rows}
          link={(x) => `library/${x.id}`}
          cols={[
            { k: 'title', as: 'pick:title' },
            { k: 'basis', cell: (x) => <Basis v={x.basis} /> },
          ]}
        />
      </Card>
    );
  const records = (kind: string) => (c.records as Row[]).filter((r) => r.kind === kind);
  return (
    <>
      <p className="note">
        {t(c.about.collection === 'AA' ? 'shared.from_foundation' : 'shared.from', { collection: c.about.collection })}{' '}
        {c.about.basis && <Basis v={c.about.basis} />}
        {c.about.gap && (
          <>
            {' '}
            {t('shared.gaps')} <bdi>{c.about.gap}</bdi>
          </>
        )}
      </p>
      {table(c.units, 'shared.units')}
      {table(c.links, 'shared.depends')}
      {table(c.linked, 'shared.needed_by')}
      {['case', 'experiment'].map(
        (kind) =>
          records(kind).length > 0 && (
            <Card key={kind} title={`${t(`shared.${kind}s`)} (${records(kind).length})`}>
              {kind === 'experiment' && <p className="muted">{t('shared.not_run_note')}</p>}
              <ul className="stack">
                {records(kind).map((r) => (
                  <li key={r.id} dir="auto" style={{ overflowWrap: 'anywhere' }}>
                    {r.body}
                  </li>
                ))}
              </ul>
            </Card>
          ),
      )}
    </>
  );
}
