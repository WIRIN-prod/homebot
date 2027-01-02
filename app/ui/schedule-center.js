'use client';

import { Dialog, DialogContent, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import ScheduleDialog, { ScheduleList } from './schedule-dialog';
import { useChats } from './projects';
import { latestByProject } from '../../lib/chat';

const createDialog = {};

export default function ScheduleCenter({ workspace, mode, setMode }) {
  const { chats } = useChats(workspace.sessions.map(s => s.chat).filter(Boolean));
  const close = () => setMode(null);
  return <>
    <Dialog open={mode === 'list'} onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="max-h-[85dvh] overflow-auto">
        <DialogTitle>Scheduled</DialogTitle>
        <DialogDescription>Messages that send themselves, in your local time.</DialogDescription>
        <ScheduleList workspace={workspace} onLater={(edit) => setMode(edit || 'create')}/>
      </DialogContent>
    </Dialog>
    <ScheduleDialog dialog={mode === 'create' ? createDialog : mode?.edit ? mode : null} projects={workspace.projects} latest={latestByProject(workspace.projects, chats || [])}
      ready={workspace.ready} onDone={made => { if (made) workspace.refresh(); close(); }}/>
  </>;
}
