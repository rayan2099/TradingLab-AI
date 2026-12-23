import { expect, test, type Page } from '@playwright/test';
import type { Lang } from '../src/i18n';
import { T, act, fullSandbox, get, noOverflow, rid, shot, signUp, taskDone } from './helpers';

/* Quick Connect, used the way the owner uses it. Providers are isolated simulators labelled "Demo". */
const page_ = '/sandbox/settings/connections';
const card = (page: Page, key: string) => page.locator(`[data-conn=${key}]`);
const state = (page: Page, key: string, s: string) => expect(card(page, key)).toHaveAttribute('data-state', s, { timeout: 30_000 });
const paste = async (page: Page, t: ReturnType<typeof T>, key: string, submit = 'connect.go') => {
  await page.locator('input[name=api_key]').fill(key);
  await page.getByRole('button', { name: t(submit), exact: true }).click();
};
/** No key may appear in what the browser stores, shows or received. */
async function noSecret(page: Page, seen: string[], keys: string[]) {
  const kept = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }) + document.cookie + location.href);
  const shown =
    (await page.locator('#main').innerText()) + (await page.locator('input').evaluateAll((xs) => xs.map((x) => (x as HTMLInputElement).value).join(' ')));
  for (const k of keys)
    for (const [where, text] of Object.entries({ kept, shown, received: seen.join('\n') })) expect(text.includes(k), `${k} in ${where}`).toBe(false);
}
const record = (page: Page) => {
  const seen: string[] = [];
  page.on('response', async (r) => {
    // the one-time code travels in the callback address by design; everything else must be free of secrets
    if (r.url().includes('/api/') && !r.url().includes('/api/connect/callback')) seen.push(r.url() + (await r.text().catch(() => '')));
  });
  return seen;
};

for (const lang of ['ar', 'en'] as Lang[]) {
  const t = T(lang);
  test(`${lang}: key from first open to a session that reads it, then rotate, move and disconnect`, async ({ page }, info) => {
    const seen = record(page);
    await signUp(page, lang);
    await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);

    // the same page opens from settings, from markets and from old links
    await page.goto('/sandbox/settings');
    await page
      .locator('#main')
      .getByRole('link', { name: t('connect.manage') })
      .click();
    await page.waitForURL(`**${page_}`);
    await page.goto('/sandbox/markets');
    await page
      .locator('#main')
      .getByRole('link', { name: t('connect.manage') })
      .first()
      .click();
    await page.waitForURL(`**${page_}`);
    await page.goto('/sandbox/markets?add=1');
    await expect(page).toHaveURL(/settings\/connections\?add=1/);

    // a pasted link is recognised by its documented domain
    await page.locator('input[name=link]').fill('https://www.sahmk.sa/developers');
    await expect(page.getByText(t('connect.recognised', { name: t('provider.sahmk') }))).toBeVisible();
    await page
      .getByRole('status')
      .getByRole('button', { name: t('provider.sahmk') })
      .click();
    await expect(page.getByRole('link', { name: t('connect.where_key') })).toHaveAttribute('href', /^https:\/\/sahmk\.sa\//);
    await noOverflow(page, 'add');

    // a real-looking key is refused in the sandbox and leaves the page at once
    await paste(page, t, 'real-key-123456');
    await expect(page.getByText(t('error.connect.demo_only'))).toBeVisible();
    await expect(page.locator('input[name=api_key]')).toHaveValue('');

    // wrong key: a reason and one corrective action
    await paste(page, t, 'demo-expired');
    await state(page, 'sahmk', 'reauth');
    await expect(card(page, 'sahmk')).toContainText(t('conn_error.auth.bad_key'));
    await card(page, 'sahmk')
      .getByRole('button', { name: t('conn_fix.rotate') })
      .click();
    await paste(page, t, 'demo-ok');
    await state(page, 'sahmk', 'ready');
    await expect(card(page, 'sahmk')).toContainText(t('conn_result.saved'));
    await expect(card(page, 'sahmk')).toContainText(t('connect.no_role'));

    // saving gave it no role and started nothing
    const before = await get(page, 'sandbox/connect');
    expect(before.basics.feeds).toEqual([]);
    for (const what of ['orders', 'sessions']) expect((await get(page, `sandbox/list/${what}`)).total, what).toBe(0);

    // it becomes the price source only when chosen
    await card(page, 'sahmk')
      .getByRole('button', { name: t('connect.use_it') })
      .click();
    await card(page, 'sahmk')
      .getByRole('button', { name: t('connect.assign') })
      .click();
    await expect(page.locator('[data-basic=data]')).toContainText('SAHMK');

    // it stays after a reload, and Markets shows the same state
    await page.reload();
    await state(page, 'sahmk', 'ready');
    await page.goto('/sandbox/markets');
    await expect(page.getByRole('row').filter({ hasText: 'SAHMK' })).toContainText(t('conn.ready'));
    await noOverflow(page, 'markets');

    // readiness is read only
    await page.goto(page_);
    const tasks = (await get(page, 'sandbox/list/tasks')).total;
    await page.getByRole('button', { name: t('connect.ready_go') }).click();
    const ready = page.locator('[data-ready=SYNR]');
    await expect(ready).toContainText('SAHMK');
    await expect(ready.locator('[data-kind=monitor]')).toContainText(t('connect.ok'));
    await expect(page.locator('[data-ready=SYNN] [data-kind=monitor]')).toContainText(t('connect.not_ok'));
    await expect(page.locator('[data-ready=SYNN]')).toContainText(t('ready_why.no_route'));
    expect((await get(page, 'sandbox/list/tasks')).total).toBe(tasks);
    expect((await get(page, 'sandbox/list/sessions')).total).toBe(0);
    await shot(page, info, `connections-${lang}`);
    await noOverflow(page, 'connections');

    // a failed replacement keeps the working key
    await card(page, 'sahmk')
      .getByRole('button', { name: t('connect.rotate') })
      .click();
    await paste(page, t, 'demo-expired');
    await expect(card(page, 'sahmk')).toContainText(t('conn_result.kept_old'), { timeout: 30_000 });
    await state(page, 'sahmk', 'ready');

    // the worker reads from the chosen connection
    const run = await act(page, 'session.start', { exchange_id: 'SYNR', date: '2026-11-17', speed: 50000, requestId: rid() });
    await taskDone(page, run.task_id);
    await expect.poll(async () => (await get(page, 'sandbox/list/sessions?status=done')).total, { timeout: 90_000 }).toBe(1);
    const conn = (await get(page, 'sandbox/connect')).connections.find((c: { provider_key: string }) => c.provider_key === 'sahmk');
    expect((await get(page, 'sandbox/list/instruments?market=SYNR')).rows[0].candles).toBeGreaterThan(0);

    // disconnecting shows what depends on it, offers a replacement, and blocks further use
    await page.goto(`${page_}?add=1&provider=sahmk`);
    await paste(page, t, 'demo-delayed');
    await expect(page.locator('[data-conn=sahmk][data-state=ready]')).toHaveCount(2, { timeout: 30_000 });
    const old = page.locator(`#c-${conn.id}`);
    await old.getByRole('button', { name: t('connect.end'), exact: true }).click();
    await expect(old).toContainText(t('connect.end_effect'));
    await expect(old).toContainText(t('connect.end_keep'));
    await old.locator('select[name=replacement_id]').selectOption({ index: 1 });
    await old
      .locator('form')
      .getByRole('button', { name: t('connect.end'), exact: true })
      .click();
    await expect(old).toHaveCount(0);
    await expect.poll(async () => (await get(page, 'sandbox/connect')).basics.feeds[0]?.id).not.toBe(conn.id);
    const delayed = card(page, 'sahmk');
    await expect(delayed).toContainText(t('conn_role.market_data'));
    await expect(delayed).toContainText(t('connect.covers', { list: '' }).replace(/[:：]?\s*$/, ''));
    const again = await page.request.post('/api/v1/sandbox/action/connect.rotate', {
      data: { id: conn.id, creds: { api_key: 'demo-ok' }, requestId: rid() },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(again.status()).toBe(409);
    // the finished session and its decisions are still there
    expect((await get(page, 'sandbox/list/sessions?status=done')).total).toBe(1);
    await noSecret(page, seen, ['demo-expired', 'demo-delayed', 'real-key-123456']);
  });

  test(`${lang}: MCP sign-in, cancelled first, then allowed; and a provider that does not fit`, async ({ page }, info) => {
    const seen = record(page);
    await signUp(page, lang);
    await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
    await page.goto(`${page_}?add=1&provider=tradingview`);
    await expect(page.getByText(t('connect.restricted'))).toBeVisible();
    await page.getByRole('button', { name: t('connect.signin') }).click();
    await page.waitForURL('**/demo-authorize?**');
    await expect(page.getByRole('heading', { name: t('connect.demo_signin') })).toBeVisible();
    await shot(page, info, `signin-${lang}`);
    await page.getByRole('link', { name: t('connect.deny') }).click();
    // back on the same card, nothing changed
    await page.waitForURL(/settings\/connections\?card=/);
    await expect(card(page, 'tradingview')).toContainText(t('conn_result.denied'));

    await card(page, 'tradingview')
      .getByRole('button', { name: t('connect.renew') })
      .click();
    await page.waitForURL('**/demo-authorize?**');
    const used = page.url();
    await page.getByRole('link', { name: t('connect.allow') }).click();
    await page.waitForURL(/settings\/connections\?card=/);
    await state(page, 'tradingview', 'ready');
    await card(page, 'tradingview')
      .getByRole('button', { name: t('connect.tools') })
      .click();
    await expect(card(page, 'tradingview').getByRole('listitem').filter({ hasText: 'place_paper_order' })).toContainText(t('connect.tool_no'));
    await noOverflow(page, 'mcp');

    // a finished sign-in cannot be replayed
    const q = new URL(used).searchParams;
    await page.goto(`/api/connect/callback?${new URLSearchParams({ state: q.get('state')!, code: 'demo-code.x', iss: 'https://signin.demo.test' })}`);
    await expect(page.getByText(t('conn_result.expired'))).toBeVisible();

    // it can never become a price source
    const tv = (await get(page, 'sandbox/connect')).connections.find((c: { provider_key: string }) => c.provider_key === 'tradingview');
    const no = await page.request.post('/api/v1/sandbox/action/connect.role', {
      data: { id: tv.id, role: 'market_data', exchange_id: 'SYNR', on: true },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(no.status()).toBe(422);

    // a server that answers with a web page is not usable data
    await page.goto(`${page_}?add=1&provider=custom&channel=api`);
    await page.locator('input[name=endpoint]').fill('https://plain.demo.test');
    await page.locator('input[name=symbol]').fill('NOOR');
    await page.getByRole('button', { name: t('connect.go'), exact: true }).click();
    await state(page, 'custom', 'needs_setup');
    await expect(card(page, 'custom')).toContainText(t('conn_error.api.not_understood'));
    await expect(card(page, 'custom').getByRole('button', { name: t('conn_fix.map') })).toBeVisible();
    await shot(page, info, `custom-${lang}`);
    await noSecret(page, seen, ['demo-access', 'demo-refresh', 'demo-code.']);
  });
}

test('the other states: used-up quota, outage, late data, live key, internal address', async ({ page }) => {
  await signUp(page);
  await fullSandbox(page, false);
  const add = (data: object) =>
    page.request.post('/api/v1/sandbox/action/connect.add', { data: { requestId: rid(), ...data }, headers: { origin: new URL(page.url()).origin } });
  const settled = async (id: string) => {
    let c: { state: string; busy: boolean; last_error: string; delay_seconds: number } | undefined;
    await expect
      .poll(async () => (c = (await get(page, 'sandbox/connect')).connections.find((x: { id: string }) => x.id === id))!.busy, { timeout: 30_000 })
      .toBe(false);
    return c!;
  };
  for (const [key, st, why] of [
    ['demo-quota', 'limited', 'quota.used_up'],
    ['demo-down', 'unreachable', 'net.failed'],
  ]) {
    const c = await settled((await (await add({ provider_key: 'sahmk', creds: { api_key: key } })).json()).id);
    expect([c.state, c.last_error]).toEqual([st, why]);
  }
  const late = await settled((await (await add({ provider_key: 'tasilab', creds: { api_key: 'demo-ok' } })).json()).id);
  expect(late.last_error).toBe('feed.no_5m');
  expect(late.delay_seconds).toBeGreaterThanOrEqual(900);
  // the two demo feeds were assigned by the demo setup and stay where they are
  expect((await get(page, 'sandbox/connect')).basics.feeds.map((f: { name: string }) => f.name)).toEqual(['Alpha Feed', 'Alpha Feed']);
  const bad = async (data: object, code: string, space = 'work') => {
    const r = await page.request.post(`/api/v1/${space}/action/connect.add`, {
      data: { requestId: rid(), ...data },
      headers: { origin: new URL(page.url()).origin },
    });
    expect([r.status() >= 400, (await r.json()).error]).toEqual([true, code]);
  };
  await bad({ provider_key: 'alpaca_paper', creds: { key_id: 'AKABCDEFGH', secret: 'x'.repeat(20) } }, 'connect.live_key');
  const custom = { provider_key: 'custom', channel: 'mcp', auth: 'none' };
  for (const endpoint of ['http://example.com', 'https://localhost', 'https://user:pw@example.com', 'https://example.com/?api_key=abc', 'npx server'])
    await bad({ ...custom, endpoint }, 'connect.address');
  await bad({ ...custom, endpoint: 'https://api.alpaca.markets' }, 'connect.use_template');
  // an address that resolves inside the network is stopped by the worker before any request
  const r = await page.request.post('/api/v1/work/action/connect.add', {
    data: { ...custom, endpoint: 'https://127.0.0.1', requestId: rid() },
    headers: { origin: new URL(page.url()).origin },
  });
  const id = (await r.json()).id;
  await expect
    .poll(async () => (await get(page, 'work/connect')).connections.find((x: { id: string }) => x.id === id).last_error, { timeout: 30_000 })
    .toBe('address.blocked');
});

test('another person sees and changes nothing', async ({ page, browser }) => {
  await signUp(page);
  await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
  const { id } = await act(page, 'connect.add', { provider_key: 'sahmk', creds: { api_key: 'demo-ok' }, requestId: rid() });
  const other = await (await browser.newContext()).newPage();
  await signUp(other);
  expect((await get(other, 'sandbox/connect')).connections).toEqual([]);
  for (const [name, data] of [
    ['connect.rotate', { id, creds: { api_key: 'demo-ok' }, requestId: rid() }],
    ['connect.end', { id, requestId: rid() }],
    ['connection.test', { id, requestId: rid() }],
  ] as const) {
    const r = await other.request.post(`/api/v1/sandbox/action/${name}`, { data, headers: { origin: new URL(other.url()).origin } });
    expect(r.status(), name).toBe(404);
  }
  const imp = await other.request.get(`/api/v1/sandbox/connect/impact/${id}`);
  expect(imp.status()).toBe(404);
});
