import { expect, test } from '@playwright/test';
import { act, fullSandbox, get, noOverflow, rid, shot, signUp, T } from './helpers';

const LIMITS = { risk_pct: 1, max_position_pct: 40, max_exposure_pct: 100, max_open: 3, max_daily_loss_pct: 3, max_drawdown_pct: 5, max_data_age_min: 20 };

for (const lang of ['ar', 'en'] as const) {
  const t = T(lang);
  test(`${lang}: from login to a trading agent, and the log behind it`, async ({ page }, info) => {
    test.setTimeout(200_000);
    await signUp(page, lang);
    // the real workspace has no prices yet, and says so
    await page.goto('/work/overview');
    await page
      .getByTestId('trade-hero')
      .getByRole('link', { name: t('trade.go') })
      .click();
    await expect(page.getByText(t('trade.no_market'))).toBeVisible();

    await fullSandbox(page, false);
    await page.goto('/sandbox/overview');
    await expect(page.getByTestId('trade-hero')).toBeVisible();
    await shot(page, info, `hero-${lang}`);
    await page
      .getByTestId('trade-hero')
      .getByRole('link', { name: t('trade.go') })
      .click();
    await page.locator('form.trade select').first().selectOption('SYNR');
    await page.waitForURL('**market=SYNR');
    await expect(page.getByLabel(t('trade.capital'))).toHaveValue('100000');
    await page.getByLabel(t('trade.capital')).fill('60000');
    await page.getByLabel(t('limit.risk_pct')).fill('0.5');
    await shot(page, info, `trade-${lang}`);
    await noOverflow(page, 'trade');
    await page.getByRole('button', { name: t('trade.start') }).click();
    await expect(page.getByRole('button', { name: t('trade.stop') })).toBeVisible({ timeout: 60_000 });
    await shot(page, info, `trade-live-${lang}`);
    const live = (await get(page, 'sandbox/trade?market=SYNR')).markets.find((m: { id: string }) => m.id === 'SYNR').live;
    await act(page, 'session.control', { id: live.id, op: 'speed', speed: 20000 });
    await expect.poll(async () => (await get(page, `sandbox/item/session/${live.id}`)).session.status, { timeout: 90_000 }).toBe('done');

    // the money, the limits and the session are the ones that were set
    const d = await get(page, 'sandbox/trade?market=SYNR');
    const [plan] = d.plans;
    expect([plan.capital, plan.moved, plan.limits.risk_pct, plan.runs.length, plan.runs[0].id]).toEqual([60000, -40000, 0.5, 1, live.id]);
    const policy = (await get(page, 'sandbox/list/risk_policies?size=200')).rows.filter((x: { exchange_id: string }) => x.exchange_id === 'SYNR');
    expect([policy[0].version, policy[0].limits.risk_pct]).toEqual([2, 0.5]);
    const m = d.markets.find((x: { id: string }) => x.id === 'SYNR');
    expect(m.cash).toBeCloseTo(60000 + plan.runs[0].net, 1);

    // the log holds every step the agent took, the speed change made by the owner, and the start
    const log = page.getByTestId('trade-log');
    await page.goto('/sandbox/trade?market=SYNR');
    await expect(log.locator('[data-who=agent]')).toHaveCount(d.log.filter((x: { who: string }) => x.who === 'agent').length);
    expect(await log.locator('[data-who=agent]').count()).toBeGreaterThan(3);
    await expect(log.locator('[data-who=owner]')).toHaveCount(2);
    await shot(page, info, `trade-log-${lang}`);
    await noOverflow(page, 'trade log');
    // the next practice day is offered, with the balance the session left
    await expect(page.locator('form.trade input[type=date]')).toHaveValue(m.next_date);
  });
}

test('live trading waits for the market, stops when told, and refuses what cannot be right', async ({ page }) => {
  await signUp(page);
  await fullSandbox(page, false);
  const s = await get(page, 'sandbox/trade');
  const strategy = (market: string) => s.strategies.find((x: { markets: string[] }) => x.markets.includes(market)).id;
  const body = (x: object = {}) => ({
    exchange_id: 'SYNN',
    capital: 50000,
    limits: LIMITS,
    strategy_id: strategy('SYNN'),
    mode: 'monitor',
    requestId: rid(),
    ...x,
  });
  const post = async (data: object, space = 'sandbox') => {
    const r = await page.request.post(`/api/v1/${space}/action/trade.start`, { data, headers: { origin: new URL(page.url()).origin } });
    return [r.status(), (await r.json()).error];
  };
  const once = body();
  const a = await act(page, 'trade.start', once);
  expect((await act(page, 'trade.start', once)).id).toBe(a.id); // the same press twice is one start
  const market = async () => (await get(page, 'sandbox/trade')).markets.find((x: { id: string }) => x.id === 'SYNN');
  await expect.poll(async () => (await market()).live || (await market()).next_run_at, { timeout: 30_000 }).toBeTruthy();
  await act(page, 'trade.stop', { exchange_id: 'SYNN' });
  const m = await market();
  expect([m.scheduled, m.live]).toEqual([false, null]);

  // nothing is saved when any part is refused
  const before = (await get(page, 'sandbox/trade')).plans.length;
  expect(await post(body({ strategy_id: strategy('SYNR') }))).toEqual([409, 'strategy.not_eligible']);
  expect(await post(body({ capital: 0 }))).toEqual([422, 'form.invalid']);
  expect(await post(body({ mode: 'replay' }))).toEqual([422, 'form.invalid']);
  expect(await post(body({ limits: { ...LIMITS, risk_pct: 50 } }))).toEqual([422, 'form.invalid']);
  expect(await post(body(), 'work')).toEqual([422, 'space.wrong_market']);
  await act(page, 'kill.set', { connection_id: null, active: true, reason: 'test' });
  expect(await post(body({ capital: 99 }))).toEqual([409, 'risk.kill_switch']);
  await act(page, 'kill.set', { connection_id: null, active: false, reason: 'test' });
  const after = await get(page, 'sandbox/trade');
  expect(after.plans.length).toBe(before);
  expect((await market()).cash).toBe(50000);

  // while a session runs, a second start is refused
  await act(page, 'trade.start', body({ mode: 'replay', date: '2026-11-17' }));
  expect(await post(body())).toEqual([409, 'trade.busy']);
});
