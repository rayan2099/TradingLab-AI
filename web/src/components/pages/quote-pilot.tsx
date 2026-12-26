'use client';
import { useState } from 'react';
import { Card, Time, useAct, useApi, useT, type Row } from '../core';

export function QuotePilot() {
  const { lang } = useT();
  const ar = lang === 'ar';
  const l = (a: string, e: string) => (ar ? a : e);
  const [day, setDay] = useState('');
  const [selected, setSelected] = useState('');
  const { data, loading, error } = useApi('quote-pilot', 5000);
  const { act, busy } = useAct();
  const pilots = (data?.pilots ?? []) as Row[];
  const p = pilots.find((r) => r.id === selected) ?? pilots[0];
  const observations = ((data?.observations ?? []) as Row[]).filter((r) => r.pilot_id === p?.id);
  const state = p?.state ?? {};
  const events = (state.events ?? []) as Row[];
  const cash = (n: number | null | undefined) => (n == null ? '—' : Number(n).toFixed(2) + ' SAR');
  const names: Record<string, [string, string]> = {
    armed: ['مجدول', 'Armed'],
    running: ['يعمل', 'Running'],
    done: ['مكتمل', 'Complete'],
    incomplete: ['غير مكتمل', 'Incomplete'],
    stopped: ['متوقف', 'Stopped'],
    wait: ['انتظار', 'Wait'],
    buy_request: ['طلب شراء ورقي', 'Paper buy request'],
    buy_fill: ['شراء ورقي منفذ', 'Paper buy fill'],
    cancel_buy: ['إلغاء شراء', 'Buy cancelled'],
    sell_request: ['طلب بيع ورقي', 'Paper sell request'],
    sell_fill: ['بيع ورقي منفذ', 'Paper sell fill'],
  };
  const label = (v: string) => (names[v] ? names[v][ar ? 0 : 1] : v);
  return (
    <Card title={l('تجربة التداول الورقي بالأسعار المتأخرة', 'Delayed quote paper pilot')}>
      <p>
        {l(
          'تجربة مستقلة باستخدام أسعار سهمك المجانية، للرموز 1120 و2010 و2222 كل 15 دقيقة. لا توجد شموع أو أوامر حقيقية، ولا تتغير محفظتك الأساسية.',
          'Independent experiment using free Sahmk quotes for 1120, 2010 and 2222 every 15 minutes. No candles or real orders. Your main portfolio is unchanged.',
        )}
      </p>
      <p className="muted">
        {l(
          'قاعدة تجريبية آلية لا تمثل منهجية أبو عبدالله أو RAY: ارتفاع السعر المرصود 0.3%، إيقاف نظري 1%، هدف ضعفا المخاطرة. التنفيذ ورقي على ملاحظة لاحقة فقط، وقد تتجاوز الخسارة حد الإيقاف بين الملاحظات.',
          'Illustrative rules only, not Abu Abdullah or RAY: 0.3% observed increase, 1% indicative stop, target twice planned risk. Fills use later observations only. Losses can exceed the stop between observations.',
        )}
      </p>
      <p>
        {l(
          'الجلسة 10:00–15:00 بتوقيت الرياض. بيانات الإغلاق حتى 15:15 للمراجعة. أقصى 63 محاولة يوميًا داخل التجربة.',
          'Riyadh session 10:00–15:00. Closing data through 15:15 for review. Up to 63 attempts per pilot day.',
        )}
      </p>
      <label>
        {l('تاريخ الجلسة القادمة', 'Next session date')}
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} />
      </label>
      <button className="primary" disabled={busy || !day} onClick={() => void act('quote-pilot.arm', { date: day })}>
        {l('جدولة تجربة ورقية', 'Arm paper pilot')}
      </button>
      {loading && <p>{l('جار التحميل', 'Loading')}</p>}
      {error && <p role="alert">{l('تعذر تحميل التجربة', 'Could not load pilot')}</p>}
      {!!pilots.length && (
        <>
          <hr />
          <label>
            {l('الجلسات السابقة والمجدولة', 'Pilot history')}
            <select value={p?.id ?? ''} onChange={(e) => setSelected(e.target.value)}>
              {pilots.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.session_date} · {label(r.status)}
                </option>
              ))}
            </select>
          </label>
          <p>
            <strong>{label(p.status)}</strong> · {l('المحاولات', 'Attempts')} {observations.length}/63 · {l('النقد الورقي', 'Paper cash')}{' '}
            {cash(state.cash ?? p.capital)}
            {' · '}
            {l('الصافي المحقق', 'Realized net')} {cash(state.net ?? 0)}
          </p>
          {p.reason && <p role="status">{p.reason}</p>}
          {state.position && (
            <p role="status">
              {l('مركز ورقي مفتوح لم يُغلق بعد', 'Open paper position with no verified exit')} · {state.position.symbol} · {state.position.qty}
            </p>
          )}
          {state.pending && (
            <p role="status">
              {l('أمر بانتظار ملاحظة لاحقة', 'Order awaiting a later eligible observation')} · {state.pending.symbol}
            </p>
          )}
          {['armed', 'running'].includes(p.status) && (
            <button disabled={busy} onClick={() => void act('quote-pilot.stop', { id: p.id })}>
              {l('أوقف التجربة', 'Stop pilot')}
            </button>
          )}
          <h3>{l('قرارات وتنفيذ التجربة', 'Pilot decisions and fills')}</h3>
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>{l('الرمز', 'Symbol')}</th>
                  <th>{l('الحدث', 'Event')}</th>
                  <th>{l('وقت القرار', 'Decision/receipt')}</th>
                  <th>{l('وقت السوق', 'Market time')}</th>
                  <th>{l('السعر', 'Price')}</th>
                  <th>{l('الكمية', 'Quantity')}</th>
                  <th>{l('رسوم', 'Fee')}</th>
                  <th>{l('السبب', 'Reason')}</th>
                </tr>
              </thead>
              <tbody>
                {[...events].reverse().map((r, i) => (
                  <tr key={i}>
                    <td>{r.symbol}</td>
                    <td>{label(r.kind)}</td>
                    <td>
                      <Time v={r.at} tz="Asia/Riyadh" />
                    </td>
                    <td>
                      <Time v={r.market_at} tz="Asia/Riyadh" />
                    </td>
                    <td>{cash(r.price ?? r.observed_price)}</td>
                    <td>{r.qty ?? '—'}</td>
                    <td>{cash(r.fee)}</td>
                    <td>{r.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3>{l('مشاهدات الأسعار', 'Quote observations')}</h3>
          <div className="scroller">
            <table>
              <thead>
                <tr>
                  <th>{l('الرمز', 'Symbol')}</th>
                  <th>{l('السعر', 'Price')}</th>
                  <th>{l('الحجم التراكمي', 'Cumulative volume')}</th>
                  <th>{l('وقت السوق', 'Market time')}</th>
                  <th>{l('وقت الوصول', 'Receipt time')}</th>
                  <th>{l('النتيجة', 'Result')}</th>
                </tr>
              </thead>
              <tbody>
                {observations.map((r) => (
                  <tr key={r.slot + r.symbol}>
                    <td>{r.symbol}</td>
                    <td>{cash(r.price)}</td>
                    <td>{r.volume ?? '—'}</td>
                    <td>
                      <Time v={r.market_at} tz="Asia/Riyadh" />
                    </td>
                    <td>
                      <Time v={r.received_at} tz="Asia/Riyadh" />
                    </td>
                    <td>{r.result}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
