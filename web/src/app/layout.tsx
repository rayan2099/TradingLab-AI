import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import './globals.css';
import './desk.css';

export const metadata: Metadata = { title: 'TradingLab AI', description: 'مركز عمليات التداول بالذكاء الاصطناعي / AI Trading Operations' };
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#142C45' };

export default async function Layout({ children }: { children: React.ReactNode }) {
  const lang = (await cookies()).get('tl_lang')?.value === 'en' ? 'en' : 'ar';
  return (
    <html lang={lang} dir={lang === 'ar' ? 'rtl' : 'ltr'}>
      <body>{children}</body>
    </html>
  );
}
