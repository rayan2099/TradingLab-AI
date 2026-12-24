import { expect, test, type Page } from '@playwright/test';
import type { Lang } from '../src/i18n';
import { T, act, fullSandbox, get, noOverflow, reason, rid, shot, signUp, taskDone } from './helpers';

/* The nine journeys of the brief (section 7), done with the buttons the owner has. */
const DAY = '2026-11-17';
const rowWith = (page: Page, text: string) => page.getByRole('row').filter({ hasText: text });

for (const lang of ['ar', 'en'] as Lang[]) {
  const t = T(lang);

  test(`${lang}: 1–3 empty workspace, add a source, reopen it, write a rule beside its quote, review and revise it`, async ({ page }, info) => {
    await signUp(page, lang);
    // the real workspace starts empty: counts are zero, unavailable results are a dash
    await page.goto('/work/measure');
    await page.locator('[data-card]').first().waitFor();
    for (const c of await page.locator('[data-card] b').allInnerTexts()) expect(c).toBe('0');
    await page.goto('/work/overview');
    await expect(page.getByRole('link', { name: t('start.connect') })).toHaveAttribute('href', /settings\/connections\?add=1/);
    await expect(page.getByRole('link', { name: t('start.sandbox') })).toBeVisible();
    await shot(page, info, `empty-${lang}`);
    await page.getByRole('link', { name: t('start.source') }).click();
    const quote = 'لا ندخل قبل إغلاق الشمعة.';
    await page.locator('input[name=title]').fill('ملاحظات اختبار');
    await page.locator('input[name=author]').fill('كاتب الاختبار');
    await page.locator('input[name=origin]').fill('كُتبت أثناء الاختبار');
    await page.locator('select[name=rights]').selectOption('owned');
    await page.locator('textarea[name=body]').fill(`فقرة أولى عن السياق.\n\n${quote} ثم نراجع الحجم.`);
    await page.getByRole('button', { name: t('source.add'), exact: true }).click();
    await expect(rowWith(page, 'ملاحظات اختبار')).toBeVisible();
    await page.reload();
    await page.getByRole('link', { name: 'ملاحظات اختبار' }).click();
    await expect(page.locator('p', { hasText: quote })).toBeVisible();

    // no model is connected, so asking for extraction explains what is missing instead of failing silently
    await page.getByRole('button', { name: t('source.extract') }).click();
    await expect.poll(async () => (await get(page, 'work/list/tasks')).rows[0]?.block_code, { timeout: 30_000 }).toBe('model.not_connected');

    await page.goto('/work/library?tab=rule');
    await page.locator('summary', { hasText: t('item.add') }).click();
    await page.locator('input[name=title_ar]').fill('انتظار الإغلاق');
    await page.locator('input[name=title_en]').fill('Wait for the close');
    await page.locator('textarea[name=interpretation]').fill('الدخول بعد إغلاق الشمعة فقط.');
    // a quote that is not in the source is refused
    await page.locator('textarea[name=quote]').fill('نص غير موجود');
    await page.getByRole('button', { name: t('item.add'), exact: true }).click();
    await expect(page.getByText(t('error.source.quote_not_found'))).toBeVisible();
    await page.locator('textarea[name=quote]').fill(quote);
    await page.getByRole('button', { name: t('item.add'), exact: true }).click();
    await page.getByRole('link', { name: lang === 'ar' ? 'انتظار الإغلاق' : 'Wait for the close' }).click();
    await expect(page.locator('blockquote')).toContainText(quote);
    await expect(
      page
        .locator('.card')
        .filter({ hasText: t('item.read') })
        .first(),
    ).toContainText('الدخول بعد إغلاق الشمعة فقط.');
    await reason(page, t('review_do.accepted'), 'مطابق للنص');
    await expect(page.locator('.head .badge').first()).toContainText(t('review.accepted'));
    await page.locator('summary', { hasText: t('item.revise') }).click();
    await page.locator('textarea[name=interpretation]').fill('الدخول بعد إغلاق الشمعة وفوق القمة.');
    await page.locator('input[name=change_reason]').fill('توضيح');
    await page.getByRole('button', { name: t('item.revise'), exact: true }).click();
    const versions = page.getByLabel(t('col.version'));
    await expect(versions).toHaveValue('2');
    await versions.selectOption('1');
    await expect(page.getByText('الدخول بعد إغلاق الشمعة فقط.').first()).toBeVisible();
    await noOverflow(page, 'item');
  });

  test(`${lang}: 4–6, 8 hidden case, two feeds, from a number on the overview to the paragraph, a position to its close`, async ({ page }, info) => {
    await signUp(page, lang);
    await fullSandbox(page);

    // the answer is hidden until a verdict is recorded
    await page.goto('/sandbox/testing?tab=cases');
    await page.locator('tbody a').first().click();
    await expect(page.getByText(t('empty.answer'))).toBeVisible();
    await page.getByRole('button', { name: t('case.go') }).click();
    await expect(page.getByText(t('case.reference'))).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText(new RegExp(`${t('case.match')}|${t('case.differ')}`))).toBeVisible();
    // record a mistake and retest it
    await page.locator('summary', { hasText: t('finding.add') }).click();
    await page.locator('textarea[name=note]').fill('فُهم شرط الحجم على نحو خاطئ');
    await page.getByRole('button', { name: t('finding.add'), exact: true }).click();
    await page.getByRole('button', { name: t('finding.retest') }).click();
    await expect(
      page
        .locator('.badge')
        .filter({ hasText: t('finding.retested') })
        .first(),
    ).toBeVisible({ timeout: 40_000 });

    // every card opens exactly the records it counts
    await page.goto('/sandbox/measure');
    await page.locator('[data-card]').first().waitFor();
    await noOverflow(page, 'measure');
    const o = await get(page, 'sandbox/overview');
    for (const c of [...o.daily, ...o.mission]) {
      await page.goto(`/sandbox/${c.link}`);
      await expect(page.getByTestId('total').first(), c.key).toHaveText(t('ui.total', { n: c.value }));
    }

    // qualified, rejected and missing-data outcomes are all there, in both markets
    const verdicts = new Set<string>();
    for (const m of ['SYNR', 'SYNN']) {
      const all = await get(page, `sandbox/list/opportunities?market=${m}&size=100`);
      expect(all.total, m).toBeGreaterThan(0);
      for (const r of all.rows) for (const d of (await get(page, `sandbox/item/opportunity/${r.id}`)).decisions) verdicts.add(d.verdict);
    }
    for (const v of ['qualified', 'reject']) expect([...verdicts]).toContain(v);
    expect((await get(page, 'sandbox/list/incidents?kind=gap')).total + (await get(page, 'sandbox/list/incidents?kind=outage')).total).toBeGreaterThan(0);

    // overview, opportunity, evidence, paragraph
    const pos = (await get(page, 'sandbox/list/positions?open=no')).rows[0];
    await page.goto('/sandbox/overview');
    await page.goto(`/sandbox/opportunities/${pos.opportunity_id}`);
    for (const k of ['opp.verdict', 'opp.evidence', 'opp.passages', 'opp.timeline', 'position.title'])
      await expect(page.getByRole('heading', { name: t(k), exact: true })).toBeVisible();
    await expect(
      page
        .locator('.badge')
        .filter({ hasText: t('position.closed') })
        .first(),
    ).toBeVisible();
    await shot(page, info, `opportunity-${lang}`);
    await noOverflow(page, 'opportunity');
    await page.locator('blockquote footer a').first().click();
    await page.waitForURL('**/library/source/**');
    await expect(page.locator('p', { hasText: 'قاعدة: ندرس الشراء' })).toBeVisible();

    // the day's report
    const s = (await get(page, 'sandbox/list/sessions')).rows[0];
    await page.goto(`/sandbox/sessions/${s.id}`);
    await expect(page.getByRole('heading', { name: t('report.title') }).first()).toBeVisible();
    await noOverflow(page, 'session');
    // nothing synthetic reaches the real workspace
    const work = await get(page, 'work/overview');
    expect([...work.daily, ...work.mission].every((c: { value: number }) => c.value === 0)).toBe(true);
    expect((await get(page, 'work/list/positions')).total).toBe(0);
  });

  test(`${lang}: 7 change language mid-way, close the browser, come back to the same state, stop one feed`, async ({ page, context }) => {
    await signUp(page, lang);
    await fullSandbox(page, false);
    const run = await act(page, 'session.start', { exchange_id: 'SYNR', date: DAY, speed: 600, requestId: rid() });
    await act(page, 'session.start', { exchange_id: 'SYNN', date: DAY, speed: 600, requestId: rid() });
    await taskDone(page, run.task_id);
    await expect.poll(async () => (await get(page, 'sandbox/list/sessions')).total).toBe(2);

    // a draft and filters survive the switch, and no task is started by it
    await page.goto('/sandbox/library?tab=rule&review=accepted');
    await page.locator('summary', { hasText: t('item.add') }).click();
    await page.locator('input[name=title_ar]').fill('مسودة لم تُحفظ');
    const tasks = (await get(page, 'sandbox/list/tasks')).total;
    await page.getByTestId('lang').click();
    const other = lang === 'ar' ? 'en' : 'ar';
    await expect(page.locator('html')).toHaveAttribute('dir', other === 'ar' ? 'rtl' : 'ltr');
    await expect(page.locator('input[name=title_ar]')).toHaveValue('مسودة لم تُحفظ');
    await expect(page).toHaveURL(/review=accepted/);
    expect((await get(page, 'sandbox/list/tasks')).total).toBe(tasks);

    // Back restores the filters
    await page.locator('tbody a').first().click();
    await page.waitForURL(/library\/[0-9a-f-]{36}/);
    await page.goBack();
    await expect(page).toHaveURL(/review=accepted/);

    const id = (await get(page, 'sandbox/list/sessions?market=SYNR')).rows[0].id;
    await page.close();
    const again = await context.newPage();
    await again.goto(`/sandbox/sessions/${id}`);
    await expect(again.locator('html')).toHaveAttribute('lang', other);
    expect((await get(again, 'sandbox/list/sessions')).total).toBe(2);
    expect((await get(again, 'sandbox/list/tasks')).total).toBe(tasks);

    // stop one feed: the other one and both sessions carry on
    const feeds = (await get(again, 'sandbox/connect')).connections;
    const beta = feeds.find((c: { name: string }) => c.name === 'Beta Feed');
    await again.goto('/sandbox/settings/connections');
    await again
      .locator(`#c-${beta.id}`)
      .getByRole('button', { name: T(other)('connect.suspend') })
      .click();
    await expect(again.locator(`#c-${beta.id}`)).toHaveAttribute('data-state', 'suspended');
    await expect(again.locator('[data-conn=synthetic_alpha]')).toHaveAttribute('data-state', /connected|error/);
    for (const m of ['SYNR', 'SYNN']) {
      const r = (await get(again, `sandbox/list/sessions?market=${m}`)).rows[0];
      await act(again, 'session.control', { id: r.id, op: 'speed', speed: 50000 });
    }
    await expect.poll(async () => (await get(again, 'sandbox/list/sessions?status=done')).total, { timeout: 90_000 }).toBe(2);
    expect((await get(again, 'sandbox/list/sessions')).total).toBe(2);
  });

  test(`${lang}: 9 strategies: lineage, side by side, refuse with a reason, go back to an earlier version`, async ({ page }, info) => {
    await signUp(page, lang);
    await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
    await page.goto('/sandbox/strategies');
    const v2 = (await get(page, 'sandbox/list/strategies?market=SYNR')).rows.find((x: { active: boolean; strategy_version: number }) => x.active);
    await page.goto('/sandbox/strategies?tab=compare');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await noOverflow(page, 'compare');
    await page.goto(`/sandbox/strategies/${v2.id}`);
    await expect(page.getByText(t('strategy.parent')).first()).toBeVisible();
    await shot(page, info, `strategy-${lang}`);
    await noOverflow(page, 'strategy');
    // back to version 1, with a reason
    await page
      .getByRole('row')
      .filter({ hasText: 'v1' })
      .getByRole('button', { name: t('strategy.rollback') })
      .click();
    await page.getByLabel(t('field.reason')).fill('العودة إلى الأولى');
    await page
      .locator('form.row')
      .getByRole('button', { name: t('strategy.rollback') })
      .click();
    await expect(page.getByRole('button', { name: t('strategy.activate') })).toBeEnabled();
    const now = (await get(page, 'sandbox/list/strategies?market=SYNR')).rows.find((x: { active: boolean }) => x.active);
    expect(now.strategy_version).toBe(1);
    // refusing keeps the version and its reason on record
    await reason(page, t('stage_do.rejected'), 'لا يضيف شيئًا');
    await expect(page.locator('ol.time')).toContainText('لا يضيف شيئًا');
    expect((await get(page, 'sandbox/list/strategies')).total).toBe(4);
    await expect(page.getByText(t('strategy.why_not')).first()).toBeVisible();
  });
}
