import { cookies } from 'next/headers';
import { Login } from '@/components/login';
import { authMode } from '@/lib/auth';

export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const lang = (await cookies()).get('tl_lang')?.value === 'en' ? 'en' : 'ar';
  const safe = next && /^\/(work|sandbox)\//.test(next) ? next : '/work/overview';
  return <Login next={safe} initialLang={lang} local={authMode() === 'local'} />;
}
