// A stand-in for the Codex SDK's process (codex-sdk-runner.js) and, beside it, for the app-server.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

export function codexServer(call = async () => ({}), { thread = 'th' } = {}) {
  const calls = [], put = [], workers = [];
  const server = { calls, put, workers, threads: new Map(), asides: 0, closed: 0,
    async call(method, params) { calls.push([method, params]); return call(method, params, server); },
    aside() { server.asides++; return { ...server, close: async () => { server.closed++; } }; },
    async sdkWorker() {
      const worker = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
      worker.say = (value) => worker.stdout.write(`${JSON.stringify(value)}\n`);
      worker.stdin.setEncoding('utf8').on('data', (data) => { for (const line of data.split('\n').filter(Boolean)) {
        const message = JSON.parse(line); put.push(message);
        if (message.type === 'start') worker.say({ type: 'ready' });
        if (message.type === 'send' && thread) worker.say({ type: 'id', id: thread });
      } });
      worker.stdin.on('end', () => worker.emit('exit'));
      workers.push(worker);
      return worker;
    } };
  return server;
}
