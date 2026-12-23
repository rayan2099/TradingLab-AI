import { NextResponse } from 'next/server';
import { asUser } from '@/lib/db';

export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    return await asUser('00000000-0000-0000-0000-000000000000', async (q) => {
      const [w] = await q<{ age: number }>('select extract(epoch from now() - max(at))::int age from worker_heartbeats');
      return NextResponse.json({ database: 'ok', worker_age_seconds: w?.age ?? null, worker: w?.age != null && w.age < 30 ? 'ok' : 'late' });
    });
  } catch {
    return NextResponse.json({ database: 'unavailable' }, { status: 503 });
  }
}
