'use client';
import { useEffect, useRef } from 'react';
import { mountReport } from '../../../agent-report/report.js';
import { useAct, useApi, useApp, type Row } from '../core';

export function AgentsPerformancePage() {
  const { lang, space } = useApp();
  const { act, busy } = useAct();
  const ar = lang === 'ar';
  const { data, error, loading, reload } = useApi<{ rows: Row[]; checks: Row[] }>('agents-performance');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!loading && !error && data && ref.current) return mountReport(ref.current, data.rows, lang);
  }, [data, error, loading, lang, space]);
  return (
    <>
      <button className="btn" onClick={() => void reload()}>
        {lang === 'ar' ? 'تحديث السجل' : 'Refresh history'}
      </button>
      {error && <p role="alert">{lang === 'ar' ? 'تعذّر تحميل السجل' : 'Could not load history'}</p>}
      {loading && <p>{lang === 'ar' ? 'جارٍ التحميل…' : 'Loading…'}</p>}
      <div ref={ref} />
      {!loading && !error && data && (
        <section>
          <h2>{ar ? 'صلاحيات التداول الورقي' : 'Paper trading permissions'}</h2>
          <p>{ar ? 'الإذن لا يبدأ جلسة. يتطلب كل إصدار اختبار القدرات الخمس.' : 'A grant starts no session. Every version requires five capability checks.'}</p>
          {!data.checks.length && <p>{ar ? 'لا توجد اختبارات لوكلاء خارجيين بعد.' : 'No external agent assessments yet.'}</p>}
          {data.checks.map((r) => (
            <article key={r.id}>
              <strong>{[r.display_name, r.version_key, r.exchange_id, r.account].join(' · ')}</strong>
              <p>
                {ar ? 'القدرات المثبتة' : 'Verified capabilities'} · {r.passed.join(', ') || '—'} · {ar ? 'تنتهي' : 'Expires'} {r.expires_at}
              </p>
              <button
                className="btn"
                disabled={busy || (!r.approved && !r.eligible)}
                onClick={() => void act('agent.permission', { id: r.id, active: !r.approved, previous: r.permission_id })}
              >
                {r.approved ? (ar ? 'سحب الإذن' : 'Revoke permission') : !r.eligible ? (ar ? 'غير مؤهل' : 'Ineligible') : ar ? 'السماح بالتداول الورقي' : 'Allow paper trading'}
              </button>
            </article>
          ))}
        </section>
      )}
    </>
  );
}
