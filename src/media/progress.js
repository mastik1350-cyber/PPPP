// Progress jobs: percent, quarters said on the phone, values written to the Sheet.
const { sp } = require('../core/util');
const { announce } = require('../core/status');

// ---- stage 8: progress. One job object is the source for the Sheet (percent) and for the phone (quarters) ----
const PROG_SAY_ON =
  String(process.env.PROG_SAY || '')
    .trim()
    .toLowerCase() !== 'off';
const QNAME = ['', 'רבע', 'חצי', 'שלושה רבעים'];
const quarterOf = p => (p >= 100 ? 4 : p >= 75 ? 3 : p >= 50 ? 2 : p >= 25 ? 1 : 0);
// split of the percent of one video: download 0-60, upload 60-100 (the download with merge is the slow part; the upload goes straight to Google)
const DL_SHARE = 60;
const shortName = t => {
  const w = String(t || '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 4)
    .join(' ');
  return w.slice(0, 30) || 'סרטון';
};
function newJob(title, s) {
  return {
    title,
    state: 'running',
    step: 'download',
    t: Date.now(),
    s,
    pct: 0,
    q: 0,
    // the percent never goes back
    set(p) {
      p = Math.min(100, Math.floor(Number(p) || 0));
      if (!(p > this.pct)) return;
      this.pct = p;
      jobTick(this);
    }
  };
}
function stageWord(job) {
  if (job.state === 'done') return 'הועלה';
  if (job.state === 'failed') return 'נכשל';
  return ['עוד לפני הרבע הראשון', 'רבע', 'חצי', 'שלושה רבעים'][Math.min(3, quarterOf(job.pct))];
}
// reports a threshold once (and only when a new one was crossed since the last report)
function jobTick(job) {
  const q = quarterOf(job.pct);
  if (q > job.q && q < 4) {
    job.q = q;
    progSay(job.s, QNAME[q], job);
  }
}
function progSay(s, word, job, label) {
  if (!PROG_SAY_ON || !s) return;
  const many = job && driveJobs.filter(j => j.state === 'running').length > 1;
  const text = (many ? shortName(job.title) + ': ' : '') + (label ? label + ' ' : '') + word;
  if (s.job) {
    // a turn is waiting: said together with the waiting messages, no extra delay; no quarter is dropped
    if (!s.progPend) s.progPend = [];
    const t = sp(text);
    if (t && !s.progPend.includes(t)) s.progPend.push(t);
    announce(s, text);
    return;
  }
  if (!s.progQ) s.progQ = [];
  const key = job ? 'j' + job.t : 'l' + (label || '');
  s.progQ = s.progQ.filter(x => x.key !== key);
  s.progQ.push({ key, text }); // said at the start of the next prompt of the caller (see dn)
}
// spoken percent of a download: "ירדו 30 אחוז" every DL_PCT_STEP percent (default 10; 25 gives 25, 50, 75). Only the latest percent is said when several are waiting
const DL_PCT_STEP = Math.min(50, Math.max(5, parseInt(process.env.DL_PCT_STEP, 10) || 10));
function makePctProg(s) {
  return {
    pct: 0,
    last: 0,
    set(p) {
      p = Math.min(99, Math.floor(Number(p) || 0));
      if (!(p > this.pct)) return;
      this.pct = p;
      const step = Math.floor(p / DL_PCT_STEP) * DL_PCT_STEP;
      if (step <= this.last || step <= 0) return;
      this.last = step;
      if (!PROG_SAY_ON || !s) return;
      if (s.job) s.progPend = (s.progPend || []).filter(x => x.indexOf('ירדו') !== 0);
      progSay(s, 'ירדו ' + step + ' אחוז');
    }
  };
}
// phases of a turn that the caller waits for (download of a file, extraction of the audio) report quarters too
function makeProg(s, label) {
  const pr = {
    pct: 0,
    q: 0,
    set(p) {
      p = Math.min(100, Math.floor(Number(p) || 0));
      if (!(p > this.pct)) return;
      this.pct = p;
      const q = quarterOf(p);
      if (q > this.q && q < 4) {
        this.q = q;
        progSay(s, QNAME[q], null, label);
      }
    }
  };
  return pr;
}
const driveJobs = [];

module.exports = { DL_SHARE, driveJobs, makePctProg, makeProg, newJob, shortName, stageWord };
