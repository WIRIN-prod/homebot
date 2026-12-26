// Preloaded by `npm test` (root and agents/): each test process, and whatever it starts, works in a temporary folder of
// its own that goes when it ends. Left behind, they used up every file slot in /tmp.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hb-test-'));
process.env.TMPDIR = dir;
process.on('exit', () => {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {} // a program still running may be writing
});
