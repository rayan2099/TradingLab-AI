import { NextResponse } from 'next/server';
import { z } from 'zod';
import { signIn, signOut } from '@/lib/auth';
import { ApiError } from '@/lib/db';
import { fail, readJson, sameOrigin } from '@/lib/http';

const input = z.object({ email: z.email().max(200), password: z.string().min(8).max(200) });

export async function POST(req: Request, { params }: { params: Promise<{ op: string }> }) {
  try {
    sameOrigin(req);
    const { op } = await params;
    if (op === 'logout') await signOut();
    else if (op === 'login' || op === 'signup') {
      const p = input.safeParse(await readJson(req, 2000));
      if (!p.success) throw new ApiError(422, 'auth.bad_input');
      await signIn(p.data.email, p.data.password, op === 'signup');
    } else throw new ApiError(404, 'page.not_found');
    return NextResponse.json({ ok: true });
  } catch (e) {
    return fail(e);
  }
}
