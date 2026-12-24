import { expect, test, type Page } from '@playwright/test';
import { act, get, noOverflow, rid, shot, signUp, taskDone, T } from './helpers';

const state = (page: Page, step: string) => page.locator(`[data-day=${step}]`);

for (const lang of ['ar', 'en'] as const) {
  const t = T(lang);
  test(`${lang}: one day from the first step to the last, and a follow-up that comes back`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await signUp(page, lang);
    // a new workspace says what comes first
    await expect(state(page, 'prepare')).toHaveAttribute('data-state', 'todo');
    await page.goto('/sandbox/overview');
    await page.getByRole('button', { name: t('sandbox.start') }).click();
    await page.getByRole('button', { name: t('day.demo_feed') }).click({ timeout: 90_000 });
    const go = state(page, 'prepare').getByRole('link', { name: t('trade.go') });
    await expect(go).toBeVisible({ timeout: 90_000 });
    await shot(page, info, `today-prepare-${lang}`);
    await noOverflow(page, 'today');

    // from here every step is reached with the one "next" button
    await go.click();
    await page.getByRole('button', { name: t('trade.start') }).click();
    await expect(page.getByText(t('trade.is_trading', { market: '' }).trim())).toBeVisible({ timeout: 60_000 });
    await page.goto('/sandbox/overview');
    await expect(state(page, 'follow')).toHaveAttribute('data-state', 'now', { timeout: 60_000 });
    await page.goto('/sandbox/portfolio');
    const next = page.getByTestId('next-step');
    await expect(next).toHaveText(t('day.next_step', { step: t('day.follow') }));
    await next.click();
    await page.waitForURL('**/sandbox/desk');
    await expect(page.getByTestId('desk-state')).toBeVisible();
    await shot(page, info, `strip-desk-${lang}`);
    const run = (await get(page, 'sandbox/list/sessions')).rows[0];
    await act(page, 'session.control', { id: run.id, op: 'speed', speed: 20000 });
    await expect(next).toHaveText(t('day.next_step', { step: t('day.review') }), { timeout: 90_000 });
    await page.goto('/sandbox/overview');
    await expect(state(page, 'review').getByRole('link', { name: t('day.review_go') })).toBeVisible();
    await shot(page, info, `today-review-${lang}`);
    await page.goto('/sandbox/library');
    await next.click();
    await page.waitForURL(`**/sandbox/sessions/${run.id}#review`);
    await expect(page.getByRole('heading', { name: t('day.review_title') })).toBeVisible();
    await shot(page, info, `review-${lang}`);
    await noOverflow(page, 'review');

    // the conclusion is saved with a follow-up that is already due
    const today = (await get(page, 'sandbox/today?tz=Asia/Riyadh')).today;
    const card = page.locator('#review');
    await card.getByLabel(t('day.followed_q')).selectOption('partly');
    await card.getByLabel(t('day.note')).fill('ملاحظة تجريبية');
    await card.getByLabel(t('day.follow_up')).fill('فحص الفجوة');
    await card.getByLabel(t('day.due')).fill(today);
    await card.getByRole('button', { name: t('day.save') }).click();
    await expect(card.getByText(t('followed.partly')).first()).toBeVisible();
    await expect(next).toHaveText(t('day.next_step', { step: t('day.improve') }));
    await next.click();
    const improve = state(page, 'improve');
    await expect(improve.getByText('فحص الفجوة')).toBeVisible();
    await shot(page, info, `today-improve-${lang}`);
    await improve.getByRole('button', { name: t('day.tomorrow') }).click();
    await expect(page.getByText(t('day.all_done')).first()).toBeVisible();
    for (const s of ['check', 'prepare', 'follow', 'review', 'improve']) await expect(state(page, s)).toHaveAttribute('data-state', 'done');
    await shot(page, info, `today-done-${lang}`);

    // finishing it records the result
    const f = page.locator('[data-follow]').first();
    await f.locator('summary').click();
    await f.getByLabel(t('day.outcome')).fill('تم');
    await f.getByRole('button', { name: t('day.done') }).click();
    await expect(page.locator('[data-follow]')).toHaveCount(0);

    // practice never counts as proof, and the other workspace saw none of this
    const goal = await get(page, 'sandbox/goal');
    expect(goal.markets.map((m: { verdict: string }) => m.verdict)).toEqual(goal.markets.map(() => 'none'));
    expect((await get(page, 'work/today')).days).toEqual([]);
    await page.goto('/sandbox/measure');
    await expect(page.locator('[data-road]').first()).toBeVisible();
    await page.locator('[data-card]').first().waitFor();
    await shot(page, info, `measure-${lang}`);
    await noOverflow(page, 'measure');

    // the next practice day follows the last one
    const market = (await get(page, 'sandbox/trade')).markets.find((m: { next_date: string }) => m.next_date);
    expect(market.next_date > '2026-11-17').toBe(true);
    await taskDone(page, (await act(page, 'session.start', { exchange_id: market.id, date: market.next_date, speed: 20000, requestId: rid() })).task_id);
    await expect.poll(async () => (await get(page, 'sandbox/today')).facts.unreviewed, { timeout: 90_000 }).toBe(1);
  });
}
