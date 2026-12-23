import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { asUser } from '@/lib/db';

/** Live execution does not exist in this release. The endpoint is kept so that any attempt is refused and recorded. */
async function refuse(req: Request) {
  const user = await currentUser().catch(() => null);
  if (user)
    await asUser(user, (q) =>
      q("insert into audit_log (space, actor, action, detail) values ('work', 'owner', 'execution.refused', $1)", [JSON.stringify({ method: req.method })]),
    ).catch(() => {});
  return NextResponse.json({ error: 'execution.disabled', params: {} }, { status: 403 });
}
export { refuse as GET, refuse as POST, refuse as PUT, refuse as PATCH, refuse as DELETE };
