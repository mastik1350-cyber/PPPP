// `npm run verify`: every require points at a file that exists, every imported name is really exported,
// and the paths named in the code, docs, Dockerfile and workflows exist.
const fs = require('fs'),
  path = require('path');
const ROOT = path.join(__dirname, '..');
let bad = 0;
const fail = m => {
  bad++;
  console.log('FAIL', m);
};
process.chdir(ROOT);
const walk = d =>
  fs
    .readdirSync(d, { withFileTypes: true })
    .flatMap(e =>
      e.name === 'node_modules' || e.name === '.git'
        ? []
        : e.isDirectory()
          ? walk(path.join(d, e.name))
          : [path.join(d, e.name)]
    );
const all = walk(ROOT);
const js = all.filter(f => (f.endsWith('.js') && /\/(src|scripts)\//.test(f)) || f.endsWith('eslint.config.js'));
// 1+2: requires resolve, imported names exist
let nReq = 0,
  nNames = 0,
  nNs = 0;
const mods = {};
process.env.GEMINI_API_KEYS = 'x';
for (const f of js.filter(f => f.includes('/src/'))) {
  try {
    mods[f] = require(f);
  } catch (e) {
    fail('load ' + f + ': ' + e.message);
  }
}
for (const f of js) {
  const t = fs.readFileSync(f, 'utf8');
  for (const m of t.matchAll(/(?:const\s+(\{[^}]*\}|\w+)\s*=\s*)?require\('(\.{1,2}\/[^']*)'\)(?!\()/g)) {
    nReq++;
    let r = path.resolve(path.dirname(f), m[2]);
    const tgt = [r, r + '.js', r + '/index.js'].find(x => fs.existsSync(x) && fs.statSync(x).isFile());
    if (!tgt) {
      fail(path.relative(ROOT, f) + ' requires missing ' + m[2]);
      continue;
    }
    if (m[1] && m[1].startsWith('{') && mods[tgt]) {
      const ex = mods[tgt];
      for (const n of m[1]
        .slice(1, -1)
        .split(',')
        .map(s => s.trim().split(':')[0].trim())
        .filter(Boolean)) {
        nNames++;
        if (!(n in ex)) fail(path.relative(ROOT, f) + ' imports ' + n + ' not exported by ' + path.relative(ROOT, tgt));
      }
    }
    if (m[1] && !m[1].startsWith('{') && mods[tgt]) {
      // namespace alias: every alias.name used must exist
      const alias = m[1];
      for (const u of t.matchAll(new RegExp('\\b' + alias + '\\.(\\w+)', 'g'))) {
        nNs++;
        if (!(u[1] in mods[tgt]))
          fail(path.relative(ROOT, f) + ' uses ' + alias + '.' + u[1] + ' missing in ' + path.relative(ROOT, tgt));
      }
    }
  }
}
console.log('requires checked:', nReq, '| imported names:', nNames, '| namespace uses:', nNs);
// 3: non-code file paths used by the code
const cfg = require(path.join(ROOT, 'src/core/config.js'));
const must = [
  ['ROOT', cfg.ROOT],
  ['assets/hold dir', path.join(cfg.ROOT, 'assets', 'hold')],
  ['scripts/install-ytdlp.js', path.join(ROOT, 'scripts/install-ytdlp.js')],
  ['scripts/start.sh', path.join(ROOT, 'scripts/start.sh')]
];
for (const [n, p] of must) fs.existsSync(p) ? console.log('ok   ', n) : fail('missing ' + n + ' ' + p);
if (path.resolve(cfg.ROOT) !== ROOT) fail('ROOT is ' + cfg.ROOT + ' not ' + ROOT);
for (const f of js) {
  const t = fs.readFileSync(f, 'utf8');
  for (const m of t.matchAll(/__dirname,\s*((?:'[^']*',?\s*)+)\)/g)) {
    const parts = m[1].match(/'([^']*)'/g).map(s => s.slice(1, -1));
    const p = path.resolve(path.dirname(f), ...parts);
    console.log('  __dirname path in', path.relative(ROOT, f), '->', path.relative(ROOT, p) || '.');
  }
}
// 4: markdown links and backticked repo paths
for (const f of all.filter(f => f.endsWith('.md'))) {
  const t = fs.readFileSync(f, 'utf8');
  for (const m of t.matchAll(/\]\(([^)#]+)\)/g)) {
    if (/^https?:|^mailto:/.test(m[1])) continue;
    const p = path.resolve(path.dirname(f), decodeURI(m[1]));
    if (!fs.existsSync(p)) fail(path.relative(ROOT, f) + ' link -> ' + m[1]);
  }
  for (const m of t.matchAll(/`((?:src|scripts|docs|assets|\.github)\/[\w./\-א-ת]+?)`/g)) {
    const p = path.join(ROOT, m[1].replace(/\/$/, ''));
    if (!fs.existsSync(p) && !/\*|hold\.mp3/.test(m[1])) fail(path.relative(ROOT, f) + ' mentions ' + m[1]);
  }
}
// 5: config files
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
if (!fs.existsSync(pkg.main)) fail('package.json main ' + pkg.main);
for (const [k, v] of Object.entries(pkg.scripts))
  for (const m of v.matchAll(/(?:node|eslint)\s+([\w./-]+)/g))
    if (
      /\.js$|^src|^scripts/.test(m[1]) &&
      m[1] !== 'src' &&
      !fs.existsSync(m[1]) &&
      !['src', 'scripts'].includes(m[1])
    )
      fail('package.json script ' + k + ' -> ' + m[1]);
const df = fs.readFileSync('Dockerfile', 'utf8');
for (const m of df.matchAll(/^COPY\s+(.+?)\s+\.\/?\S*$/gm))
  for (const s of m[1].split(/\s+/)) if (s !== '.' && !fs.existsSync(s)) fail('Dockerfile COPY ' + s);
for (const m of df.matchAll(/CMD \["sh", "([^"]+)"\]/g)) if (!fs.existsSync(m[1])) fail('Dockerfile CMD ' + m[1]);
const sh = fs.readFileSync('scripts/start.sh', 'utf8');
for (const m of sh.matchAll(/node\s+(\S+\.js)/g)) if (!fs.existsSync(m[1])) fail('start.sh -> ' + m[1]);
const ci = fs.readFileSync('.github/workflows/ci.yml', 'utf8');
for (const m of ci.matchAll(/node-version-file:\s*(\S+)/g)) if (!fs.existsSync(m[1])) fail('ci -> ' + m[1]);
const di = fs.readFileSync('.dockerignore', 'utf8').split('\n');
for (const x of ['src', 'scripts', 'assets', 'package.json', 'package-lock.json'])
  if (di.includes(x) || di.includes(x + '/')) fail('.dockerignore excludes needed ' + x);
console.log(bad ? '\n' + bad + ' PROBLEMS' : '\nALL REFERENCES OK');
process.exit(bad ? 1 : 0);
