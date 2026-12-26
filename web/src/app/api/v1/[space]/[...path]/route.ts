import { NextResponse } from 'next/server';
import { accessHistory, agentAccess, agentHistory, agentReport } from '@/lib/agents-performance';
import { runAction } from '@/lib/actions';
import { connections, impact, sessionReadiness } from '@/lib/connect';
import { ApiError, asUser } from '@/lib/db';
import { DETAILS } from '@/lib/details';
import { desk } from '@/lib/desk';
import { exportCsv } from '@/lib/export';
import { collections, retrievals, studyAccess } from '@/lib/library';
import { fail, isSpace, readJson, requireUser, sameOrigin } from '@/lib/http';
import { coverage, measures, overview, performance, readiness, shell } from '@/lib/overview';
import { list } from '@/lib/resources';
import { quotePilots } from '@/lib/quote-pilot';
import { goal, path as dayPath, today } from '@/lib/today';
import { tradeToday } from '@/lib/trade';
import { modelStatus } from '@/lib/model-status';

type P = { params: Promise<{ space: string; path: string[] }> };

export async function GET(req: Request, { params }: P) {
  try {
    const { space, path } = await params;
    if (!isSpace(space)) throw new ApiError(404, 'page.not_found');
    const user = await requireUser();
    const url = new URL(req.url);
    const { q, sort, dir, page, size, lang, ...filters } = Object.fromEntries(url.searchParams);
    const args = { filters, q, sort, dir, page: Number(page) || 1, size: Number(size) || 25 };
    const [what, key, id] = path;
    return await asUser(user, async (db) => {
      if (what === 'agents-performance' && path.length <= 2) {
        const parts = {
          report: () => agentReport(db, space, filters),
          history: () => agentHistory(db, space, filters),
          access: () => agentAccess(db, space),
          study: () => studyAccess(db, space),
          retrievals: () => retrievals(db, space, filters),
          log: async () => ({ rows: await accessHistory(db, space, filters.before) }),
        };
        const part = key ?? 'report';
        if (!Object.hasOwn(parts, part)) throw new ApiError(404, 'page.not_found');
        return NextResponse.json(await parts[part as keyof typeof parts](), { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (what === 'quote-pilot') return NextResponse.json(await quotePilots(db, space), { headers: { 'Cache-Control': 'private, no-store' } });
      if (what === 'desk') return NextResponse.json(await desk(db, space, filters), { headers: { 'Cache-Control': 'private, no-store' } });
      if (what === 'library') return NextResponse.json(await collections(db, space), { headers: { 'Cache-Control': 'private, no-store' } });
      if (what === 'list') return NextResponse.json(await list(db, space, key, args));
      if (what === 'export') {
        const { rows } = await list(db, space, key, { ...args, page: 1, size: 5000 });
        return new Response(exportCsv(rows, lang === 'en' ? 'en' : 'ar', space, key), {
          headers: {
            'Content-Type': 'text/csv; charset=utf-8',
            'Content-Disposition': `attachment; filename="tradinglab-${space}-${key}.csv"`,
            'Cache-Control': 'no-store',
          },
        });
      }
      if (what === 'media') {
        const [m] = await db<{ mime: string; data: Buffer }>('select mime, data from source_media where id = $1 and space = $2 and data is not null', [
          key,
          space,
        ]);
        if (!m) throw new ApiError(404, 'page.not_found');
        return new Response(new Uint8Array(m.data), {
          headers: {
            'Content-Type': m.mime,
            'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'",
            'Cache-Control': 'private, no-store',
          },
        });
      }
      if (what === 'item') {
        if (!Object.hasOwn(DETAILS, key)) throw new ApiError(404, 'page.not_found');
        return NextResponse.json(await DETAILS[key](db, space, id));
      }
      if (what === 'shell') return NextResponse.json({ ...(await shell(db, space, user)), path: await dayPath(db, space, filters.tz) });
      if (what === 'today') return NextResponse.json(await today(db, space, filters.tz), { headers: { 'Cache-Control': 'private, no-store' } });
      if (what === 'trade')
        return NextResponse.json(await tradeToday(db, space, filters.market, filters.plan), { headers: { 'Cache-Control': 'private, no-store' } });
      if (what === 'goal') return NextResponse.json(await goal(db, space), { headers: { 'Cache-Control': 'private, no-store' } });
      if (what === 'overview') return NextResponse.json(await overview(db, space, filters.market, filters.platform));
      if (what === 'performance') return NextResponse.json(await performance(db, space, filters.market));
      if (what === 'readiness') return NextResponse.json(await readiness(db, space));
      if (what === 'coverage') return NextResponse.json(await coverage(db, space));
      if (what === 'measures') return NextResponse.json(await measures(db, space));
      if (what === 'connect' && !key) return NextResponse.json(await connections(db, space));
      if (what === 'connect' && key === 'impact') return NextResponse.json(await impact(db, space, id));
      if (what === 'connect' && key === 'ready') return NextResponse.json(await sessionReadiness(db, space, filters.market));
      if (what === 'model') return NextResponse.json(await modelStatus(db, space));
      throw new ApiError(404, 'page.not_found');
    });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: Request, { params }: P) {
  try {
    sameOrigin(req);
    const { space, path } = await params;
    if (!isSpace(space) || path[0] !== 'action') throw new ApiError(404, 'page.not_found');
    const user = await requireUser();
    const body = await readJson(req);
    return NextResponse.json(await asUser(user, (q) => runAction({ q, space, user }, path[1], body)));
  } catch (e) {
    return fail(e);
  }
}
