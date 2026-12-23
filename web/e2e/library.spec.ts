import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import type { Lang } from '../src/i18n';
import { T, act, fullSandbox, get, noOverflow, rid, shot, signUp, taskDone } from './helpers';

/* The shared library from import to evidence, on a small invented library. */
const TOOLS = `http://127.0.0.1:${process.env.KNOWLEDGE_PORT || 8787}`;
const bring = (email: string, space: string) =>
  execFileSync(join(__dirname, '../../worker/.venv/bin/python'), [join(__dirname, 'invented_library.py'), email, space], {
    cwd: join(__dirname, '../../worker'),
  });

for (const lang of ['ar', 'en'] as Lang[]) {
  const t = T(lang);
  test(`${lang}: approve the library, search it, let two agents study it by task and by key, and read the evidence`, async ({ page, request }, info) => {
    test.setTimeout(240_000);
    const email = await signUp(page, lang);
    await fullSandbox(page, false);
    bring(email, 'sandbox');

    await page.goto('/sandbox/library?tab=shared');
    const [foundation, ray] = [page.locator('#collection-AA'), page.locator('#collection-RAY')];
    for (const [card, numbers] of [
      [foundation, { lessons: 1, units: 5, links: 4, cases: 0, experiments: 0, citations: 6, released: 0 }],
      [ray, { lessons: 2, units: 4, links: 5, cases: 2, experiments: 2, citations: 7, released: 0 }],
    ] as const) {
      for (const [k, n] of Object.entries(numbers)) await expect(card.getByTestId(`shared-${k}`)).toHaveText(String(n));
      const approve = card.getByRole('button', { name: t('shared.approve') });
      await expect(approve).toBeDisabled();
      await card.locator('select[name=rights]').selectOption('permitted');
      await card.locator('input[name=reviewed]').check();
      await approve.click();
      await expect(card.getByTestId('shared-released')).toHaveText(String(numbers.citations));
      await expect(approve).toHaveCount(0);
    }
    await expect(foundation).toContainText(t('shared.foundation'));
    await expect(ray).toContainText(t('shared.complementary'));
    await expect(ray).toContainText(t('shared.gaps'));
    await noOverflow(page, 'collections');
    await shot(page, info, `collections-${lang}`);

    // one search box, both languages, all kinds of record
    for (const q of ['trapped buyer', 'المُشتري العالق']) {
      await page.getByRole('searchbox').fill(q);
      await expect(page.locator('tbody tr').filter({ hasText: 'RAY-002' })).toHaveCount(1);
      await expect(page.locator('tbody')).not.toContainText('RAY-004');
    }
    await page.getByRole('searchbox').fill('stop');
    await expect(page.locator('tbody')).toContainText('RAY-EXP-002');
    await noOverflow(page, 'shared library');
    await shot(page, info, `library-${lang}`);
    await page.getByRole('searchbox').fill('RAY-001');
    await page.locator('tbody a', { hasText: 'RAY-001' }).first().click();
    await expect(page.getByText(new RegExp(`${t('shared.depends')} \\(2\\)`))).toBeVisible();
    await expect(page.getByText(new RegExp(`${t('shared.needed_by')} \\(1\\)`))).toBeVisible();
    await noOverflow(page, 'library entry');

    for (const s of ['atlas', 'cedar'])
      await taskDone(page, (await act(page, 'agent.assess', { exchange_id: 'SYNR', runtime: `synthetic.${s}`, requestId: rid() })).task_id);
    await page.goto('/sandbox/agents-performance');
    for (const s of ['atlas', 'cedar']) {
      const a = page.locator(`[data-study="synthetic.${s}"]`);
      await expect(a).toContainText(t('study_status.none'));
      await a.locator('summary', { hasText: t('study.choose') }).click();
      await a.getByRole('button', { name: t('study.all') }).click();
      const save = a.getByRole('button', { name: t('study.save', { n: 13 }) });
      await expect(save).toBeDisabled();
      await a.locator('input[name=study-reviewed]').check();
      await save.click();
      await expect(a).toContainText(t('study_status.active'));
    }

    // Atlas studies inside the platform and leaves a strategy of its own
    const atlas = page.locator('[data-study="synthetic.atlas"]');
    await atlas.locator('input[name=question]').fill(lang === 'ar' ? 'الحجم' : 'volume');
    await atlas.getByRole('button', { name: t('study.start') }).click();
    await expect(page.locator('#agent-studies')).toContainText(t('study.baseline_kept'), { timeout: 60_000 });

    // Cedar comes from outside with a key that is shown once
    const cedar = page.locator('[data-study="synthetic.cedar"]');
    await cedar.locator('summary', { hasText: t('study.outside') }).click();
    await cedar.getByRole('button', { name: t('study.key_new') }).click();
    const key = await cedar.getByTestId('agent-key').innerText();
    const headers = { Authorization: `Bearer ${key}` };
    const opened = await request.post(`${TOOLS}/v1/sessions`, { headers });
    expect(opened.status()).toBe(201);
    const session = { ...headers, 'Study-Session': (await opened.json()).session_id as string };
    const got = await (await request.post(`${TOOLS}/v1/tools/knowledge_search`, { headers: session, data: { query: 'المشتري' } })).json();
    const quote = got.results.find((x: { citation_id: string }) => x.citation_id === got.confirm.citation_id).quote as string;
    const said = quote
      .split(/\s+/)
      .filter(Boolean)
      .slice(got.confirm.from_word - 1, got.confirm.from_word - 1 + got.confirm.words);
    const ok = await request.post(`${TOOLS}/v1/tools/knowledge_confirm`, { headers: session, data: { receipt_id: got.receipt_id, words: said.join(' ') } });
    expect((await ok.json()).matched).toBe(true);

    const history = page.locator('#agent-retrievals');
    await expect(history.locator('details')).toHaveCount(3, { timeout: 15_000 });
    await expect(history.locator('[data-retrievals]')).toHaveCount(2);
    await history.locator('details').first().click();
    await expect(history.locator('details').first()).toContainText(t('channel.api'));
    await expect(history.locator('details').first()).toContainText(t('receipt.matched'));
    await expect(history.locator('details').first()).toContainText(quote.slice(0, 20));
    await noOverflow(page, 'agent retrievals');
    await shot(page, info, `retrievals-${lang}`);

    // the same library test for both, over entries of both collections
    for (const a of [atlas, cedar]) {
      await a.getByRole('button', { name: t('ltest.start') }).click();
      const x = a.getByTestId('library-test');
      await expect(x.locator('[data-skill]')).toHaveCount(4, { timeout: 60_000 });
      for (const k of ['retrieve', 'receive', 'understand', 'apply']) await expect(x.locator(`[data-skill=${k}]`)).toContainText(t('cap_result.passed'));
      await x.locator('summary').click();
      await expect(x).toContainText('AA-R0');
      await expect(x).toContainText('RAY-00');
    }
    await expect(history.locator('details')).toHaveCount(15);
    await noOverflow(page, 'library test');
    await shot(page, info, `library-test-${lang}`);

    // withdrawing stops the open session at once
    await cedar.getByRole('button', { name: t('study.withdraw') }).click();
    await expect(cedar).toContainText(t('study_status.none'));
    expect((await request.post(`${TOOLS}/v1/tools/knowledge_list`, { headers: session, data: {} })).status()).toBe(403);

    // the history outlives the sandbox, the text does not
    await act(page, 'sandbox.reset');
    await page.reload();
    await expect(history.locator('details')).toHaveCount(15);
    await history.locator('details').first().click();
    await expect(history.locator('details').first()).toContainText(t('retrieval.erased'));
  });
}

test('en: the library belongs to its owner, and an old page cannot change access', async ({ page, browser }) => {
  bring(await signUp(page, 'en'), 'work');
  expect((await get(page, 'work/list/library')).total).toBe(17);
  const other = await (await browser.newContext()).newPage();
  await signUp(other, 'en');
  expect((await get(other, 'work/list/library')).total).toBe(0);
  expect((await get(other, 'work/library')).collections).toEqual([]);
  await other.close();
  const post = (name: string, data: object) => page.request.post(`/api/v1/work/action/${name}`, { data, headers: { origin: new URL(page.url()).origin } });
  expect((await post('library.approve', { collection: 'RAY', rights: 'permitted', reviewed: false })).status()).toBe(422);
  expect((await post('library.approve', { collection: 'RAY', rights: 'unknown', reviewed: true })).status()).toBe(422);
  expect((await post('agent.lessons', { id: rid(), previous: null, lessons: ['RAY-L001'], count: 1, reviewed: true })).status()).toBe(404);
  expect((await post('agent.key', { version_id: rid() })).status()).toBe(404);
});
