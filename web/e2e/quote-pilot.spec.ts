import { expect, test } from '@playwright/test';
import { get, signUp } from './helpers';

test('quote pilot is a separate work-only opt-in with an explicit date', async ({ page }) => {
  await signUp(page, 'en');
  await page.goto('/work/opportunities?tab=quotes');
  await expect(page.getByRole('heading', { name: 'Delayed quote paper pilot' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Arm paper pilot' })).toBeDisabled();
  const data = await get(page, 'work/quote-pilot');
  expect(data.pilots).toEqual([]);
  expect(data.observations).toEqual([]);
  const r = await page.request.post('/api/v1/sandbox/action/quote-pilot.arm', {
    data: { date: '2026-12-27' },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(r.status()).toBe(403);
  await page.goto('/sandbox/opportunities?tab=quotes');
  await expect(page.getByRole('heading', { name: 'Delayed quote paper pilot' })).toHaveCount(0);
});
