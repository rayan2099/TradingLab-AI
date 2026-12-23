import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import type { Lang } from '../src/i18n';
import { T, act, fullSandbox, get, noOverflow, reason, rid, shot, signUp, taskDone, type Json } from './helpers';

/* Lesson import, the fictional lesson from file to decision, and assignments written in words. */
const LESSON = readFileSync('../worker/tests/fixtures/TradingLab_QA_001_AR.txt');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SRT = '1\n00:00:01,000 --> 00:00:04,000\nننتظر إغلاق الشمعة\n\n2\n00:12:30,000 --> 00:12:33,000\nقاعدة: لا ندخل قبل الإغلاق.\n';
const file = (name: string, buffer: Buffer | string, mimeType = 'text/plain') => ({ name, mimeType, buffer: Buffer.from(buffer) });

async function importFiles(page: Page, t: ReturnType<typeof T>, space: string, files: ReturnType<typeof file>[]) {
  await page.goto(`/${space}/library`);
  await page.locator('summary', { hasText: t('lesson_import.title') }).click();
  const form = page.locator('form').filter({ has: page.locator('input[name=files]') });
  await form.locator('input[name=files]').setInputFiles(files);
  await form.locator('input[name=author]').fill('TradingLab QA');
  await form.locator('input[name=origin]').fill('درس خيالي للاختبار');
  await form.locator('select[name=rights]').selectOption('owned');
  await form.getByRole('button', { name: t('lesson_import.go'), exact: true }).click();
  await expect(page.locator('[role=status] tbody tr')).toHaveCount(files.length);
}

for (const lang of ['ar', 'en'] as Lang[]) {
  const t = T(lang);

  test(`${lang}: many files at once, each with its own result, subtitles with times, pictures and recordings`, async ({ page }, info) => {
    await signUp(page, lang);
    const files = [
      file('TradingLab_QA_001_AR.txt', LESSON),
      file('TradingLab_QA_001_AR-2.png', PNG, 'image/png'),
      file('درس مترجم.srt', SRT),
      file('empty.txt', ' \n'),
      file('broken.txt', Buffer.from([0x25, 0x50, 0, 1, 2])),
      file('orphan.png', PNG, 'image/png'),
      file('fake.mp4', 'x', 'video/mp4'),
      file('notes.docx', 'x', 'application/octet-stream'),
    ];
    await importFiles(page, t, 'work', files);
    const line = (name: string) => page.locator('[role=status] tbody tr').filter({ hasText: name });
    for (const [name, state] of [
      ['QA_001_AR.txt', 'stored'],
      ['QA_001_AR-2.png', 'attached'],
      ['.srt', 'stored'],
      ['empty.txt', 'empty'],
      ['broken.txt', 'not_text'],
      ['orphan.png', 'no_lesson'],
      ['fake.mp4', 'recording'],
      ['notes.docx', 'unsupported'],
    ])
      await expect(line(name), name).toContainText(t(`import_state.${state}`));
    await expect(line('QA_001_AR.txt')).toContainText(t('lesson_import.passages', { n: 6 }));
    await shot(page, info, `import-${lang}`);
    await noOverflow(page, 'import');
    const sources = (await get(page, 'work/list/sources')).rows as Json[];
    expect(sources).toHaveLength(2);

    // the same files again add nothing
    await importFiles(page, t, 'work', files.slice(0, 3));
    for (const n of ['QA_001_AR.txt', 'QA_001_AR-2.png', '.srt']) await expect(line(n), n).toContainText(t('import_state.repeated'));
    expect((await get(page, 'work/list/sources')).total).toBe(2);

    // subtitles keep their place in the recording
    await line('.srt').getByRole('link').click();
    await page.waitForURL('**/library/source/**');
    await expect(page.getByText('00:12:30', { exact: true })).toBeVisible();

    // the picture is shown from behind sign-in, and a recording is linked at its time and passage
    await page.goto(`/work/library/source/${sources.find((s) => s.title.includes('QA_001'))!.id}`);
    const img = page.locator('img[src*="/media/"]');
    await expect.poll(() => img.evaluate((x: HTMLImageElement) => x.naturalWidth)).toBeGreaterThan(0);
    await expect(page.getByText(t('media.note'))).toBeVisible();
    await page.locator('summary', { hasText: t('media.add') }).click();
    await page.locator('select[name=kind]').selectOption('video');
    await page.locator('input[name=caption]').fill('شرح الإغلاق القوي');
    await page.locator('input[name=url]').last().fill('https://video.example/lesson');
    await page.locator('input[name=at]').fill('12:30');
    await page.locator('select[name=passage]').selectOption('4');
    await page.getByRole('button', { name: t('media.add'), exact: true }).click();
    const row = page.locator('li').filter({ hasText: 'شرح الإغلاق القوي' });
    await expect(row).toContainText('00:12:30');
    await expect(row).toContainText(t('media.passage', { n: 4 }));
    await shot(page, info, `media-${lang}`);
    await noOverflow(page, 'media');
    await row.getByRole('button', { name: t('media.remove') }).click();
    await expect(row).toHaveCount(0);
  });

  test(`${lang}: the fictional lesson goes from its file to a decision that points back to it`, async ({ page }, info) => {
    await signUp(page, lang);
    await taskDone(page, (await act(page, 'sandbox.start', { requestId: rid() })).task_id);
    await importFiles(page, t, 'sandbox', [file('TradingLab_QA_001_AR.txt', LESSON)]);
    await page.locator('[role=status] tbody a').click();
    await page.waitForURL('**/library/source/**');
    const source = page.url().split('/').pop()!;
    await page.getByRole('button', { name: t('source.extract') }).click();
    await expect.poll(async () => (await get(page, `sandbox/item/source/${source}`)).chain.length, { timeout: 60_000 }).toBe(1);
    const chain = page.locator('.card').filter({ has: page.getByRole('heading', { name: t('chain.title'), exact: true }) });
    await page.reload();
    await expect(chain).toContainText(t('chain_state.needs_review'));

    // the rule carries the words of the rule and of its exception, then the owner accepts it
    await chain.locator('tbody a').first().click();
    await expect(page.locator('blockquote')).toHaveCount(2);
    await expect(page.locator('blockquote').first()).toContainText('75%');
    await expect(page.locator('blockquote').last()).toContainText('نمتنع عن الحكم');
    await reason(page, t('review_do.accepted'), 'مطابق للنص');
    await expect(page.locator('.head .badge').first()).toContainText(t('review.accepted'));
    const rule = (await get(page, `sandbox/item/source/${source}`)).chain[0].id;
    await page.goto(`/sandbox/library/source/${source}`);
    await expect(chain).toContainText(t('chain_state.needs_strategy'));

    // the owner writes the testable form of the accepted words, then it judges a case
    const version = await act(page, 'strategy.create', {
      kind: 'baseline',
      name_ar: 'درس خيالي 001',
      name_en: 'Fictional lesson 001',
      exchange_id: 'SYNR',
      explain: {},
      rule_ids: [rule],
      spec: {
        tf: '15m',
        conditions: [
          { id: 'close', role: 'trigger', type: 'strong_close', min: 0.75 },
          { id: 'volume', role: 'confirm', type: 'volume_ratio_min', n: 2, min: 1.5 },
        ],
        stop: { type: 'signal_low', ticks: 1 },
        target_r: 2,
        max_bars: 5,
      },
    });
    await page.reload();
    await expect(chain).toContainText(t('chain_state.needs_decision'));
    const cases = (await get(page, 'sandbox/list/cases?market=SYNR')).rows as Json[];
    await taskDone(page, (await act(page, 'case.decide', { case_id: cases[0].id, version_id: version.id, requestId: rid() })).task_id);
    await page.reload();
    await expect(chain).toContainText(t('chain_state.traced'));
    await expect(chain).toContainText(t('chain.note'));
    await shot(page, info, `chain-${lang}`);
    await noOverflow(page, 'chain');
    // the lesson forbids orders, and nothing of it reaches the real workspace
    expect((await get(page, 'sandbox/list/orders')).total).toBe(0);
    expect((await get(page, 'work/list/sources')).total).toBe(0);
  });

  test(`${lang}: written assignments: every suggested wording runs, an unclear one says so and can be reworded`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await signUp(page, lang);
    await fullSandbox(page, false);
    const title = (await get(page, 'sandbox/list/sources')).rows[0].title;
    const [a, b] = [t('market.SYNR'), t('market.SYNN')];
    const send = async (text: string) => {
      const before = new Set(((await get(page, 'sandbox/list/tasks?size=100')).rows as Json[]).map((x) => x.id));
      await page.goto('/sandbox/agent');
      await page.locator('textarea[name=text]').fill(text);
      await page.getByRole('button', { name: t('agent.send'), exact: true }).click();
      let id = '';
      await expect
        .poll(
          async () =>
            (id = ((await get(page, 'sandbox/list/tasks?size=100')).rows as Json[]).find((x) => x.kind === 'assignment' && !before.has(x.id))?.id ?? ''),
        )
        .not.toBe('');
      return id;
    };
    const wanted: [string, string][] = [
      ['connections', 'connection.test'],
      ['snapshot', 'snapshot.build'],
      ['extract', 'rule.extract'],
      ['discover', 'strategy.discover'],
      ['compare', 'experiment.run'],
      ['replay', 'session.start'],
    ];
    for (const [k, kind] of wanted) {
      const text = T(lang)(`assignment_example.${k}`, { a, b }).replace(lang === 'ar' ? 'عنوان الدرس' : 'lesson title', title);
      const id = await send(text);
      const state = async () => {
        const x = (await get(page, `sandbox/item/task/${id}`)).task;
        return ['queued', 'running'].includes(x.status) ? 'working' : [x.status, x.block_code ?? x.error_code].filter(Boolean).join(' ');
      };
      await expect.poll(state, { timeout: 90_000, message: text }).not.toBe('working');
      expect(await state(), text).toBe('done');
      const d = await get(page, `sandbox/item/task/${id}`);
      expect(d.steps.length, text).toBeGreaterThan(0);
      for (const s of d.steps) expect([s.kind, s.status], text).toEqual([kind, 'done']);
      if (k === 'compare') {
        await page.goto(`/sandbox/agent/${id}`);
        await expect(page.getByText(t('assignment.understood'))).toBeVisible();
        await shot(page, info, `assignment-${lang}`);
        await noOverflow(page, 'assignment');
      }
    }

    // one unclear part stops the whole assignment, names the part and starts nothing
    const orders = (await get(page, 'sandbox/list/orders')).total;
    const id = await send(lang === 'ar' ? 'اجعلني غنيًا هذا الأسبوع' : 'Make me rich this week');
    await taskDone(page, id, 'blocked');
    await page.goto(`/sandbox/agent/${id}`);
    await expect(page.getByText(t('assignment.title'), { exact: true })).toBeVisible();
    expect((await get(page, `sandbox/item/task/${id}`)).steps).toHaveLength(0);
    await shot(page, info, `unclear-${lang}`);
    await page.locator('textarea[name=text]').fill(t('assignment_example.connections'));
    await page.getByRole('button', { name: t('agent.send'), exact: true }).click();
    await expect.poll(async () => (await get(page, `sandbox/item/task/${id}`)).task.status).toBe('cancelled');
    await expect
      .poll(
        async () =>
          ((await get(page, 'sandbox/list/tasks?size=100')).rows as Json[]).filter(
            (x) => x.kind === 'assignment' && x.status !== 'done' && x.status !== 'cancelled',
          ).length,
        {
          timeout: 60_000,
        },
      )
      .toBe(0);
    expect((await get(page, 'sandbox/list/orders')).total).toBe(orders);
  });
}

test('pictures are checked by their bytes and stay private', async ({ page, browser }) => {
  await signUp(page);
  const src = await act(page, 'source.add', { title: 'د', author: 'أ', origin: 'ب', rights: 'owned', speaker: 'original', lang: 'ar', body: 'نص' }, 'work');
  const h = { origin: new URL(page.url()).origin };
  const add = (data: Buffer, who = page) =>
    who.request.post('/api/v1/work/action/media.add', { data: { source_id: src.id, kind: 'image', caption: 'x', data: data.toString('base64') }, headers: h });
  expect((await add(Buffer.from('<svg onload="alert(1)"/>'))).status()).toBe(422);
  expect((await add(Buffer.concat([PNG, Buffer.alloc(2_000_001)]))).status()).toBeGreaterThanOrEqual(400);
  const m = await (await add(PNG)).json();
  const seen = await page.request.get(`/api/v1/work/media/${m.id}`);
  expect([seen.status(), seen.headers()['content-type'], seen.headers()['x-content-type-options']]).toEqual([200, 'image/png', 'nosniff']);
  // erasing the sandbox erases its pictures and leaves the real ones
  const trial = await act(page, 'source.add', { title: 'د', author: 'أ', origin: 'ب', rights: 'owned', speaker: 'original', lang: 'ar', body: 'نص' });
  const gone = await act(page, 'media.add', { source_id: trial.id, kind: 'image', caption: 'x', data: PNG.toString('base64') });
  await act(page, 'sandbox.reset');
  await expect.poll(async () => (await page.request.get(`/api/v1/sandbox/media/${gone.id}`)).status()).toBe(404);
  expect((await page.request.get(`/api/v1/work/media/${m.id}`)).status()).toBe(200);
  const other = await (await browser.newContext()).newPage();
  await signUp(other);
  expect((await other.request.get(`/api/v1/work/media/${m.id}`)).status()).toBe(404);
  expect((await add(PNG, other)).status()).toBe(404);
  expect((await (await browser.newContext()).request.get(`${h.origin}/api/v1/work/media/${m.id}`)).status()).toBe(401);
});
