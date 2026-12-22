import { createHmac } from 'node:crypto';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { same, webhookSecret } from '@/lib/auth';
import { ApiError, asUser } from '@/lib/db';
import { fail, isSpace } from '@/lib/http';

const event = z.object({
  id: z.string().min(1).max(200),
  time: z.iso.datetime({ offset: true }),
  symbol: z.string().max(40).optional(),
  message: z.string().max(1000).optional(),
  token: z.string().optional(),
});
const WINDOW_MS = 5 * 60_000;

/** Signed inbound alerts. Accepts an HMAC of the raw body in x-tradinglab-signature, or, for platforms that
 *  cannot sign, the connection's secret as "token" in the body. An alert is information: it never places an order. */
export async function POST(req: Request, { params }: { params: Promise<{ owner: string; space: string; id: string }> }) {
  try {
    const { owner, space, id } = await params;
    if (!isSpace(space) || !z.uuid().safeParse(owner).success || !z.uuid().safeParse(id).success) throw new ApiError(404, 'page.not_found');
    const raw = await req.text();
    if (raw.length > 10_000) throw new ApiError(413, 'form.too_large');
    const secret = webhookSecret(owner, space, id);
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ApiError(400, 'form.invalid');
    }
    const p = event.safeParse(body);
    const given = req.headers.get('x-tradinglab-signature');
    const ok = given ? same(given, createHmac('sha256', secret).update(raw).digest('hex')) : p.success && !!p.data.token && same(p.data.token, secret);
    if (!ok) throw new ApiError(401, 'webhook.bad_signature');
    if (!p.success) throw new ApiError(422, 'form.invalid');
    const { token: _token, ...data } = p.data;
    void _token;
    if (Math.abs(Date.now() - Date.parse(data.time)) > WINDOW_MS) throw new ApiError(409, 'webhook.too_old');
    return await asUser(owner, async (q) => {
      const [c] = await q<{ name: string; status: string }>("select name, status from connections where id = $1 and space = $2 and kind = 'alerts'", [
        id,
        space,
      ]);
      if (!c) throw new ApiError(404, 'page.not_found');
      if (c.status === 'suspended' || c.status === 'disconnected') throw new ApiError(409, 'webhook.suspended');
      const [row] = await q(
        'insert into webhook_events (space, connection_id, event_key, payload, event_at) values ($1,$2,$3,$4,$5) on conflict (connection_id, event_key) do nothing returning id',
        [space, id, data.id, JSON.stringify(data), data.time],
      );
      if (!row) throw new ApiError(409, 'webhook.repeated');
      await q(
        "insert into alerts (space, severity, code, params, mode, link, dedupe_key) values ($1, 'info', 'external_alert', $2, $3, $4, $5) on conflict (owner_id, space, dedupe_key) do nothing",
        [
          space,
          JSON.stringify({ connection: c.name, symbol: data.symbol ?? null, message: data.message ?? null }),
          space === 'sandbox' ? 'sandbox' : 'monitor',
          `markets/${id}`,
          `hook:${id}:${data.id}`,
        ],
      );
      return NextResponse.json({ accepted: true });
    });
  } catch (e) {
    return fail(e);
  }
}
