import { cookies } from 'next/headers';
import { translate } from '@/i18n';

/** Stands in for a provider's sign-in page. It can only send the browser back to this site, with a demo code. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const p = await searchParams;
  const lang = (await cookies()).get('tl_lang')?.value === 'en' ? 'en' : 'ar';
  const t = (k: string) => translate(lang, k);
  const to = (extra: Record<string, string>) =>
    `/api/connect/callback?${new URLSearchParams({ ...extra, state: String(p.state ?? ''), iss: 'https://signin.demo.test' })}`;
  return (
    <main className="login">
      <section className="card">
        <span className="badge warn">{t('connect.demo')}</span>
        <h1>{t('connect.demo_signin')}</h1>
        <p>{t('connect.demo_signin_note')}</p>
        <div className="row">
          <a className="btn main" href={to({ code: `demo-code.${p.code_challenge ?? ''}` })}>
            {t('connect.allow')}
          </a>
          <a className="btn" href={to({ error: 'access_denied' })}>
            {t('connect.deny')}
          </a>
        </div>
      </section>
    </main>
  );
}
