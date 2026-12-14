'use client';

// !command, and /plugin and /mcp, which Homebot does itself: the terminal's screens for them do not exist here.
import { useState } from 'react';
import { agentApi, bashBlock, homebotCommand, runHomebotCommand } from '../../lib/chat';

export function useCommands({ provider, cwd, onCustomize, onDone }) {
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
    if (!ran.length) return text;
    const before = ran.map(bashBlock).join('\n');
    setRan([]);
    return `${before}\n\n${text}`;
  }
  return { run, take, ran, notice, error };
}
