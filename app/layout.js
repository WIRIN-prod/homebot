import '@xterm/xterm/css/xterm.css';
import './globals.css';
import { TooltipProvider } from '@/components/ui/tooltip';

export const metadata = {
  description: 'Homebot · Projects, agents and tools in one workspace.',
  icons: { icon: '/icon.svg' },
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover', // so env(safe-area-inset-bottom) reports the phone's gesture bar
  interactiveWidget: 'resizes-content', // the phone keyboard shrinks the page, so the key bar stays above it
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#ffffff' }, { media: '(prefers-color-scheme: dark)', color: '#1f1f1f' }],
};

// Before the first paint, so a dark theme never flashes white; also the sign-in screen. The browser's bar follows the
// chosen look, not the device: a theme-color of our own, ahead of the ones above, so theirs are left as React made them.
const THEME = `try{const d=document.documentElement;
try{d.classList.toggle('dark',localStorage.getItem('homebot-theme')!=='light');const look=localStorage.getItem('homebot-look');if(look!=='classic')d.dataset.look=look==='graphite'?'graphite':'obsidian'}catch(e){}
const m=document.createElement('meta');m.name='theme-color';document.head.prepend(m);
const bar=()=>{const c=getComputedStyle(d).getPropertyValue('--background').trim();if(c)m.content=c};
bar();addEventListener('load',bar);new MutationObserver(bar).observe(d,{attributeFilter:['class','data-look']})}catch(e){}`;

export default function RootLayout({ children }) {
  return <html lang="en" className="dark" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: THEME }}/></head>
    <body className="antialiased"><TooltipProvider>{children}</TooltipProvider></body>
  </html>;
}
