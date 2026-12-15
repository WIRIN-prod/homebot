import '@xterm/xterm/css/xterm.css';
import './globals.css';
import { TooltipProvider } from '@/components/ui/tooltip';

export const metadata = {
  title: 'Homebot Library',
  description: 'A quiet, fast reader for your local files.',
  icons: { icon: '/icon.svg' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover', // so env(safe-area-inset-bottom) reports the phone's gesture bar
  interactiveWidget: 'resizes-content', // the phone keyboard shrinks the page, so the key bar stays above it
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#ffffff' }, { media: '(prefers-color-scheme: dark)', color: '#1e1e1e' }],
};

// before the first paint, so a dark theme never flashes white
const THEME = "try{document.documentElement.classList.toggle('dark',localStorage.getItem('homebot-theme')!=='light')}catch(e){}";

export default function RootLayout({ children }) {
  return <html lang="en" className="dark" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: THEME }}/></head>
    <body className="antialiased"><TooltipProvider>{children}</TooltipProvider></body>
  </html>;
}
