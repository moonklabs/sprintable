// story 5240 — the CI Test step runs `vitest … | tail -80`, so a step that is cancelled while a file hangs leaves a log with zero test lines.
// This reporter writes one line when a test file starts, one when it ends (with its phase times), and a SLOW line every stallSec seconds a
// file stays open (with the test it is in). It only reads — it changes no verdict. Output: the VITEST_PROGRESS_LOG file (stderr if unset).
// Line shape (fields split on spaces): `[progress HH:MM:SS.mmm] start <file>` · `… end <file> <secs>s <state> · env=… tests=…ms` · `… SLOW <secs>s <file> · now: <test>`.
import { appendFileSync } from 'node:fs';

const TICK_MS = 5000;

// a path with a space would split into two fields for the workflow's awk — encode it (the log is for reading, not for opening)
const safe = (id) => String(id).replace(/\s/g, '%20');

function stamp() {
  return new Date().toISOString().slice(11, 23);
}

export default class ProgressReporter {
  constructor() {
    this.running = new Map(); // moduleId -> { startedAt, current, flagged }
    this.logPath = process.env.VITEST_PROGRESS_LOG;
    this.stallSec = Number(process.env.VITEST_PROGRESS_STALL_SEC ?? 45);
    this.timer = undefined;
  }

  write(line) {
    // never throws: a full disk or a bad path must not turn a passing test run red (the reporter only reads)
    try {
      const text = `[progress ${stamp()}] ${line}\n`;
      if (this.logPath) appendFileSync(this.logPath, text);
      else process.stderr.write(text);
    } catch {
      /* the log is best-effort */
    }
  }

  onInit() {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  tick() {
    const now = Date.now();
    for (const [id, st] of this.running) {
      const secs = Math.round((now - st.startedAt) / 1000);
      if (secs >= this.stallSec && secs >= st.flagged + this.stallSec) {
        st.flagged = secs;
        this.write(`SLOW ${secs}s ${safe(id)} · now: ${st.current ?? '(before first test)'}`);
      }
    }
  }

  onTestModuleStart(testModule) {
    this.running.set(testModule.moduleId, { startedAt: Date.now(), current: undefined, flagged: 0 });
    this.write(`start ${safe(testModule.moduleId)}`);
  }

  onTestCaseReady(testCase) {
    const st = this.running.get(testCase.module.moduleId);
    if (st) st.current = testCase.fullName;
  }

  onTestModuleEnd(testModule) {
    const st = this.running.get(testModule.moduleId);
    this.running.delete(testModule.moduleId);
    const secs = st ? ((Date.now() - st.startedAt) / 1000).toFixed(1) : '?';
    const d = testModule.diagnostic();
    const ms = (n) => Math.round(n);
    this.write(
      `end ${safe(testModule.moduleId)} ${secs}s ${testModule.state()} · env=${ms(d.environmentSetupDuration)} prep=${ms(d.prepareDuration)} collect=${ms(d.collectDuration)} setup=${ms(d.setupDuration)} tests=${ms(d.duration)}ms`,
    );
  }

  onTestRunEnd() {
    if (this.timer) clearInterval(this.timer);
    for (const [id] of this.running) this.write(`UNFINISHED ${safe(id)}`);
  }
}
