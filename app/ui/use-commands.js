'use client';

// !command, and /plugin and /mcp, which Homebot does itself: the terminal's screens for them do not exist here. /ticket (New ticket) asks
// the agent to turn the chat into a ticket on the project's board, which you then say yes to.
import { useState } from 'react';
import { agentApi, bashBlock, homebotCommand, runHomebotCommand, sessionCommand, TICKET, ticketAsk } from '../../lib/chat';

// project: the chat's project, if it is in one. In a chat: models and model (the catalog's and the chat's), onSet(fields) to change
// the chat, onClear(name) to open a new one beside it
export function useCommands({ provider, cwd, project, onCustomize, onDone, models, model, onSet, onClear }) {
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [ran, setRan] = useState([]); // what `!` printed, which the agent gets with your next message
  // null: not one of them, send it to the agent. Otherwise resolves to false when the text should go back in the box.
  function run(text, files) {
    setNotice(''); setError('');
    const bang = !files.length && text.trim().match(/^!\s*(\S[\s\S]*)$/);
    if (bang) {
      setNotice('Running…');
      return agentApi('shell', { cwd, command: bang[1] }).then(
        (r) => { setNotice(''); setRan((old) => [...old, { command: bang[1], ...r }]); return true; },
        (e) => { setNotice(''); setError(e.message); return false; });
    }
    const own = !files.length && onSet && sessionCommand(text, provider, models, model);
    if (own) {
      if (own.error) { setError(own.error); return Promise.resolve(false); }
      return Promise.resolve(own.set ? onSet(own.set) : onClear(own.clear)).then(() => true, (e) => { setError(e.message); return false; });
    }
    if (TICKET.test(text.trim()) && !project) { setError('This chat is not in a project, so there is no board to add a ticket to. Open the chat in a project’s folder.'); return Promise.resolve(false); }
    const command = !files.length && homebotCommand(text, provider, cwd);
    if (!command) return null;
    if (command.open) { onCustomize?.(command.open); return Promise.resolve(true); }
    if (command.error) { setError(command.error); return Promise.resolve(false); }
    setNotice('Working…');
    return runHomebotCommand(command, provider, cwd).then(
      (said) => { setNotice(said); onDone?.(); return true; },
      (e) => { setNotice(''); setError(e.message); return false; });
  }
  // your message with what `!` printed in front of it
  function take(text) {
    const ticket = text.trim().match(TICKET);
    if (ticket) text = ticketAsk(ticket[1]?.trim());
    if (!ran.length) return text;
    const before = ran.map(bashBlock).join('\n');
    setRan([]);
    return `${before}\n\n${text}`;
  }
  return { run, take, ran, notice, error };
}
