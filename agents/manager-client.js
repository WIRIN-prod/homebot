// The agent service's one way to Docker: a request to the workspace manager over its Unix socket (workspace-manager.js).
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { span, traceparent } from '../lib/trace.js';
import { fail } from './check.js';

export const managerSocket = (env = process.env) => env.HOMEBOT_MANAGER_SOCKET || path.join(os.homedir(), '.config', 'homebot', 'manager.sock');

export const managerClient = (socketPath = managerSocket()) => (op, params = {}) => span(`manager ${op}`, { 'homebot.operation': op }, () => new Promise((resolve, reject) => {
  const gone = (why) => reject(fail(503, `The workspace manager does not answer, so nothing that needs Docker can run. Start it with: systemctl --user start homebot-workspaces (${why})`));
  const trace = traceparent();
  const req = http.request({ socketPath, method: 'POST', path: '/', agent: false, headers: trace ? { traceparent: trace } : {} }, (res) => { // no kept connection: a closed one reused would fail a request
    let body = '';
    res.setEncoding('utf8').on('data', (part) => { body += part; }).on('error', (e) => gone(e.message)).on('end', () => {
      let reply;
      try { reply = JSON.parse(body); } catch { return gone('an answer that cannot be read'); }
      if (res.statusCode === 200) resolve(reply.result);
      else reject(fail(res.statusCode, reply.error));
    });
  }).on('error', (e) => gone(e.code || e.message));
  req.end(JSON.stringify({ ...params, op }));
}), { kind: 'client' });

// a stream to the runner in a workspace: the manager runs `docker exec` and hands on its stdin and stdout
export const managerAttach = (socketPath = managerSocket()) => (id, key) => new Promise((resolve, reject) => {
  const req = http.request({ socketPath, agent: false, headers: { connection: 'Upgrade', upgrade: 'homebot-runner', 'x-homebot-workspace': id, 'x-homebot-key': key } });
  req.on('upgrade', (res, socket, head) => { if (head.length) socket.unshift(head); resolve(socket); })
    .on('response', (res) => { res.resume(); reject(fail(res.statusCode, 'The workspace could not be reached.')); })
    .on('error', (e) => reject(fail(503, `The workspace manager does not answer, so nothing that needs Docker can run. (${e.code || e.message})`)));
  req.end();
});
