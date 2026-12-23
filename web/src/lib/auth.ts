import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServerClient } from '@supabase/ssr';
import { cookies } from 'next/headers';
import { ApiError, rawQuery } from './db';

/** Hosted: Supabase Auth. Local: a table in schema tl_local, refused on hosted deployments. */
export const authMode = () => (process.env.AUTH_MODE === 'local' && !process.env.VERCEL ? 'local' : 'supabase');
const COOKIE = 'tl_session';
const DAY = 86400;

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new ApiError(503, 'auth.not_configured');
  return s;
}
const sign = (v: string) => createHmac('sha256', secret()).update(v).digest('base64url');
export const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)]; // compared as bytes: equal lengths in characters can differ in bytes
  return x.length === y.length && timingSafeEqual(x, y);
};

async function supabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new ApiError(503, 'auth.not_configured');
  const jar = await cookies();
  return createServerClient(url, key, {
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (all) => {
        try {
          all.forEach((c) => jar.set(c.name, c.value, c.options));
        } catch {
          // Pages cannot set cookies; the next API call refreshes the session.
        }
      },
    },
  });
}

export async function currentUser(): Promise<string | null> {
  if (authMode() === 'supabase') {
    const { data } = await (await supabase()).auth.getUser();
    return data.user?.id ?? null;
  }
  const v = (await cookies()).get(COOKIE)?.value;
  if (!v) return null;
  const [id, exp, mac] = v.split('.');
  if (!id || !exp || !mac || !same(mac, sign(`${id}.${exp}`)) || Number(exp) < Date.now() / 1000) return null;
  return id;
}

const failures = new Map<string, { n: number; until: number }>();

export async function signIn(typed: string, password: string, create: boolean) {
  const email = typed.toLowerCase(); // one address, one count of failed attempts
  if (authMode() === 'supabase') {
    const s = await supabase();
    const { data, error } = create ? await s.auth.signUp({ email, password }) : await s.auth.signInWithPassword({ email, password });
    if (error) throw new ApiError(401, 'auth.failed');
    if (!data.session) throw new ApiError(202, 'auth.confirm_email');
    return;
  }
  const f = failures.get(email);
  if (f && f.n >= 8 && f.until > Date.now()) throw new ApiError(429, 'auth.too_many');
  const rows = create
    ? await rawQuery(
        "insert into tl_local.users (email, password_hash) values (lower($1), crypt($2, gen_salt('bf', 10))) on conflict (email) do nothing returning id",
        [email, password],
      )
    : await rawQuery('select id from tl_local.users where email = lower($1) and password_hash = crypt($2, password_hash)', [email, password]);
  if (!rows[0]) {
    failures.set(email, { n: (f?.n ?? 0) + 1, until: Date.now() + 15 * 60_000 });
    throw new ApiError(401, create ? 'auth.exists' : 'auth.failed');
  }
  failures.delete(email);
  const v = `${rows[0].id}.${Math.floor(Date.now() / 1000) + 14 * DAY}`;
  (await cookies()).set(COOKIE, `${v}.${sign(v)}`, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 14 * DAY,
    secure: process.env.COOKIE_SECURE !== 'false',
  });
}

export async function signOut() {
  if (authMode() === 'supabase') await (await supabase()).auth.signOut();
  (await cookies()).delete(COOKIE);
}

/** Webhook secret per connection. Derived, so it is never stored. */
export function webhookSecret(owner: string, space: string, connection: string) {
  const master = process.env.WEBHOOK_MASTER_SECRET;
  if (!master || master.length < 32) throw new ApiError(503, 'webhook.not_configured');
  return createHmac('sha256', master).update(`${owner}:${space}:${connection}`).digest('hex');
}
