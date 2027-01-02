'use client';

// The button every pane header starts with when it is the leftmost one. On a phone it goes back to the lists.
import { ChevronLeft, Menu, PanelLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useSidebar } from '@/components/ui/sidebar';

// top: this screen is where you start, so on a phone there is nothing to go back to
export default function NavButton({ waiting, top }) {
  const { toggleSidebar, isMobile, open, openMobile } = useSidebar();
  const hidden = isMobile ? !openMobile : !open; // with the list in view, what waits is already on screen
  return <Button variant="ghost" size="icon-sm" className="relative shrink-0" onClick={toggleSidebar} title={isMobile ? undefined : 'Show or hide the navigation (Ctrl B)'} aria-label={waiting ? 'Toggle navigation: an agent needs you' : 'Toggle navigation'}>
    {isMobile ? (top ? <Menu/> : <ChevronLeft/>) : <PanelLeft/>}
    {waiting > 0 && hidden && <span className="absolute top-0.5 right-0.5 size-2 rounded-full bg-warning"/>}
  </Button>;
}
