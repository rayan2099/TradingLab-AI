import { randomUUID } from 'node:crypto';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { translate, type Lang } from '../src/i18n';

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- API rows
export const T =
  (lang: Lang) =>
  (key: string, params: Json = {}) =>
    translate(lang, key, params, null) ?? `missing key ${key}`;

export async function signUp(page: Page, lang: Lang = 'ar') {
  await page.goto('/login');
  if (lang === 'en') await page.getByRole('button', { name: 'English' }).click();
  const t = T(lang);
  await page.getByRole('button', { name: t('auth.to_signup') }).click();
  const email = `e2e-${randomUUID()}@example.test`;
  await page.locator('input[name=email]').fill(email);
  await page.locator('input[name=password]').fill('long-enough-1');
  await page.getByRole('button', { name: t('auth.signup'), exact: true }).click();
  await page.waitForURL('**/work/overview');
  return email;
}
export const get = async (page: Page, path: string): Promise<Json> => {
  const r = await page.request.get(`/api/v1/${path}`);
  expect(r.status(), path).toBe(200);
  return r.json();
};
export async function act(page: Page, name: string, data: Json = {}, space = 'sandbox'): Promise<Json> {
  const r = await page.request.post(`/api/v1/${space}/action/${name}`, { data, headers: { origin: new URL(page.url()).origin } });
  const j = await r.json();
  expect(r.status(), `${name} ${JSON.stringify(j)}`).toBe(200);
  return j;
}
export const rid = () => randomUUID();
export const taskDone = (page: Page, id: string, status = 'done', space = 'sandbox') =>
  expect.poll(async () => (await get(page, `${space}/item/task/${id}`)).task.status, { timeout: 90_000, message: `task ${id}` }).toBe(status);

/** Demo data, both connectors and a finished replay in both markets, through the same API the buttons use. */
export async function fullSandbox(page: Page, sessions = true) {
  await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
  for (const [k, n] of [
    ['synthetic_alpha', 'Alpha Feed'],
    ['synthetic_beta', 'Beta Feed'],
  ])
    await taskDone(page, (await act(page, 'connection.add', { provider_key: k, name: n, requestId: rid() })).task_id);
  if (!sessions) return;
  for (const m of ['SYNR', 'SYNN'])
    await taskDone(page, (await act(page, 'session.start', { exchange_id: m, date: '2026-11-17', speed: 20000, requestId: rid() })).task_id);
  await expect.poll(async () => (await get(page, 'sandbox/list/sessions?status=done')).total, { timeout: 90_000 }).toBe(2);
}
export async function noOverflow(page: Page, where: string) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(over, `${where} is wider than the screen`).toBeLessThanOrEqual(0);
}
/** Saved only when SHOTS is set, to be looked at or used in the documentation. */
export const shot = async (page: Page, info: TestInfo, name: string) => {
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${info.project.name}-${name}.png`, fullPage: true });
};
/** Presses a button that asks for a written reason, writes it and confirms. */
export async function reason(page: Page, label: string, why: string) {
  await page.getByRole('button', { name: label, exact: true }).click();
  await page
    .getByLabel(translate('ar', 'field.reason'), { exact: true })
    .or(page.getByLabel(translate('en', 'field.reason'), { exact: true }))
    .fill(why);
  await page.locator('form.row').getByRole('button', { name: label, exact: true }).click();
}
