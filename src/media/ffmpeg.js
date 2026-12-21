// ffmpeg runner and the phone audio filter.
const { spawn } = require('child_process');
const { FFMPEG } = require('../core/config');
const { announce } = require('../core/status');
const { makeProg } = require('./progress');

// music for the phone line: keeps only the band a phone carries (cuts rumble and hiss that only blur it),
// evens out loud and quiet parts and brings it to a steady loudness, so the song is clearer over the call
// SPEED: the format is converted to 8 kHz mono FIRST (aformat), so every filter runs on a small signal instead of 44.1/48 kHz stereo.
// loudnorm was removed: it internally resamples to 192 kHz and was the slowest part by far (about 17x slower). dynaudnorm evens out the volume at a fraction of the cost.
// To bring back the old sound at a medium speed, set MEDIA_AF to the old chain (with loudnorm).
const PHONE_AF =
  process.env.MEDIA_AF ||
  'aformat=sample_rates=8000:channel_layouts=mono,highpass=f=180,lowpass=f=3400,acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=4,dynaudnorm=f=200:g=15:p=0.55';
// runs a program and gives every output line to onLine (yt-dlp progress); resolves like execFile (stdout, stderr)
function runLines(cmd, args, o, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '',
      err = '',
      buf = '',
      killed = false;
    const timer = setTimeout(
      () => {
        killed = true;
        p.kill('SIGKILL');
      },
      (o && o.timeout) || 600000
    );
    p.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(/\r$/, '');
        buf = buf.slice(i + 1);
        if (/^PRG /.test(line)) {
          if (onLine) {
            try {
              onLine(line);
            } catch (e) {}
          }
        } else out += line + '\n';
      }
    });
    p.stderr.on('data', d => {
      err = (err + d).slice(-4000);
    });
    p.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', code => {
      clearTimeout(timer);
      if (buf && !/^PRG /.test(buf)) out += buf;
      if (code === 0 && !killed) return resolve({ stdout: out, stderr: err });
      const e = new Error(killed ? 'timed out' : 'exit code ' + code);
      e.killed = killed;
      e.stderr = err;
      e.stdout = out;
      reject(e);
    });
  });
}
// ffmpeg with progress: the percent comes from out_time and the duration of the input (limited by -t); o.s = the session that hears the quarters
function ffmpegRun(args, o) {
  o = o || {};
  const pr = o.prog
    ? { set: p => o.prog.set(o.from + ((o.to - o.from) * p) / 100) }
    : o.s
      ? makeProg(o.s, 'חילוץ')
      : null;
  return new Promise((resolve, reject) => {
    const p = spawn(FFMPEG, ['-y', '-hide_banner', '-nostats', '-progress', 'pipe:1', '-v', 'info', ...args], {
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let err = '',
      total = 0,
      buf = '',
      killed = false;
    const lim = Number(o.limit) || 0;
    const timer = setTimeout(() => {
      killed = true;
      p.kill('SIGKILL');
    }, o.timeout || 300000);
    p.stderr.on('data', d => {
      err = (err + d).slice(-6000);
      if (!total) {
        const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(err);
        if (m) {
          total = +m[1] * 3600 + +m[2] * 60 + parseFloat(m[3]);
          if (lim && lim < total) total = lim;
        }
      }
    });
    p.stdout.on('data', d => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m && total && pr) pr.set(Math.min(99, (Number(m[1]) / 1e6 / total) * 100));
      }
    });
    p.on('error', e => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0 && !killed) {
        if (o.s) announce(o.s, 'האודיו חולץ');
        return resolve({ stderr: err });
      }
      const e = new Error(killed ? 'ffmpeg timed out' : 'ffmpeg exit ' + code);
      e.killed = killed;
      e.stderr = err;
      reject(e);
    });
  });
}

module.exports = { PHONE_AF, ffmpegRun, runLines };
