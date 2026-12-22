import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import type { Lang } from '../src/i18n';
import { T, act, fullSandbox, get, noOverflow, rid, shot, signUp, taskDone } from './helpers';

/* Agents Performance, from the first test to the permanent history, with the buttons the owner has. */
for (const lang of ['ar', 'en'] as Lang[]) {
  const t = T(lang);
  const l = (en: string, ar: string) => (lang === 'ar' ? ar : en);

  test(`${lang}: test two agents, allow them, compare them fairly, read and export the history, withdraw`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await signUp(page, lang);
    await fullSandbox(page, false);
    await page.goto('/sandbox/agents-performance');
    const report = page.getByTestId('agent-report');
    await expect(report.getByText(l('No session history yet.', 'لا توجد جلسات مسجلة بعد.'))).toBeVisible();
    await expect(page.getByText(t('agents.need_grant'))).toBeVisible();

    await page.locator('summary', { hasText: t('agents.test') }).click();
    for (const agent of ['synthetic.atlas', 'synthetic.cedar']) {
      await page.locator('select[name=exchange_id]').selectOption('SYNR');
      await page.locator('select[name=agent]').selectOption(agent);
      await page.getByRole('button', { name: t('agents.test'), exact: true }).click();
      const card = page.locator(`[data-agent="${agent}"]`);
      await expect(card).toContainText(t('agent_status.pending'), { timeout: 60_000 });
      await expect(card.locator('li').filter({ hasText: t('cap_result.passed') })).toHaveCount(5);
      await card.getByRole('button', { name: t('agents.grant') }).click();
      await expect(card).toContainText(t('agent_status.active'));
    }

    // the same two dates for both agents and the built-in rules
    await page.locator('#agent-compare input[name=from]').fill('2026-11-16');
    await page.locator('#agent-compare input[name=to]').fill('2026-11-17');
    await page.getByRole('button', { name: t('agents.compare_go') }).click();
    await expect
      .poll(async () => (await get(page, 'sandbox/list/tasks?size=50')).rows.find((x: { kind: string }) => x.kind === 'agent.compare')?.status, {
        timeout: 120_000,
      })
      .toBe('done');
    await page.getByRole('button', { name: t('agents.refresh') }).click();
    await report.getByRole('button', { name: l('Match conditions', 'توحيد ظروف المقارنة') }).click();
    await expect(report.getByText(l('Matched conditions', 'ظروف متطابقة'), { exact: true })).toBeVisible();
    await expect(report.getByText(l('Highest realized net', 'أعلى صافي ربح محقق'))).toBeVisible();
    await expect(report.locator('tbody tr')).toHaveCount(3);
    await noOverflow(page, 'agents performance');
    await shot(page, info, `agents-compare-${lang}`);

    // totals on screen are the totals of the stored trades
    const total = await get(page, 'sandbox/agents-performance?market=SYNR&mode=replay');
    const atlas = total.groups.find((x: { agent: string }) => x.agent === 'synthetic.atlas');
    const trades = await get(page, `sandbox/agents-performance/history?view=trades&market=SYNR&mode=replay&agent=synthetic.atlas&version=${atlas.version}`);
    expect(trades.rows.reduce((n: number, x: { net: number }) => n + x.net, 0)).toBeCloseTo(atlas.net, 4);

    // one agent: every table opens, reasons are in words, and the export holds every page
    await report.locator('tbody').getByRole('button', { name: /Atlas/ }).click();
    for (const tab of [l('Trades', 'الصفقات'), l('Orders', 'الأوامر'), l('Decisions', 'القرارات')]) {
      await report.getByRole('button', { name: tab, exact: true }).click();
      await expect(report.locator('tbody tr').first()).toBeVisible();
      await expect(report.locator('table')).not.toContainText(/agent\.|data\.|risk\./);
    }
    await expect(report.locator('tbody tr')).toHaveCount(50);
    const saved = page.waitForEvent('download');
    await report.getByRole('button', { name: l('Export CSV', 'تصدير CSV') }).click();
    const csv = await readFile(await (await saved).path(), 'utf8');
    expect(csv.startsWith('\ufeff')).toBe(true);
    expect(csv.trim().split('\r\n')).toHaveLength(atlas.decisions + 1);
    await report.getByRole('button', { name: l('Load more', 'تحميل المزيد') }).click();
    await expect(report.locator('tbody tr')).not.toHaveCount(50);
    await noOverflow(page, 'agent history');
    await shot(page, info, `agents-history-${lang}`);
    await report.getByRole('button', { name: l('Select for review', 'اختيار للمراجعة') }).click();
    await expect(report.getByText(l('This selection grants no trading rights.', 'هذا الاختيار لا يمنح صلاحية التداول.'))).toBeVisible();

    // erasing the sandbox keeps the results
    await act(page, 'sandbox.reset');
    await page.reload();
    await report.getByRole('button', { name: l('All agents · All markets', 'كل الوكلاء · جميع الأسواق') }).click();
    await expect(report.locator('tbody tr')).toHaveCount(3);
    await report.locator('tbody').getByRole('button', { name: /Atlas/ }).click();
    await expect(report.getByText(l('from an erased sandbox', 'من تجربة مُسحت')).first()).toBeVisible();
    const kept = await get(page, 'sandbox/agents-performance?market=SYNR&mode=replay');
    expect(kept.groups.find((x: { agent: string }) => x.agent === 'synthetic.atlas').net).toBeCloseTo(atlas.net, 4);
  });
}

test('en: permission is the owner’s, checked on the server, and withdrawing it stops the session', async ({ page }) => {
  test.setTimeout(180_000);
  const t = T('en');
  await signUp(page, 'en');
  await fullSandbox(page, false);
  await taskDone(page, (await act(page, 'agent.assess', { exchange_id: 'SYNR', runtime: 'synthetic.atlas', requestId: rid() })).task_id);
  const check = (await get(page, 'sandbox/agents-performance/access')).checks[0];
  const post = (space: string, name: string, data: object) =>
    page.request.post(`/api/v1/${space}/action/${name}`, { data, headers: { origin: new URL(page.url()).origin } });
  // nothing starts before the owner agrees, and a synthetic agent never enters real work
  expect(
    (await post('sandbox', 'agent.session', { permission_id: check.id, exchange_id: 'SYNR', date: '2026-11-17', speed: 300, requestId: rid() })).status(),
  ).toBe(404);
  expect((await post('work', 'agent.assess', { exchange_id: 'XSAU', runtime: 'synthetic.atlas', requestId: rid() })).status()).toBe(403);
  const g = await act(page, 'agent.permission', { id: check.id, active: true, previous: null });
  // a second click on an old page changes nothing
  expect((await post('sandbox', 'agent.permission', { id: check.id, active: false, previous: null })).status()).toBe(409);
  const task = (await act(page, 'agent.session', { permission_id: g.id, exchange_id: 'SYNR', date: '2026-11-17', speed: 300, requestId: rid() })).task_id;
  await taskDone(page, task);
  const id = (await get(page, `sandbox/item/task/${task}`)).task.output.session_id;
  await page.goto(`/sandbox/sessions/${id}`);
  await expect(page.getByText('Atlas (synthetic)').first()).toBeVisible();
  // pause and resume go through the permission check
  await page.getByRole('button', { name: t('op.pause') }).click();
  await page.getByRole('button', { name: t('op.resume') }).click();
  await expect(page.getByRole('button', { name: t('op.pause') })).toBeVisible({ timeout: 30_000 });
  await page.goto('/sandbox/agents-performance');
  await page
    .locator('#agent-access')
    .getByRole('button', { name: t('agents.revoke') })
    .click();
  await expect.poll(async () => (await get(page, `sandbox/item/session/${id}`)).session.status, { timeout: 30_000 }).toBe('cancelled');
  expect((await get(page, 'sandbox/list/alerts')).rows.map((x: { code: string }) => x.code)).toContain('agent_stopped');
  await page.locator('summary', { hasText: t('agents.log') }).click();
  await expect(page.getByText(t('agent_log.withdrawn')).first()).toBeVisible();
  // the owner's own totals never include an agent's account
  expect((await get(page, 'sandbox/shell')).accounts).toHaveLength(2);
});
