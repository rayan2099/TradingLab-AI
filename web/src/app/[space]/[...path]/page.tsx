import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { Suspense } from 'react';
import { App } from '@/components/app';
import { currentUser } from '@/lib/auth';
import { isSpace } from '@/lib/http';

export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ space: string; path: string[] }>;
  searchParams: Promise<Record<string, string>>;
}) {
  const { space, path } = await params;
  if (!isSpace(space)) notFound();
  if (!(await currentUser().catch(() => null)))
    redirect(`/login?next=${encodeURIComponent(`/${space}/${path.join('/')}?${new URLSearchParams(await searchParams)}`)}`);
  // addresses used before connections moved into one place
  const query = await searchParams;
  if (path.join('/') === 'markets' && (query.add || query.tab === 'routing')) redirect(`/${space}/settings/connections${query.add ? '?add=1' : ''}`);
  const lang = (await cookies()).get('tl_lang')?.value === 'en' ? 'en' : 'ar';
  return (
    <Suspense>
      <App space={space} path={path} initialLang={lang} />
    </Suspense>
  );
}
