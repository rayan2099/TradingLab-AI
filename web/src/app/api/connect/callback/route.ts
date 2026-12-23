import { currentUser } from '@/lib/auth';
import { callback } from '@/lib/connect';
import { asUser } from '@/lib/db';
import { publicUrl } from '@/lib/http';

/** Where a provider returns the browser after sign-in. The state must belong to the person signed in here. */
export async function GET(req: Request) {
  const p = new URL(req.url).searchParams;
  const go = (to: string) =>
    new Response(null, { status: 303, headers: { Location: publicUrl() + to, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
  const user = await currentUser().catch(() => null);
  if (!user) return go('/login?next=%2Fwork%2Fsettings%2Fconnections');
  return go(await asUser(user, (q) => callback(q, user, p)).catch(() => '/work/settings/connections?result=unknown'));
}
