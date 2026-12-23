'use client';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';
import {
  A,
  Author,
  Badge,
  Card,
  Empty,
  Facts,
  Fold,
  Form,
  PageHead,
  State,
  Time,
  WithReason,
  rid,
  useAct,
  useApi,
  useApp,
  useT,
  type FieldDef,
  type Row,
} from '../core';
import { List, Plain, Tabs } from '../table';
import { Connected, SharedLibrary } from './shared-library';
import { IMAGE_FILES, RECORDINGS, TEXT_FILES, clock, decode, ext, readLesson, stem } from '@/lib/lesson-file';

const KINDS = ['lesson', 'concept', 'rule', 'exception', 'hypothesis'];
const RIGHTS = ['owned', 'licensed', 'permitted', 'public_domain', 'unknown'];

export function LibraryPage() {
  const { t } = useT();
  const sp = useSearchParams();
  const tab = sp.get('tab') ?? 'sources';
  return (
    <>
      <PageHead title={t('nav.library')} sub={t('library.sub')} />
      <Tabs tabs={['sources', 'shared', ...KINDS, 'conflicts', 'coverage']} dict="library_tab" />
      {tab === 'shared' && <SharedLibrary />}
      {tab === 'sources' && (
        <>
          <Fold k="source.add" open={sp.get('add') === '1'}>
            <AddSource />
          </Fold>
          <Fold k="lesson_import.title" lazy>
            <ImportFiles />
          </Fold>
          <List
            name="sources"
            search
            filters={[
              { k: 'rights', opts: RIGHTS, dict: 'rights' },
              { k: 'availability', opts: ['stored', 'missing'], dict: 'availability' },
              { k: 'archived', opts: ['no', 'yes'], dict: 'archived' },
            ]}
            link={(x) => `library/source/${x.id}`}
            cols={[
              { k: 'title', sort: true },
              { k: 'author', sort: true },
              { k: 'rights', as: 'badge:rights' },
              { k: 'speaker', as: 'code:speaker' },
              { k: 'availability', as: 'badge:availability' },
              { k: 'version', as: 'num:0' },
              { k: 'created_at', as: 'time', sort: true },
            ]}
          />
        </>
      )}
      {KINDS.includes(tab) && (
        <>
          <Fold k="item.add">
            <AddItem kind={tab} />
          </Fold>
          <List
            key={tab}
            name="knowledge"
            fixed={{ kind: tab }}
            search
            accept={['approved', 'passed']}
            filters={[
              { k: 'review', opts: ['pending', 'accepted', 'rejected', 'needs_work'], dict: 'review' },
              { k: 'archived', opts: ['no', 'yes'], dict: 'archived' },
            ]}
            link={(x) => `library/${x.id}`}
            cols={[
              { k: 'title', as: 'pick:title' },
              { k: 'category', as: 'code:topic' },
              { k: 'review', as: 'badge:review', sort: true },
              { k: 'version', as: 'num:0' },
              { k: 'author_label', cell: (x) => <Author x={x} /> },
              { k: 'version_at', as: 'time', sort: true },
            ]}
          />
        </>
      )}
      {tab === 'conflicts' && <Conflicts />}
      {tab === 'coverage' && <Coverage />}
    </>
  );
}

const about = (t: (k: string) => string): FieldDef[] => [
  { k: 'author', hint: 'source.author_hint' },
  { k: 'origin', hint: 'source.origin_hint' },
  { k: 'rights', type: 'select', options: RIGHTS.map((r) => [r, t(`rights.${r}`)]) },
  { k: 'speaker', type: 'select', options: ['original', 'third_party'].map((r) => [r, t(`speaker.${r}`)]) },
  {
    k: 'lang',
    type: 'select',
    label: 'field.text_lang',
    options: [
      ['ar', t('langs.ar')],
      ['en', t('langs.en')],
    ],
  },
];

function AddSource() {
  const { t } = useT();
  const { act } = useAct();
  return (
    <>
      <p className="muted">{t('source.note')}</p>
      <Form
        submit="source.add"
        fields={[
          { k: 'title' },
          ...about(t),
          { k: 'url', req: false, dir: 'ltr' },
          { k: 'body', type: 'area', req: false },
          { k: 'missing_note', req: false, full: true, hint: 'source.missing_hint' },
        ]}
        onSubmit={(v) => act('source.add', v)}
      />
    </>
  );
}

const base64 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
type Line = { name: string; state: string; id?: string; passages?: number; encoding?: string };

/** Many files at once. Each file is stored or refused on its own, so one bad file never costs the rest. */
function ImportFiles() {
  const { t } = useT();
  const { act } = useAct();
  const [files, setFiles] = useState<File[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const run = async (v: Row) => {
    const out: Line[] = [];
    const add = (x: Line) => {
      out.push(x);
      setLines([...out]);
    };
    const made = new Map<string, string>();
    const sorted = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const texts = sorted.filter((f) => TEXT_FILES.includes(ext(f.name)));
    for (const f of texts) {
      const got = f.size > 2_000_000 ? null : decode(new Uint8Array(await f.arrayBuffer()));
      if (!got || got.text.length > 500_000) {
        add({ name: f.name, state: f.size > 2_000_000 || got ? 'too_large' : 'not_text' });
        continue;
      }
      if (!readLesson(f.name, got.text).passages.length) {
        add({ name: f.name, state: 'empty' });
        continue;
      }
      const r = await act('source.add', { ...v, title: stem(f.name), file: f.name, body: got.text }, null);
      if (r?.id) made.set(stem(f.name), r.id);
      add({
        name: f.name,
        state: !r ? 'failed' : r.repeated ? 'repeated' : 'stored',
        id: r?.id,
        passages: r?.passages,
        encoding: got.encoding === 'windows-1256' ? got.encoding : undefined,
      });
    }
    for (const f of sorted.filter((x) => !texts.includes(x))) {
      // "lesson 3.png" and "lesson 3-2.png" belong to "lesson 3.txt"
      const home = [...made.keys()]
        .filter((k) => stem(f.name) === k || new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[-_ ]\\d+$`).test(stem(f.name)))
        .sort((a, b) => b.length - a.length)[0];
      if (RECORDINGS.includes(ext(f.name))) add({ name: f.name, state: 'recording' });
      else if (!IMAGE_FILES.includes(ext(f.name))) add({ name: f.name, state: 'unsupported' });
      else if (!home) add({ name: f.name, state: 'no_lesson' });
      else if (f.size > 2_000_000) add({ name: f.name, state: 'too_large' });
      else {
        const r = await act(
          'media.add',
          { source_id: made.get(home), kind: 'image', caption: stem(f.name), data: base64(new Uint8Array(await f.arrayBuffer())) },
          null,
        );
        add({ name: f.name, state: !r ? 'failed' : r.repeated ? 'repeated' : 'attached', id: made.get(home) });
      }
    }
    return out.every((x) => ['stored', 'attached', 'repeated'].includes(x.state));
  };
  return (
    <>
      <p className="muted">{t('lesson_import.note')}</p>
      <Form submit="lesson_import.go" fields={about(t)} onSubmit={run} disabled={!files.length} why="lesson_import.choose">
        <label className="field full">
          <span>{t('lesson_import.files')}</span>
          <input
            name="files"
            type="file"
            multiple
            accept={[...TEXT_FILES, ...IMAGE_FILES].map((x) => `.${x}`).join(',')}
            onChange={(e) => {
              setFiles([...(e.target.files ?? [])]);
              setLines([]);
            }}
          />
          <span className="muted small">{t('lesson_import.types')}</span>
        </label>
      </Form>
      {lines.length > 0 && (
        <div role="status">
          <Plain
            rows={lines.map((x) => ({ ...x, key: x.name }))}
            cols={[
              { k: 'file', cell: (x) => (x.id ? <A to={`library/source/${x.id}`}>{x.name}</A> : <bdi>{x.name}</bdi>) },
              {
                k: 'result',
                cell: (x) => (
                  <>
                    {t(`import_state.${x.state}`)}
                    {x.passages ? ` · ${t('lesson_import.passages', { n: x.passages })}` : ''}
                    {x.encoding ? ` · ${t('lesson_import.old_encoding')}` : ''}
                  </>
                ),
              },
            ]}
            empty="files"
          />
        </div>
      )}
    </>
  );
}

/** Pictures and recordings of a lesson, each tied to a passage or a time. */
function Media({ id, rows, count }: { id: string; rows: Row[]; count: number }) {
  const { t } = useT();
  const { act, busy } = useAct();
  const { space } = useApp();
  const [image, setImage] = useState('');
  return (
    <Card title={t('media.title')}>
      <p className="muted">{t('media.note')}</p>
      {rows.length ? (
        <ul className="stack">
          {rows.map((m) => (
            <li key={m.id} className="stack">
              {/* eslint-disable-next-line @next/next/no-img-element -- private bytes behind sign-in, not an optimisable asset */}
              {m.stored && <img src={`/api/v1/${space}/media/${m.id}`} alt={m.caption} style={{ maxWidth: '100%', maxHeight: 420, objectFit: 'contain' }} />}
              <div className="row">
                <bdi>{m.caption}</bdi>
                <span className="small muted">
                  {t(`media_kind.${m.kind}`)}
                  {m.at_seconds != null && (
                    <>
                      {' '}
                      · <bdi>{clock(m.at_seconds)}</bdi>
                    </>
                  )}
                  {m.passage_ordinal && ` · ${t('media.passage', { n: m.passage_ordinal })}`}
                </span>
                {m.url && (
                  <a href={m.url} target="_blank" rel="noreferrer noopener">
                    {t('ui.open')}
                  </a>
                )}
                <button className="btn" disabled={busy} onClick={() => act('media.remove', { id: m.id })}>
                  {t('media.remove')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <Empty k="media" />
      )}
      <details>
        <summary>{t('media.add')}</summary>
        <Form
          key={rows.length}
          submit="media.add"
          fields={[
            { k: 'kind', type: 'select', options: ['image', 'video', 'audio'].map((k) => [k, t(`media_kind.${k}`)]) },
            { k: 'caption', hint: 'media.caption_hint' },
            { k: 'url', req: false, dir: 'ltr' },
            { k: 'at', req: false, dir: 'ltr', label: 'media.at', hint: 'media.at_hint' },
            ...(count
              ? [
                  {
                    k: 'passage',
                    type: 'select',
                    req: false,
                    label: 'media.at_passage',
                    options: Array.from({ length: count }, (_, i) => [String(i + 1), i + 1]),
                  } as FieldDef,
                ]
              : []),
          ]}
          onSubmit={({ passage, ...v }) =>
            act('media.add', { source_id: id, ...v, data: v.kind === 'image' ? image : '', passage: passage ? Number(passage) : undefined })
          }
        >
          <label className="field full">
            <span>{t('media.image')}</span>
            <input
              name="image"
              type="file"
              accept=".png,.jpg,.jpeg,.webp"
              onChange={async (e) => setImage(e.target.files?.[0] ? base64(new Uint8Array(await e.target.files[0].arrayBuffer())) : '')}
            />
          </label>
        </Form>
      </details>
    </Card>
  );
}

/** Lesson, rule, testable version, decision. It shows where the chain stops; a full chain is traceability, not mastery. */
function Chain({ rows }: { rows: Row[] }) {
  const { t, pick } = useT();
  const step = (r: Row) =>
    r.review !== 'accepted'
      ? 'needs_review'
      : !r.strategies.length
        ? 'needs_strategy'
        : !r.strategies.some((s: Row) => s.decisions > 0)
          ? 'needs_decision'
          : 'traced';
  return (
    <Card title={t('chain.title')}>
      <p className="muted">{t('chain.note')}</p>
      <Plain
        rows={rows.map((r) => ({ ...r, key: `${r.id}-${r.version}` }))}
        cols={[
          {
            k: 'rule',
            cell: (r) => (
              <>
                <A to={`library/${r.id}`}>{pick(r, 'title')}</A> <span className="small muted">v{r.version}</span>
              </>
            ),
          },
          { k: 'review', as: 'badge:review' },
          {
            k: 'strategies',
            cell: (r) =>
              r.strategies.length ? (
                r.strategies.map((s: Row) => (
                  <div key={s.id}>
                    <A to={`strategies/${s.id}`}>{pick(s, 'name')}</A> <span className="small muted">v{s.version}</span> ·{' '}
                    {t('chain.decisions', { n: s.decisions })}
                    {s.last && (s.last.case_id || s.last.opportunity_id) && (
                      <>
                        {' '}
                        ·{' '}
                        <A to={s.last.case_id ? `testing/case/${s.last.case_id}` : `opportunities/${s.last.opportunity_id}`}>
                          {t(`verdict.${s.last.verdict}`)}
                        </A>
                      </>
                    )}
                  </div>
                ))
              ) : (
                <span className="muted">—</span>
              ),
          },
          { k: 'chain', cell: (r) => t(`chain_state.${step(r)}`) },
        ]}
        empty="chain"
      />
    </Card>
  );
}
function AddItem({ kind }: { kind: string }) {
  const { t } = useT();
  const { act } = useAct();
  const src = useApi('list/sources?size=500&availability=stored');
  const rule = kind === 'rule' || kind === 'exception';
  const opts = ((src.data?.rows ?? []) as Row[]).map((s): [string, string] => [s.id, s.title]);
  const fields: FieldDef[] = [
    { k: 'title_ar', dir: 'rtl' },
    { k: 'title_en', dir: 'ltr' },
    { k: 'source_id', type: 'select', label: 'field.source', options: opts, req: kind === 'rule' },
    { k: 'quote', type: 'area', req: kind === 'rule', hint: 'item.quote_hint' },
    ...(rule || kind === 'hypothesis'
      ? ([
          { k: 'interpretation', type: 'area' },
          { k: 'conditions', type: 'area', req: false },
          { k: 'exceptions', type: 'area', req: false },
          { k: 'needs_clarification', type: 'area', req: false },
        ] as FieldDef[])
      : ([
          { k: 'explain_ar', type: 'area' },
          { k: 'explain_en', type: 'area', req: false },
          { k: 'good_ar', type: 'area', req: false },
          { k: 'bad_ar', type: 'area', req: false },
        ] as FieldDef[])),
    ...(kind === 'lesson'
      ? ([
          { k: 'q', type: 'area', req: false, label: 'quiz.question' },
          { k: 'opts', type: 'area', req: false, label: 'quiz.options', hint: 'quiz.options_hint' },
          { k: 'why', type: 'area', req: false, label: 'quiz.why' },
        ] as FieldDef[])
      : []),
  ];
  return (
    <>
      <p className="muted">{t('item.note')}</p>
      <Form
        key={kind + opts.length}
        fields={fields}
        submit="item.add"
        disabled={kind === 'rule' && !opts.length}
        why="item.need_source"
        onSubmit={({ title_ar, title_en, source_id, quote, q, opts: o, why, ...content }) => {
          const list = String(o ?? '')
            .split('\n')
            .map((x) => x.trim())
            .filter(Boolean);
          const answer = Math.max(
            0,
            list.findIndex((x) => x.startsWith('*')),
          );
          const quiz = q && list.length > 1 ? [{ q_ar: q, options_ar: list.map((x) => x.replace(/^\*\s*/, '')), answer, why_ar: why || '—' }] : [];
          return act('item.add', { kind, title_ar, title_en, source_id, quote, content: { ...content, quiz } });
        }}
      />
    </>
  );
}
function Conflicts() {
  const { t, pick } = useT();
  const { act } = useAct();
  const items = useApi('list/knowledge?size=500');
  const opts = ((items.data?.rows ?? []) as Row[]).map((x): [string, string] => [x.id, `${pick(x, 'title')} (${t(`library_tab.${x.kind}`)})`]);
  return (
    <>
      <List
        name="conflicts"
        cols={[
          { k: 'a', label: 'conflict.a', cell: (x) => <A to={`library/${x.a_id}`}>{pick(x, 'a')}</A> },
          { k: 'b', label: 'conflict.b', cell: (x) => <A to={`library/${x.b_id}`}>{pick(x, 'b')}</A> },
          { k: 'note' },
          { k: 'resolution' },
          { k: 'created_at', as: 'time' },
        ]}
        actions={(x) =>
          x.resolved_at ? (
            <span className="muted">{t('conflict.resolved')}</span>
          ) : (
            <WithReason label="conflict.resolve" onGo={(resolution) => act('conflict.resolve', { id: x.id, resolution })} />
          )
        }
      />
      <Fold k="conflict.add">
        <Form
          key={opts.length}
          fields={[
            { k: 'a', type: 'select', label: 'conflict.a', options: opts },
            { k: 'b', type: 'select', label: 'conflict.b', options: opts },
            { k: 'note', type: 'area' },
          ]}
          submit="conflict.add"
          onSubmit={(v) => act('conflict.add', v)}
          disabled={opts.length < 2}
          why="conflict.need_two"
        />
      </Fold>
    </>
  );
}
function Coverage() {
  const { t } = useT();
  const r = useApi('coverage', 5000);
  const d = r.data;
  return (
    <State of={r}>
      {d && (
        <>
          <Card title={t('coverage.title')}>
            <p className="muted">{t('coverage.note')}</p>
            {['original', 'stored', 'indexed', 'retrievable', 'used'].map((k) => (
              <div key={k} className="stack" style={{ gap: 4 }}>
                <div className="head">
                  <span>{t(`coverage.${k}`)}</span>
                  <bdi className="num">
                    {d[k]} / {d.original}
                  </bdi>
                </div>
                <div className="bar" role="progressbar" aria-label={t(`coverage.${k}`)} aria-valuenow={d[k]} aria-valuemax={d.original}>
                  <i style={{ width: `${d.original ? (d[k] / d.original) * 100 : 0}%` }} />
                </div>
              </div>
            ))}
            <Facts
              items={[
                [t('coverage.passages'), d.passages],
                [t('coverage.sent'), d.passages_sent],
                [t('coverage.real'), d.passages_real_model],
                [t('coverage.left_out'), d.passages_left_out],
              ]}
            />
          </Card>
          <Card title={t('coverage.missing')}>
            <Plain
              rows={d.missing}
              link={(x) => `library/source/${x.id}`}
              cols={[{ k: 'title' }, { k: 'availability', as: 'badge:availability' }, { k: 'rights', as: 'badge:rights' }, { k: 'missing_note' }]}
              empty="missing"
            />
          </Card>
        </>
      )}
    </State>
  );
}

export function SourcePage({ id }: { id: string }) {
  const { t } = useT();
  const { act, busy } = useAct();
  const r = useApi(`item/source/${id}`, 5000);
  const [v, setV] = useState<number | null>(null);
  const d = r.data;
  const s = d?.source;
  const cur = d?.versions.find((x: Row) => x.version === v) ?? d?.versions[0];
  return (
    <State of={r}>
      {d && s && (
        <>
          <PageHead title={<bdi>{s.title}</bdi>} sub={<bdi>{s.author}</bdi>}>
            <Badge v={s.availability} k="availability" />
            <button className="btn" disabled={busy} onClick={() => act('source.archive', { id, archived: !s.archived_at })}>
              {t(s.archived_at ? 'ui.restore' : 'ui.archive')}
            </button>
          </PageHead>
          <Card title={t('source.record')}>
            <Facts
              items={[
                [t('col.origin'), <bdi key="o">{s.origin}</bdi>],
                [t('col.rights'), <Badge key="r" v={s.rights} k="rights" />],
                [t('col.speaker'), t(`speaker.${s.speaker}`)],
                [t('col.created_at'), <Time key="c" v={s.created_at} />],
                [
                  t('source.fingerprint'),
                  cur ? (
                    <bdi key="f" className="small" title={cur.checksum}>
                      {cur.checksum.slice(0, 16)}
                    </bdi>
                  ) : (
                    '—'
                  ),
                ],
              ]}
            />
            {s.url && (
              <a href={s.url} target="_blank" rel="noreferrer noopener" dir="ltr">
                {s.url}
              </a>
            )}
            {s.missing_note && (
              <p className="note warn">
                {t('source.missing')}: <bdi>{s.missing_note}</bdi>
              </p>
            )}
            {s.rights === 'unknown' && <p className="note warn">{t('source.rights_unknown')}</p>}
          </Card>
          {cur ? (
            <Card
              title={t('source.text')}
              extra={
                d.versions.length > 1 ? (
                  <select aria-label={t('col.version')} value={cur.version} onChange={(e) => setV(Number(e.target.value))}>
                    {d.versions.map((x: Row) => (
                      <option key={x.id} value={x.version}>
                        v{x.version}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="muted">v{cur.version}</span>
                )
              }
            >
              {cur.version === d.versions[0].version ? (
                <div className="stack" lang={s.lang} dir="auto">
                  {d.passages.map((p: Row) => (
                    <div key={p.id} id={`p${p.ordinal}`} className="row" style={{ flexWrap: 'nowrap', alignItems: 'start' }}>
                      <span className="small muted">
                        {p.ordinal}
                        {p.locator && (
                          <>
                            <br />
                            <bdi className="num">{p.locator.split('–')[0]}</bdi>
                          </>
                        )}
                      </span>
                      <p className="pre" dir="auto">
                        {p.body}
                      </p>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="pre" dir="auto">
                  {cur.body}
                </p>
              )}
              <div className="row">
                <button className="btn main" disabled={busy || s.rights === 'unknown'} onClick={() => act('rule.extract', { source_id: id, requestId: rid() })}>
                  {t('source.extract')}
                </button>
                {s.rights === 'unknown' ? (
                  <span className="small muted">{t('source.rights_block')}</span>
                ) : (
                  <span className="small muted">{t('source.extract_note')}</span>
                )}
              </div>
            </Card>
          ) : (
            <Empty k="text" />
          )}
          <Media id={id} rows={d.media} count={d.passages.length} />
          <Chain rows={d.chain} />
          <Card title={t('source.used')}>
            <Plain
              rows={d.used}
              link={(x) => `library/${x.id}`}
              cols={[
                { k: 'title', as: 'pick:title' },
                { k: 'kind', as: 'code:library_tab' },
              ]}
              empty="used"
            />
          </Card>
          <Fold k="source.revise">
            <Form
              fields={[{ k: 'body', type: 'area', def: cur?.body ?? '' }]}
              key={cur?.id}
              submit="source.revise"
              onSubmit={(x) => act('source.revise', { id, ...x })}
            />
          </Fold>
        </>
      )}
    </State>
  );
}

export function ItemPage({ id }: { id: string }) {
  const { t, pick, strat, join, lang } = useT();
  const { act, busy } = useAct();
  const r = useApi(`item/item/${id}`, 5000);
  const [n, setN] = useState<number | null>(null);
  const d = r.data;
  const i = d?.item;
  const v = d?.versions.find((x: Row) => x.version === n) ?? d?.versions[0];
  const c = v?.content ?? {};
  const latest = v && v.version === d?.versions[0].version;
  const parts = ['interpretation', 'conditions', 'exceptions', 'needs_clarification'].filter((k) => c[k]);
  const review = (verdict: string, tone = '') => (
    <WithReason key={verdict + v.id} label={`review_do.${verdict}`} tone={tone} onGo={(reason) => act('item.review', { version_id: v.id, verdict, reason })} />
  );
  return (
    <State of={r}>
      {d && i && v && (
        <>
          <PageHead
            title={pick(i, 'title')}
            sub={
              <>
                {t(`library_tab.${i.kind}`)} · <Author x={v} />
              </>
            }
          >
            <Badge v={i.review} k="review" />
            {d.versions.length > 1 && (
              <select aria-label={t('col.version')} value={v.version} onChange={(e) => setN(Number(e.target.value))}>
                {d.versions.map((x: Row) => (
                  <option key={x.id} value={x.version}>
                    v{x.version}
                  </option>
                ))}
              </select>
            )}
            <button className="btn" disabled={busy} onClick={() => act('item.archive', { id, archived: !i.archived_at })}>
              {t(i.archived_at ? 'ui.restore' : 'ui.archive')}
            </button>
          </PageHead>
          <div className="two">
            <Card title={t('item.said')}>
              {v.citations.length ? (
                v.citations.map((q: Row, k: number) => (
                  <blockquote key={k} className="quote">
                    <p className="pre" dir="auto">
                      {q.quote}
                    </p>
                    <footer className="small muted">
                      <A to={`library/source/${q.source_id}`}>{q.title}</A> · <bdi>{q.author}</bdi> · v{q.version} · {t(`speaker.${q.speaker}`)}
                      {q.locator && (
                        <>
                          {' '}
                          · <bdi className="num">{q.locator}</bdi>
                        </>
                      )}
                    </footer>
                  </blockquote>
                ))
              ) : (
                <Empty k="quote" />
              )}
            </Card>
            <Card title={t('item.read')} extra={<span className="small muted">{t(`author.${v.author_kind}`)}</span>}>
              {parts.map((k) => (
                <div key={k}>
                  <h3>{t(`field.${k}`)}</h3>
                  <p className="pre" dir="auto">
                    {c[k]}
                  </p>
                </div>
              ))}
              {pick(c, 'explain') && (
                <div>
                  <h3>{t('item.explain')}</h3>
                  <p className="pre" dir="auto">
                    {pick(c, 'explain')}
                  </p>
                </div>
              )}
              {!parts.length && !pick(c, 'explain') && <Empty k="text" />}
              {c.spec && <p className="small muted">{t('item.has_spec')}</p>}
            </Card>
          </div>
          {(pick(c, 'good') || pick(c, 'bad')) && (
            <div className="two">
              <Card title={t('item.good')}>
                <p dir="auto">{pick(c, 'good') || '—'}</p>
              </Card>
              <Card title={t('item.bad')}>
                <p dir="auto">{pick(c, 'bad') || '—'}</p>
              </Card>
            </div>
          )}
          {(c[`mistakes_${lang}`]?.length ? c[`mistakes_${lang}`] : c.mistakes_ar)?.length > 0 && (
            <Card title={t('item.mistakes')}>
              <ul style={{ listStyle: 'disc', paddingInlineStart: 20 }}>
                {(c[`mistakes_${lang}`]?.length ? c[`mistakes_${lang}`] : c.mistakes_ar).map((m: string) => (
                  <li key={m} dir="auto">
                    {m}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {c.quiz?.length > 0 && <Quiz key={v.id} v={v} attempts={d.attempts} />}
          <Connected c={d.connected} />
          <Card title={t('item.review')}>
            {latest && (
              <div className="row">
                {review('accepted', 'main')}
                {review('needs_work')}
                {review('rejected', 'stop')}
              </div>
            )}
            {v.change_reason && (
              <p className="muted">
                {t('item.changed')}: <bdi>{v.change_reason}</bdi>
              </p>
            )}
            <Plain
              rows={v.reviews}
              cols={[{ k: 'verdict', as: 'badge:review' }, { k: 'reason' }, { k: 'reviewer' }, { k: 'created_at', as: 'time' }]}
              empty="reviews"
            />
          </Card>
          {d.strategies.length > 0 && (
            <Card title={t('item.strategies')}>
              <ul className="stack">
                {d.strategies.map((s: Row) => (
                  <li key={s.id}>
                    <A to={`strategies/${s.id}`}>{strat(s)}</A> · {join((s.scope?.exchanges ?? []).map((e: string) => t(`market.${e}`)))}{' '}
                    <Badge v={s.stage} k="stage" />
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Fold k="item.revise">
            <Form
              key={v.id}
              submit="item.revise"
              fields={[
                ...(parts.length || i.kind === 'rule'
                  ? ['interpretation', 'conditions', 'exceptions', 'needs_clarification']
                  : ['explain_ar', 'explain_en', 'good_ar', 'bad_ar']
                ).map((k): FieldDef => ({ k, type: 'area', def: c[k] ?? '', req: false })),
                { k: 'change_reason', full: true },
              ]}
              onSubmit={({ change_reason, ...x }) => act('item.revise', { id, change_reason, content: { ...c, ...x, spec: undefined } })}
            />
          </Fold>
        </>
      )}
    </State>
  );
}

function Quiz({ v, attempts }: { v: Row; attempts: Row[] }) {
  const { t, pick, lang } = useT();
  const { act, busy } = useAct();
  const [a, setA] = useState<Record<number, number>>({});
  const [res, setRes] = useState<Row | null>(null);
  const qs = v.content.quiz as Row[];
  return (
    <Card
      title={t('quiz.title')}
      extra={attempts[0] && <span className="small muted">{t('quiz.last', { a: attempts[0].correct, b: attempts[0].total })}</span>}
    >
      <form
        className="stack lg"
        onSubmit={async (e) => {
          e.preventDefault();
          setRes(await act('quiz.submit', { version_id: v.id, answers: qs.map((_, i) => a[i]) }, 'quiz.recorded'));
        }}
      >
        {qs.map((q, i) => (
          <fieldset key={i} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
            <legend className="strong">
              {i + 1}. {pick(q, 'q')}
            </legend>
            {(q[`options_${lang}`]?.length ? q[`options_${lang}`] : q.options_ar).map((o: string, k: number) => (
              <label key={k} className="row">
                <input type="radio" name={`q${i}`} required checked={a[i] === k} disabled={!!res} onChange={() => setA({ ...a, [i]: k })} />
                {o}
                {res && k === q.answer && <Badge v="accepted" k="quiz_answer" />}
              </label>
            ))}
            {res && <p className="note small">{pick(q, 'why')}</p>}
          </fieldset>
        ))}
        {res ? (
          <div className="row">
            <b>{t('quiz.score', { a: res.correct, b: res.total })}</b>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setRes(null);
                setA({});
              }}
            >
              {t('quiz.again')}
            </button>
          </div>
        ) : (
          <div>
            <button className="btn main" disabled={busy}>
              {t('quiz.check')}
            </button>
          </div>
        )}
      </form>
    </Card>
  );
}
