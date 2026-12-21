// `npm run check`: syntax-checks every JavaScript file under src/ and scripts/ without starting the server.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const walk = d =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap(e => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = ['src', 'scripts'].flatMap(d => walk(path.join(ROOT, d))).filter(f => f.endsWith('.js'));

let failed = 0;
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
  if (r.status !== 0) {
    failed++;
    console.error(r.stderr);
  }
}
console.log(files.length - failed + '/' + files.length + ' files OK');
process.exit(failed ? 1 : 0);
