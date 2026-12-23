import { expect, test, type Page } from '@playwright/test';
import { T, act, fullSandbox, get, noOverflow, rid, shot, signUp, taskDone } from './helpers';

const clean = async (page: Page) => {
  const text = await page.locator('main').innerText();
  expect(text.match(/\b(undefined|NaN|null|Infinity|\[object)\b|\{\w+\}/g) ?? []).toEqual([]);
  expect(text.match(/\b(desk|job|cond|reason|status|order|watch|verdict)\.[a-z_]+/g) ?? []).toEqual([]);
};
const money = (v: number) => new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v);

test('the desk shows a finished session from its own records, in both languages', async ({ page }, info) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await signUp(page);
  let t = T('ar');
  await page.goto('/work/desk');
  await expect(page.getByText(t('empty.desk'))).toBeVisible();
  await fullSandbox(page);

  await page.goto('/sandbox/desk?market=SYNR');
  await expect(page.getByTestId('desk-state')).toHaveText(t('desk.ended'));
  await expect(page.locator('.orbit li button')).toHaveCount(8);
  await clean(page);
  await noOverflow(page, 'desk ar');
  await shot(page, info, 'desk-ar');

  // the figures are those of the account: opening money plus the net of every closed trade
  const d = await get(page, 'sandbox/desk?market=SYNR');
  const net = d.positions.reduce((s: number, p: { net: number }) => s + p.net, 0);
  expect(d.positions.length).toBeGreaterThan(0);
  await expect(page.getByTestId('desk-total')).toHaveText(money(d.base + net));
  const account = (await get(page, 'sandbox/list/accounts')).rows.find((a: { exchange_id: string }) => a.exchange_id === 'SYNR');
  expect(d.base + net).toBeCloseTo(account.equity, 2);
  const filled = d.orders.filter((o: { status: string }) => o.status === 'filled').length;
  await expect(
    page
      .locator('.lower .panel')
      .filter({ hasText: t('desk.orders') })
      .locator('.rows li'),
  ).toHaveCount(filled);

  // the day in figures, the stocks behind it and the line of the day all agree
  const glance = page.getByTestId('desk-glance');
  const side = (up: boolean) => d.positions.reduce((s: number, p: { net: number }) => s + (p.net > 0 === up ? p.net : 0), 0);
  const signed = (v: number) => (v > 0 ? '+' : '') + money(v);
  await expect(glance).toContainText(signed(side(true)));
  await expect(glance).toContainText(signed(side(false)));
  await expect(page.locator('.clocks .chip')).toHaveCount(2);
  const daily = page.locator('.daily');
  await expect(daily.locator('tbody tr')).toHaveCount(d.positions.length);
  for (const p of d.positions) await expect(daily).toContainText(p.symbol);
  await daily.getByRole('tab', { name: t('desk.by_day') }).click();
  await expect(daily.locator('tbody tr').first()).toContainText(money(d.base + net));
  await daily.getByRole('tab', { name: t('desk.traded_today') }).click();

  // at the opening bell nothing has been bought yet, and moving on brings the trades back
  const slider = page.getByLabel(t('desk.moment'));
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(page.getByTestId('desk-state')).toHaveText(t('desk.replaying'));
  await expect(page.getByTestId('desk-total')).toHaveText(money(d.base));
  await expect(page.locator('.rows li button b').filter({ hasText: t('desk.sell') })).toHaveCount(0);
  await clean(page);
  const first = Math.min(...d.positions.map((p: { opened: number }) => p.opened));
  await slider.fill(String(first + 600 - ((first - d.run.opens) % 60)));
  await expect(page.locator('.held .pos').first()).toBeVisible();
  await noOverflow(page, 'desk at a moment');
  await page.waitForTimeout(500); // the glow fades in
  await shot(page, info, 'desk-moment');
  await page.getByRole('button', { name: t('desk.resume') }).click();
  await expect(page.locator('.orbit.turn')).toBeVisible();
  await page.getByRole('button', { name: t('desk.pause') }).click();
  await page.getByRole('button', { name: t('desk.to_now') }).click();
  await expect(page.getByTestId('desk-total')).toHaveText(money(d.base + net));

  // every job answers when it is chosen; every tab opens
  for (const b of await page.locator('.orbit li button').all()) {
    await b.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('desk-talk').locator('b')).toHaveText(await b.innerText());
  }
  await clean(page);
  for (const b of await page.locator('.desk [role=tab]').all()) {
    await b.click();
    await expect(b).toHaveAttribute('aria-selected', 'true');
    await clean(page);
    await noOverflow(page, `desk tab ${await b.innerText()}`);
  }
  await shot(page, info, 'desk-tabs');

  await page.getByTestId('lang').click();
  t = T('en');
  await page.goto('/sandbox/desk?market=SYNN');
  await expect(page.locator('main h1')).toHaveText(t('desk.title'));
  await expect(page.locator('.plot svg').first()).toBeVisible();
  await clean(page);
  await noOverflow(page, 'desk en');
  await shot(page, info, 'desk-en');
  expect(errors).toEqual([]);
});

test('the desk follows a running session and never shows a later price', async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page);
  await fullSandbox(page, false);
  await act(page, 'session.start', { exchange_id: 'SYNR', date: '2026-11-17', speed: 1800, requestId: rid() });
  await expect.poll(async () => (await get(page, 'sandbox/desk')).run?.phase, { timeout: 90_000 }).toBe('open');
  await act(page, 'session.control', { id: (await get(page, 'sandbox/desk')).run.id, op: 'speed', speed: 60 });
  await page.goto('/sandbox/desk');
  await expect(page.getByTestId('desk-state')).toHaveText(T('ar')('desk.live'));
  await expect(page.locator('.orbit.turn')).toBeVisible();
  const d = await get(page, 'sandbox/desk');
  const bars = Object.values(d.bars as Record<string, number[][]>).flat();
  expect(bars.length).toBeGreaterThan(0);
  expect(bars.filter((b) => b[1] > d.run.clock)).toEqual([]);
  expect(await get(page, 'work/desk')).toMatchObject({ run: null });
});

test('day by day: each earlier day keeps its own line, and later days are not shown early', async ({ page }) => {
  test.setTimeout(180_000);
  await signUp(page);
  await fullSandbox(page, false);
  for (const date of ['2026-11-16', '2026-11-17']) {
    await taskDone(page, (await act(page, 'session.start', { exchange_id: 'SYNR', date, speed: 20000, requestId: rid() })).task_id);
    await expect.poll(async () => (await get(page, 'sandbox/desk')).run?.status, { timeout: 90_000 }).toBe('done');
  }
  const d = await get(page, 'sandbox/desk');
  expect(d.run.date).toBe('2026-11-17');
  expect(d.days.map((x: { day: string }) => x.day)).toEqual(['2026-11-16']);
  const closed = (await get(page, 'sandbox/list/positions?size=100')).rows.filter((p: { closed_at: string }) => p.closed_at?.startsWith('2026-11-16'));
  const net = closed.reduce((s: number, p: { net: number }) => s + p.net, 0);
  expect([d.days[0].trades, d.days[0].net]).toEqual([closed.length, expect.closeTo(net, 2)]);
  // one day's closing balance is the next day's opening money
  expect(d.days[0].balance).toBeCloseTo(d.base, 2);
  const [first] = (await get(page, 'sandbox/list/sessions')).rows.filter((x: { session_date: string }) => x.session_date === '2026-11-16');
  expect((await get(page, `sandbox/desk?run=${first.id}`)).days).toEqual([]);
  await page.goto('/sandbox/desk');
  await page.getByRole('tab', { name: T('ar')('desk.by_day') }).click();
  await expect(page.locator('.daily tbody tr')).toHaveCount(2);
  await expect(page.locator('.daily tbody tr').nth(1)).toContainText(money(d.days[0].balance));
});
