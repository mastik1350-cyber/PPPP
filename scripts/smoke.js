// `npm test`: starts the server with dummy settings and runs one simulated call, so a broken module wiring
// (missing export, circular load, undefined name) fails here and not on the phone line.
const { spawn } = require('child_process');
const path = require('path');

const PORT = 3200 + Math.floor(Math.random() * 500);
const base = 'http://127.0.0.1:' + PORT;
const server = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
  env: {
    ...process.env,
    PORT: String(PORT),
    GEMINI_API_KEYS: 'test',
    GEMINI_TTS_KEYS: 'test',
    YEMOT_TOKEN: '0770000000:0000',
    YOUTUBE: 'off'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});
let log = '';
server.stdout.on('data', d => {
  log += d;
});
server.stderr.on('data', d => {
  log += d;
});

const sleep = ms => new Promise(r => setTimeout(r, ms));
const get = async p => (await fetch(base + p, { signal: AbortSignal.timeout(10000) })).text();
const fail = msg => {
  console.error('FAIL: ' + msg + '\n' + log.slice(-1500));
  server.kill();
  process.exit(1);
};

(async () => {
  for (let i = 0; i < 40; i++) {
    try {
      await get('/');
      break;
    } catch (e) {
      await sleep(250);
    }
  }
  if ((await get('/')) !== 'ok') fail('GET / did not return ok');
  const id = 'ApiCallId=smoke&ApiPhone=0500000000&ApiEnterID=1&ApiExtension=1';
  const first = await get('/yemot?' + id);
  if (!/^read=t-.+=K\w+,no,1,1,\d+/.test(first)) fail('opening message is not a read= command: ' + first);
  const key = /=(K\w+),no/.exec(first)[1];
  const typing = await get('/yemot?' + id + '&' + key + '=2');
  if (!/^read=t-/.test(typing)) fail('typing mode did not start: ' + typing);
  if ((await get('/yemot?' + id + '&hangup=yes')) !== 'noop=bye') fail('hangup was not acknowledged');
  if (!/<html/.test(await get('/songs'))) fail('/songs page is missing');
  console.log('smoke test OK');
  server.kill();
  process.exit(0);
})().catch(e => fail(e.message));
