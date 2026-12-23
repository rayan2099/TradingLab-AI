import 'server-only';
import { NextResponse } from 'next/server';
import { currentUser } from './auth';
import { ApiError, toApiError } from './db';

export type Space = 'work' | 'sandbox';
export const isSpace = (s: string): s is Space => s === 'work' || s === 'sandbox';

export function fail(e: unknown) {
  const x = toApiError(e);
  return NextResponse.json({ error: x.code, params: x.params }, { status: x.status });
}

export async function requireUser() {
  const id = await currentUser();
  if (!id) throw new ApiError(401, 'auth.required');
  return id;
}

/** State changes are accepted only from our own pages. */
export function sameOrigin(req: Request) {
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (!origin || !host || !URL.canParse(origin) || new URL(origin).host !== host) throw new ApiError(403, 'auth.cross_site');
}

export async function readJson(req: Request, max = 3_000_000) {
  const text = await req.text();
  if (text.length > max) throw new ApiError(413, 'form.too_large');
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new ApiError(400, 'form.invalid');
  }
}

/** The address people open. Sign-in with a provider returns here, so it is configured, never taken from a request. */
export const publicUrl = () => (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');
