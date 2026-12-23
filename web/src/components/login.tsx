'use client';
import { useState } from 'react';
import { translate, type Lang } from '@/i18n';
import { Logo, writeLang } from './logo';

export function Login({ next, initialLang, local }: { next: string; initialLang: Lang; local: boolean }) {
  const [lang, setLang] = useState(initialLang);
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [v, set] = useState({ email: '', password: '' });
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = (k: string) => translate(lang, k);
  return (
    <div className="login">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          const r = await fetch(`/api/auth/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(v) }).catch(
            () => null,
          );
          if (r?.ok && r.status === 200) return window.location.assign(next);
          setErr(r ? (await r.json()).error : 'network');
          setBusy(false);
        }}
      >
        <div className="head">
          <span className="brand">
            <Logo lang={lang} />
          </span>
          <button
            type="button"
            className="btn"
            lang={lang === 'ar' ? 'en' : 'ar'}
            onClick={() => {
              const l = lang === 'ar' ? 'en' : 'ar';
              writeLang(l);
              setLang(l);
            }}
          >
            {lang === 'ar' ? 'English' : 'العربية'}
          </button>
        </div>
        <h1>{t(`auth.${mode}`)}</h1>
        <label className="field">
          <span>{t('field.email')}</span>
          <input type="email" name="email" autoComplete="email" dir="ltr" required value={v.email} onChange={(e) => set({ ...v, email: e.target.value })} />
        </label>
        <label className="field">
          <span>{t('field.password')}</span>
          <input
            type="password"
            name="password"
            minLength={8}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            dir="ltr"
            required
            value={v.password}
            onChange={(e) => set({ ...v, password: e.target.value })}
          />
        </label>
        {err && (
          <p className="note bad" role="alert">
            {translate(lang, `error.${err}`, {}, t('error.server.error'))}
          </p>
        )}
        <button className="btn main" disabled={busy}>
          {t(`auth.${mode}`)}
        </button>
        <button type="button" className="btn" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
          {t(mode === 'login' ? 'auth.to_signup' : 'auth.to_login')}
        </button>
        {local && <p className="muted small">{t('auth.local')}</p>}
      </form>
    </div>
  );
}
