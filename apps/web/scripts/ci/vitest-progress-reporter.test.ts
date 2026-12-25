import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ProgressReporter from './vitest-progress-reporter.mjs';

// story 5240 — the CI step «Show test files still open» reads this reporter's log with an awk that pairs `start <file>` with
// `end <file>`. These tests pin the line shape that awk depends on and the SLOW line a hung file produces.

const DIAG = { environmentSetupDuration: 12.4, prepareDuration: 1, collectDuration: 30.6, setupDuration: 2, duration: 40 };
const mod = (id: string, state = 'passed') => ({ moduleId: id, state: () => state, diagnostic: () => DIAG });

let dir: string;
let logPath: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'progress-reporter-'));
  logPath = path.join(dir, 'progress.log');
  process.env.VITEST_PROGRESS_LOG = logPath;
  process.env.VITEST_PROGRESS_STALL_SEC = '45';
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-25T10:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.VITEST_PROGRESS_LOG;
  delete process.env.VITEST_PROGRESS_STALL_SEC;
  rmSync(dir, { recursive: true, force: true });
});

const lines = () => readFileSync(logPath, 'utf-8').trim().split('\n');
// the exact pairing the workflow step uses (ci.yml «Show test files still open»)
const stillOpen = () => {
  const open = new Map<string, string>();
  for (const l of lines()) {
    const f = l.split(' ');
    if (f[2] === 'start') open.set(f[3], l);
    if (f[2] === 'end') open.delete(f[3]);
  }
  return [...open.keys()];
};

describe('ProgressReporter', () => {
  it('writes a start line and an end line per file, the end line carrying the phase times', () => {
    const r = new ProgressReporter();
    r.onTestModuleStart(mod('/repo/a.test.ts'));
    vi.advanceTimersByTime(2500);
    r.onTestModuleEnd(mod('/repo/a.test.ts'));
    const [start, end] = lines();
    expect(start).toMatch(/^\[progress \d\d:\d\d:\d\d\.\d{3}\] start \/repo\/a\.test\.ts$/);
    expect(end).toMatch(/\] end \/repo\/a\.test\.ts 2\.5s passed · env=12 prep=1 collect=31 setup=2 tests=40ms$/);
    expect(stillOpen()).toEqual([]);
  });

  it('a file that started and never ended is the one left open (the cancelled-step case)', () => {
    const r = new ProgressReporter();
    r.onTestModuleStart(mod('/repo/a.test.ts'));
    r.onTestModuleStart(mod('/repo/hang.test.ts'));
    r.onTestModuleEnd(mod('/repo/a.test.ts'));
    expect(stillOpen()).toEqual(['/repo/hang.test.ts']);
  });

  it('a file open past the stall limit gets a SLOW line naming the test it is in, again every further stall limit, never before', () => {
    const r = new ProgressReporter();
    r.onTestModuleStart(mod('/repo/hang.test.ts'));
    r.onTestCaseReady({ module: mod('/repo/hang.test.ts'), fullName: 'suite > the test that hangs' });
    vi.advanceTimersByTime(44_000);
    r.tick();
    expect(lines().filter((l) => l.includes(' SLOW '))).toEqual([]);
    vi.advanceTimersByTime(2_000);
    r.tick();
    r.tick(); // a second tick in the same stall window adds nothing
    const slow = lines().filter((l) => l.includes(' SLOW '));
    expect(slow).toHaveLength(1);
    expect(slow[0]).toMatch(/SLOW 46s \/repo\/hang\.test\.ts · now: suite > the test that hangs$/);
    vi.advanceTimersByTime(45_000);
    r.tick();
    expect(lines().filter((l) => l.includes(' SLOW '))).toHaveLength(2);
  });

  it('a path with a space is written as one field (the workflow awk splits on spaces)', () => {
    const r = new ProgressReporter();
    r.onTestModuleStart(mod('/repo/a b.test.ts'));
    expect(lines()[0]).toMatch(/\] start \/repo\/a%20b\.test\.ts$/);
    expect(stillOpen()).toEqual(['/repo/a%20b.test.ts']);
    r.onTestModuleEnd(mod('/repo/a b.test.ts'));
    expect(stillOpen()).toEqual([]);
  });

  it('a log that cannot be written never throws into the test run', () => {
    process.env.VITEST_PROGRESS_LOG = path.join(dir, 'no-such-dir', 'progress.log');
    const r = new ProgressReporter();
    expect(() => {
      r.onTestModuleStart(mod('/repo/a.test.ts'));
      r.onTestModuleEnd(mod('/repo/a.test.ts'));
      r.onTestRunEnd();
    }).not.toThrow();
  });

  it('the run-end hook names any file still open as UNFINISHED', () => {
    const r = new ProgressReporter();
    r.onTestModuleStart(mod('/repo/hang.test.ts'));
    r.onTestRunEnd();
    expect(lines().at(-1)).toMatch(/UNFINISHED \/repo\/hang\.test\.ts$/);
  });
});
