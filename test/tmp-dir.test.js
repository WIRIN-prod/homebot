const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// what a test makes: a folder in this process, and one in a program it starts
const MAKES = `
const fs = require('fs'), os = require('os'), path = require('path');
fs.mkdtempSync(path.join(os.tmpdir(), 'left-'));
require('child_process').execFileSync(process.execPath, ['-e', "require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'child-'))"]);
`;

test('both suites leave nothing behind in the temporary folder', (t) => {
  const outer = fs.mkdtempSync(path.join(os.tmpdir(), 'outer-'));
  t.after(() => fs.rmSync(outer, { recursive: true, force: true }));
  for (const [cwd, pkg] of [['..', '../package.json'], ['../agents', '../agents/package.json']]) {
    // the flags npm test passes to node, so dropping the preload from a package.json fails here
    const flags = require(pkg).scripts.test.split(' --test ')[0].split(' ').slice(1);
    execFileSync(process.execPath, [...flags, '-e', MAKES], { cwd: path.join(__dirname, cwd), env: { ...process.env, TMPDIR: outer } });
    assert.deepEqual(fs.readdirSync(outer), [], pkg);
  }
});
