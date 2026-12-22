import { translate, type Lang } from '@/i18n';

export function writeLang(l: Lang) {
  document.cookie = `tl_lang=${l}; path=/; max-age=31536000; samesite=lax`;
  document.documentElement.lang = l;
  document.documentElement.dir = l === 'ar' ? 'rtl' : 'ltr';
}
export const Logo = ({ lang }: { lang: Lang }) => (
  <>
    <svg viewBox="0 0 32 32" aria-hidden>
      <rect width="32" height="32" rx="7" fill="#142C45" />
      <g stroke="#fff" strokeWidth="2" strokeLinecap="round">
        <path d="M9 7v18M16 5v18M23 9v18" />
      </g>
      <rect x="6.5" y="12" width="5" height="8" rx="1" fill="#fff" />
      <rect x="13.5" y="9" width="5" height="9" rx="1" fill="#142C45" stroke="#fff" strokeWidth="1.6" />
      <rect x="20.5" y="13" width="5" height="9" rx="1" fill="#fff" />
    </svg>
    <span>
      <b dir="ltr">TradingLab AI</b>
      <small>{translate(lang, 'brand.tagline')}</small>
    </span>
  </>
);
