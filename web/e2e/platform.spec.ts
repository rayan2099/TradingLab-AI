import { createHmac } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { Lang } from '../src/i18n';
import { T, act, fullSandbox, get, noOverflow, rid, signUp, taskDone } from './helpers';

const PAGES = [
  'overview',
  'trade',
  'desk',
  'measure',
  'agent',
  'agent?tab=tasks',
  'agent?tab=schedule',
  'agent?tab=alerts',
  'markets',
  'markets?tab=instruments',
  'markets?tab=incidents',
  'markets?tab=calendar',
  'opportunities',
  'opportunities?tab=sessions',
  'portfolio',
  'portfolio?tab=positions',
  'portfolio?tab=risk',
  'library',
  'library?tab=rule',
  'library?tab=lesson',
  'library?tab=conflicts',
  'library?tab=coverage',
  'strategies',
  'strategies?tab=compare',
  'strategies?tab=observations',
  'testing',
  'testing?tab=experiments',
  'testing?tab=criteria',
  'testing?tab=findings',
  'settings',
  'settings/connections',
  'settings/connections?add=1',
];
for (const lang of ['ar', 'en'] as Lang[])
  test(`${lang}: every page, empty and filled: fits the screen, shows no raw key and no script error`, async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`${page.url()} ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && errors.push(`${page.url()} ${m.text()}`));
    await signUp(page, lang);
    await fullSandbox(page);
    for (const space of ['work', 'sandbox'])
      for (const p of PAGES) {
        await page.goto(`/${space}/${p}`);
        await expect(page.locator('main h1')).toBeVisible();
        await expect(page.locator('main [role=status].empty')).toHaveCount(0);
        await noOverflow(page, `${space}/${p}`);
        const text = await page.locator('main').innerText();
        expect(text.match(/\b(undefined|NaN|null|\[object)\b|\{\w+\}/g) ?? [], `${space}/${p}`).toEqual([]);
        expect(text.match(/\b(conn_error|error|reason|col|field|kind|status)\.[a-z_]+/g) ?? [], `${space}/${p}`).toEqual([]);
      }
    expect(errors).toEqual([]);
  });

test('live execution is refused and recorded, whatever is sent', async ({ page }) => {
  await signUp(page);
  for (const m of ['get', 'post', 'put', 'delete'] as const) {
    const r = await page.request[m]('/api/execution/orders', { data: m === 'get' ? undefined : { side: 'buy' } });
    expect([r.status(), (await r.json()).error]).toEqual([403, 'execution.disabled']);
  }
  expect((await get(page, 'work/list/audit?q=execution')).total).toBe(4);
});

test('signed alerts: accepted once, refused when unsigned, old or repeated, and never an order', async ({ page }) => {
  await signUp(page);
  const { id } = await act(page, 'connection.add', { provider_key: 'webhook_alerts', name: 'Alerts', requestId: rid() });
  const { secret, path } = await act(page, 'webhook.secret', { id });
  const send = (body: object, key = secret) => {
    const raw = JSON.stringify(body);
    return page.request.post(path, {
      data: raw,
      headers: { 'Content-Type': 'application/json', 'x-tradinglab-signature': createHmac('sha256', key).update(raw).digest('hex') },
    });
  };
  const now = new Date().toISOString();
  expect((await send({ id: 'a1', time: now, symbol: 'NOOR', message: 'buy' })).status()).toBe(200);
  expect((await send({ id: 'a1', time: now })).status()).toBe(409);
  expect((await send({ id: 'a2', time: '2026-01-01T00:00:00Z' })).status()).toBe(409);
  expect((await send({ id: 'a3', time: now }, 'x'.repeat(64))).status()).toBe(401);
  expect((await get(page, 'sandbox/list/orders')).total).toBe(0);
  expect((await get(page, 'sandbox/list/alerts')).total).toBe(1);
});

test('two people never see or change each other’s records', async ({ page, browser }) => {
  await signUp(page);
  await fullSandbox(page);
  const run = (await get(page, 'sandbox/list/sessions')).rows[0].id;
  const other = await (await browser.newContext()).newPage();
  await signUp(other);
  for (const l of ['sources', 'knowledge', 'connections', 'opportunities', 'sessions', 'positions', 'orders', 'strategies', 'tasks', 'alerts', 'audit'])
    expect((await get(other, `sandbox/list/${l}`)).total, l).toBe(0);
  expect((await other.request.get(`/api/v1/sandbox/item/session/${run}`)).status()).toBe(404);
  const h = { origin: new URL(other.url()).origin };
  expect((await other.request.post('/api/v1/sandbox/action/session.control', { data: { id: run, op: 'pause' }, headers: h })).status()).toBe(404);
  // no session at all, and a request from another site
  const guest = await (await browser.newContext()).newPage();
  expect((await guest.request.get(`${h.origin}/api/v1/sandbox/shell`)).status()).toBe(401);
  expect((await other.request.post('/api/v1/sandbox/action/sandbox.reset', { data: {}, headers: { origin: 'https://evil.example' } })).status()).toBe(403);
});

test('repeating a request does the work once; reset clears only the sandbox', async ({ page }) => {
  await signUp(page);
  const t = T('ar');
  await act(page, 'source.add', { title: 'حقيقي', author: 'أ', origin: 'ب', rights: 'owned', speaker: 'original', lang: 'ar', body: 'نص' }, 'work');
  const requestId = rid();
  const [a, b] = await Promise.all([act(page, 'sandbox.start', { requestId }), act(page, 'sandbox.start', { requestId })]);
  expect(a.task_id).toBe(b.task_id);
  await taskDone(page, a.task_id);
  await page.goto('/sandbox/settings');
  await page.getByRole('button', { name: t('settings.reset') }).click();
  await expect.poll(async () => (await get(page, 'sandbox/list/instruments')).total).toBe(0);
  expect((await get(page, 'work/list/sources')).total).toBe(1);
  // it can be prepared again
  await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
  expect((await get(page, 'sandbox/list/instruments')).total).toBeGreaterThan(0);
});

test('an unreachable server is explained and retried; exports are translated and marked synthetic', async ({ page }) => {
  await signUp(page, 'en');
  await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
  const t = T('en');
  let down = true;
  await page.route('**/list/strategies*', (r) => (down ? r.abort() : r.continue()));
  await page.goto('/sandbox/strategies');
  await expect(page.getByRole('alert').getByText(t('error.network'))).toBeVisible();
  down = false;
  await page.getByRole('button', { name: t('ui.retry') }).click();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  for (const lang of ['ar', 'en'] as Lang[]) {
    const r = await page.request.get(`/api/v1/sandbox/export/strategies?lang=${lang}`);
    const csv = await r.text();
    expect(csv).toContain(T(lang)('col.stage'));
    expect(csv).toContain(T(lang)('space.synthetic'));
    expect(csv).toContain(T(lang)('strategy_kind.baseline'));
    expect(csv).not.toMatch(/owner_id|spec_hash|demo_seed|"true"|"baseline"/);
  }
});

test('totals across currencies need a rate, its date and its source', async ({ page }) => {
  await signUp(page);
  await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
  await act(page, 'profile.set', { base_currency: 'SAR' });
  await page.goto('/sandbox/portfolio');
  await expect(page.getByTestId('fx-total')).toHaveCount(0);
  await act(page, 'fx.add', { base: 'USD', quote: 'SAR', rate: 3.75, as_of: '2026-12-21', source: 'اختبار' });
  await page.reload();
  await expect(page.getByTestId('fx-total')).toContainText('287,500');
});
