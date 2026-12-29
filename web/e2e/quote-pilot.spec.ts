import { expect, test, type Page } from '@playwright/test';
import { Pool } from 'pg';
import { T, act, get, noOverflow, shot, signUp, type Json } from './helpers';

/** The provider is never called here: its connection, and later the result of the day, are written straight into the throwaway database. */
const url = process.env.E2E_DB ?? (process.env.ADMIN_DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/postgres').replace(/\/[^/]*$/, '/tradinglab');
const db = new Pool({ connectionString: url, max: 2 });
test.afterAll(() => db.end());

const LIMITS = { risk_pct: 0.5, max_position_pct: 25, max_exposure_pct: 25, max_open: 1, max_daily_loss_pct: 1, max_drawdown_pct: 5, max_data_age_min: 20 };
const COSTS = { fee_bps: 15.5, min_fee: 0, slippage_bps: 5 };
const arm = async (page: Page, data: Json, space = 'work') => {
  const r = await page.request.post(`/api/v1/${space}/action/quote-pilot.arm`, { data, headers: { origin: new URL(page.url()).origin } });
  return { status: r.status(), ...(await r.json()) } as Json;
};

/** A connected Saudi feed and paper wallet, as the settings page leaves them. */
async function connected(email: string, wallet = true) {
  const { rows } = await db.query('select id from tl_local.users where email = $1', [email]);
  const user = rows[0].id as string;
  const add = async (key: string, kind: string, channel: string, auth: string) =>
    (
      await db.query(
        "insert into tl.connections (owner_id, space, provider_key, name, kind, channel, auth_kind, status) values ($1, 'work', $2, $2, $3, $4, $5, 'connected') returning id",
        [user, key, kind, channel, auth],
      )
    ).rows[0].id as string;
  const feed = await add('sahmk', 'market_data', 'api', 'key');
  await db.query("insert into tl.routes (owner_id, space, exchange_id, primary_id) values ($1, 'work', 'XSAU', $2)", [user, feed]);
  if (wallet) await assignWallet(user, await add('internal_paper', 'paper', 'internal', 'none'));
  return user;
}
const assignWallet = (user: string, id: string) =>
  db.query("insert into tl.role_defaults (owner_id, space, role, connection_id) values ($1, 'work', 'paper', $2)", [user, id]);

for (const lang of ['ar', 'en'] as const)
  test(`the Saudi price test is set in Trade Today, followed on Today and read in its log (${lang})`, async ({ page }, info) => {
    const t = T(lang);
    const user = await connected(await signUp(page, lang));
    await page.goto('/work/trade');
    const form = page.locator('form.trade');
    await expect(form).toContainText(t('test.about'));
    await expect(form).toContainText(t('trade.suggested'));
    await form.getByLabel(t('trade.capital')).fill('20000');
    const days = form.locator('fieldset').first().locator('select').last();
    // the last day offered is never today, so the worker leaves it alone
    const day = await days.locator('option').last().innerText();
    await days.selectOption(day);
    await noOverflow(page, 'price test form');
    await shot(page, info, `test-form-${lang}`);
    await form.getByRole('button', { name: t('test.start') }).click();
    const now = page.getByTestId('price-test');
    await expect(now).toContainText(day);
    await expect(form).toHaveCount(0);

    const d = await get(page, 'work/quote-pilot');
    expect(d.pilots).toHaveLength(1);
    expect(d.pilots[0]).toMatchObject({ status: 'armed', session_date: day, capital: 20000 });
    expect(d.days).not.toContain(day);
    const { rows: made } = await db.query(
      `select (select count(*) from tl.ledger where owner_id = $1)::int ledger, (select count(*) from tl.instruments where owner_id = $1)::int shares,
         (select count(*) from tl.risk_policies where owner_id = $1)::int policies, (select count(*) from tl.accounts where owner_id = $1)::int accounts`,
      [user],
    );
    expect(made[0]).toEqual({ ledger: 0, shares: 0, policies: 1, accounts: 1 });

    await page.goto('/work/overview');
    await expect(page.getByTestId('trade-hero')).toContainText(t('test.line_armed', { day }));
    await expect(page.locator('[data-day=prepare]')).toHaveAttribute('data-state', 'done');

    // the day passes: one trade that reached its target
    const at = (h: number, m = 0) => new Date(Date.UTC(2026, 11, 27, h, m)).toISOString();
    const state = {
      cash: 20061.4,
      net: 61.4,
      closed: true,
      last: { '2222': { symbol: '2222', price: 25.6, market_at: at(9, 45) } },
      events: [
        { kind: 'wait', symbol: '1120', at: at(7, 30), market_at: at(7, 15), observed_price: 98, reason: 'no_probe_signal' },
        { kind: 'buy_request', symbol: '2222', at: at(7, 45), market_at: at(7, 30), observed_price: 25, qty: 200, stop: 24.75 },
        { kind: 'buy_fill', symbol: '2222', at: at(8, 15), market_at: at(8), observed_price: 25.02, price: 25.03, qty: 200, fee: 7.76 },
        { kind: 'sell_request', symbol: '2222', at: at(9, 45), market_at: at(9, 30), observed_price: 25.6, reason: 'observed_target' },
        { kind: 'sell_fill', symbol: '2222', at: at(10, 15), market_at: at(10), observed_price: 25.6, price: 25.59, qty: 200, fee: 7.93, net: 61.4 },
      ],
    };
    await db.query("update tl.quote_pilots set status = 'done', state = $2, session_date = (now() at time zone 'Asia/Riyadh')::date where owner_id = $1", [
      user,
      JSON.stringify(state),
    ]);
    await db.query(
      `insert into tl.quote_observations (owner_id, space, pilot_id, slot, symbol, received_at, market_at, price, volume, result)
       select owner_id, 'work', id, x.slot, x.symbol, x.slot, x.slot, x.price, 1000, x.result from tl.quote_pilots,
         (values ($2::timestamptz, '2222', 25.0, 'ok'), ($2::timestamptz, '1120', null, 'invalid_or_stale'), ($2::timestamptz, '2010', null, 'quota.used_up')) x(slot, symbol, price, result)
       where owner_id = $1`,
      [user, at(9, 45)],
    );
    await page.goto('/work/overview#follow');
    const follow = page.locator('[data-day=follow]');
    await expect(follow).toHaveAttribute('data-state', 'done');
    await expect(follow).toContainText('+61.40 SAR');
    await expect(page.locator('[data-day=review]')).toHaveAttribute('data-state', 'wait');
    // it is never evidence of profitability
    expect((await get(page, 'work/today')).goal.markets[0].verdict).toBe('none');
    await noOverflow(page, 'today after a price test');
    await shot(page, info, `test-today-${lang}`);

    await follow.getByRole('link', { name: t('test.see') }).click();
    const log = page.getByTestId('test-log');
    await expect(page.locator('form.trade').getByLabel(t('trade.capital'))).toHaveValue('20000');
    await expect(log.locator('ol.time li')).toHaveCount(4);
    await expect(log).toContainText(t('test_reason.observed_target'));
    await expect(log).toContainText(t('test.waits', { n: 1 }));
    await log.locator('summary').click();
    await expect(log).toContainText(t('test_reason.invalid_or_stale'));
    await expect(log).toContainText(t('conn_error.quota.used_up'));
    await expect(log).not.toContainText('no_probe_signal');
    await noOverflow(page, 'price test log');
    await shot(page, info, `test-log-${lang}`);
    await page.goto('/work/opportunities?tab=quotes');
    await expect(page.getByTestId('test-log')).toBeVisible();
    await expect(page.getByRole('heading', { name: t('test.title') })).toBeVisible();
  });

for (const lang of ['ar', 'en'] as const)
  test(`the desk follows the price test live, then keeps its day (${lang})`, async ({ page }, info) => {
    const t = T(lang);
    const user = await connected(await signUp(page, lang));
    await page.goto('/work/trade');
    const day = ((await get(page, 'work/quote-pilot')).days as string[]).at(-1)!;
    const { id } = await act(page, 'quote-pilot.arm', { date: day, capital: 100000, limits: LIMITS, costs: COSTS }, 'work');
    const { rows } = await db.query(
      "select (now() at time zone 'Asia/Riyadh')::date::text today, extract(epoch from ((now() at time zone 'Asia/Riyadh')::date + time '10:00') at time zone 'Asia/Riyadh')::float8 open",
    );
    const at = (min: number) => new Date((rows[0].open + min * 60) * 1000).toISOString();
    // four scanned readings of eight shares; the strongest riser is bought and still held
    const price = (i: number, n: number) => (i ? 20 + i * 5 + (n % 2) * 0.02 : 40 + n * 0.4);
    const symbols = ['4130', '1120', '2010', '2222', '6017', '2084', '1304', '7010'];
    const names = Object.fromEntries(symbols.map((s, i) => [s, [`شركة ${i + 1}`, `Company ${i + 1}`]]));
    const state = {
      cash: 75_000,
      position: { symbol: '4130', qty: 600, entry: 40.82, fee: 38, stop: 40.4, target: 41.66 },
      names,
      last: Object.fromEntries(symbols.map((s, i) => [s, { symbol: s, price: price(i, 3), market_at: at(75) }])),
      events: [
        { kind: 'scan', symbol: null, at: at(45), ok: 7, n: 8, found: 0, rise: 0, looking: false },
        { kind: 'scan', symbol: '4130', at: at(60), ok: 8, n: 8, found: 1, rise: 1, looking: true },
        { kind: 'buy_request', symbol: '4130', at: at(60), market_at: at(45), qty: 600, stop: 40.4 },
        { kind: 'scan', symbol: null, at: at(75), ok: 8, n: 8, found: 0, rise: 0, looking: false },
        { kind: 'buy_fill', symbol: '4130', at: at(75), market_at: at(60), price: 40.82, qty: 600, fee: 38 },
        { kind: 'scan', symbol: null, at: at(90), ok: 8, n: 8, found: 0, rise: 0, looking: false },
      ],
    };
    await db.query("update tl.quote_pilots set status = 'stopped', state = $2, session_date = $3 where id = $1", [id, JSON.stringify(state), rows[0].today]);
    for (const [n, slot] of [45, 60, 75, 90].entries())
      for (const [i, s] of symbols.entries())
        await db.query(
          "insert into tl.quote_observations (owner_id, space, pilot_id, slot, symbol, received_at, market_at, price, volume, result) values ($1, 'work', $2, $3, $4, $3, $5, $6, 900000, 'ok')",
          [user, id, at(slot), s, at(slot - 15), price(i, n)],
        );
    const real = await get(page, 'work/desk?market=XSAU');
    expect(real.run).toMatchObject({ test: true, date: rows[0].today, status: 'stopped' });
    expect(real.symbols).toHaveLength(8);
    // the same record as it looks at 11:31 of its own day
    const clock = rows[0].open + 91 * 60;
    await page.route('**/api/v1/work/desk?*', (r) => r.fulfill({ json: { ...real, run: { ...real.run, status: 'running', clock } } }));
    await page.goto('/work/trade?market=XSAU');
    await page.goto('/work/desk?market=XSAU');
    await expect(page.getByTestId('desk-state')).toHaveText(t('desk.live'));
    await expect(page.locator('main')).toContainText(t('desk.test'));
    await expect(page.getByTestId('desk-total')).toHaveText('100,190.00');
    await expect(page.locator('main')).toContainText('4130');
    await expect(page.locator('main')).toContainText(names['4130'][lang === 'ar' ? 0 : 1]);
    const text = await page.locator('main').innerText();
    expect(text.match(/\b(undefined|NaN|null|Infinity|\[object)\b|\{\w+\}|\b(desk|job|exit|status)\.[a-z_]+/g) ?? []).toEqual([]);
    await noOverflow(page, 'price test on the desk');
    await shot(page, info, `desk-test-${lang}`);
    await page
      .getByRole('link', { name: t('desk.test_page') })
      .first()
      .click();
    await expect(page.getByTestId('test-log')).toContainText(names['4130'][lang === 'ar' ? 0 : 1]);
    await expect(page.getByTestId('test-log')).toContainText('32 / 32');
    await noOverflow(page, 'scanned price test log');
    await shot(page, info, `test-scan-log-${lang}`);
  });

test('a running test shows its open position and can be stopped, once per day', async ({ page }, info) => {
  const t = T('en');
  await connected(await signUp(page, 'en'));
  await page.goto('/work/trade');
  const days = (await get(page, 'work/quote-pilot')).days as string[];
  const day = days.at(-1)!;
  const { id } = await act(page, 'quote-pilot.arm', { date: day, capital: 1000, limits: LIMITS, costs: COSTS }, 'work');
  const real = await get(page, 'work/quote-pilot');
  const pos = { symbol: '2222', qty: 9, entry: 25, fee: 0.35, stop: 24.7, target: 25.6 };
  const state = { cash: 774.65, position: pos, last: { '2222': { symbol: '2222', price: 25.2, market_at: '2026-12-27T08:00:00Z' } }, events: [] };
  await page.route('**/work/quote-pilot', (r) => r.fulfill({ json: { ...real, pilots: [{ ...real.pilots[0], status: 'running', state }] } }));
  await page.goto('/work/trade');
  await expect(page.getByTestId('price-test')).toContainText('+1.45 SAR');
  await noOverflow(page, 'running price test');
  await shot(page, info, 'test-running-en');
  await page.unroute('**/work/quote-pilot');
  await page.getByRole('button', { name: t('test.stop') }).click();
  await expect(page.locator('form.trade')).toBeVisible();
  expect((await get(page, 'work/quote-pilot')).pilots[0]).toMatchObject({ id, status: 'stopped' });
  expect(await arm(page, { date: day })).toMatchObject({ status: 409, error: 'quote.day_used' });
});

test('a test is refused with the reason, and changes nothing', async ({ page }) => {
  const t = T('en');
  const email = await signUp(page, 'en');
  await page.goto('/work/trade');
  await expect(page.getByText(t('test.free_way'))).toBeVisible();
  const day = (await get(page, 'work/quote-pilot')).days.at(-1);
  const full = { date: day, capital: 1000, limits: LIMITS, costs: COSTS };
  expect(await arm(page, full, 'sandbox')).toMatchObject({ status: 403 });
  expect(await arm(page, full)).toMatchObject({ status: 409, error: 'quote.feed' });
  const user = await connected(email, false);
  await page.reload();
  await expect(page.getByTestId('test-ready')).toContainText(t('test.need_wallet'));
  await expect(page.getByRole('button', { name: t('test.start') })).toBeDisabled();
  expect(await arm(page, full)).toMatchObject({ status: 409, error: 'quote.wallet' });
  const { rows } = await db.query(
    "insert into tl.connections (owner_id, space, provider_key, name, kind, channel, auth_kind, status) values ($1, 'work', 'internal_paper', 'w', 'paper', 'internal', 'none', 'connected') returning id",
    [user],
  );
  await assignWallet(user, rows[0].id);
  expect(await arm(page, { ...full, date: '2026-12-01' })).toMatchObject({ status: 422, error: 'quote.date' });
  expect(await arm(page, { date: day })).toMatchObject({ status: 409, error: 'quote.setup' });
  // stricter than the delay of the free prices, so every one would be refused later without a word
  expect(await arm(page, { ...full, limits: { ...LIMITS, max_data_age_min: 10 } })).toMatchObject({ status: 409, error: 'quote.age' });
  const { rows: left } = await db.query(
    'select (select count(*) from tl.risk_policies where owner_id = $1)::int p, (select count(*) from tl.accounts where owner_id = $1)::int a, (select count(*) from tl.quote_pilots where owner_id = $1)::int q',
    [user],
  );
  expect(left[0]).toEqual({ p: 0, a: 0, q: 0 });
  await page.goto('/sandbox/opportunities?tab=quotes');
  await expect(page.getByRole('heading', { name: t('test.title') })).toHaveCount(0);
});
