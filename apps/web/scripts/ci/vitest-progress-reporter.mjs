// story 5240 — «웹 CI 시험 조각이 10분 한도에서 취소됨(실패 0)»: 시험 단계가 `vitest … | tail -80`이라 멈춘 동안 로그가 0줄이다.
// 이 리포터는 파일 하나가 시작 · 끝날 때와, 한 파일이 STALL_SEC 넘게 안 끝날 때(지금 돌고 있는 시험 이름까지)를 파일로 남긴다.
// 판정에 관여하지 않는다(리포터는 읽기만) — 출력은 VITEST_PROGRESS_LOG 파일(없으면 stderr).
import { appendFileSync } from 'node:fs';

const STALL_SEC = Number(process.env.VITEST_PROGRESS_STALL_SEC ?? 45);
const TICK_MS = 5000;

function stamp() {
  return new Date().toISOString().slice(11, 23);
}

export default class ProgressReporter {
  constructor() {
    this.running = new Map(); // moduleId -> { startedAt, current, flagged }
    this.logPath = process.env.VITEST_PROGRESS_LOG;
    this.timer = undefined;
  }

  write(line) {
    const text = `[progress ${stamp()}] ${line}\n`;
    if (this.logPath) appendFileSync(this.logPath, text);
    else process.stderr.write(text);
  }

  onInit() {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref();
  }

  tick() {
    const now = Date.now();
    for (const [id, st] of this.running) {
      const secs = Math.round((now - st.startedAt) / 1000);
      if (secs >= STALL_SEC && secs >= st.flagged + STALL_SEC) {
        st.flagged = secs;
        this.write(`SLOW ${secs}s ${id} · now: ${st.current ?? '(before first test)'}`);
      }
    }
  }

  onTestModuleStart(testModule) {
    this.running.set(testModule.moduleId, { startedAt: Date.now(), current: undefined, flagged: 0 });
    this.write(`start ${testModule.moduleId}`);
  }

  onTestCaseReady(testCase) {
    const st = this.running.get(testCase.module.moduleId);
    if (st) st.current = testCase.fullName;
  }

  onTestModuleEnd(testModule) {
    const st = this.running.get(testModule.moduleId);
    this.running.delete(testModule.moduleId);
    const secs = st ? ((Date.now() - st.startedAt) / 1000).toFixed(1) : '?';
    this.write(`end ${secs}s ${testModule.state()} ${testModule.moduleId}`);
  }

  onTestRunEnd() {
    if (this.timer) clearInterval(this.timer);
    for (const [id] of this.running) this.write(`UNFINISHED ${id}`);
  }
}
