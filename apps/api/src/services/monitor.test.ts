import { describe, expect, it } from 'vitest';
import { anythingDown, assess, backupProblem, diskProblem, type MonitorState } from './monitor.js';

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 29, 10, 0);
const DOWN = [{ name: 'API', problem: 'does not answer' }];
const UP = [{ name: 'API', problem: null }];

/** Rounds a minute apart from `from`; each alert is sent unless `failing`. */
function rounds(state: MonitorState, results: typeof DOWN | typeof UP, count: number, from = START, failing = false) {
  return Array.from({ length: count }, (_, i) => {
    const alert = assess(state, results, from + i * MINUTE, 'https://erp.test');
    if (alert && !failing) alert.sent();
    return alert;
  });
}

describe('monitor alerts', () => {
  it('tells once after three failures in a row, and again when it is over', () => {
    const state: MonitorState = new Map();
    const alerts = rounds(state, DOWN, 10);
    expect(alerts.map(Boolean)).toEqual([false, false, true, false, false, false, false, false, false, false]);
    expect(alerts[2]!.subject).toBe('Impact Accounting System: problem with API');
    expect(alerts[2]!.text).toContain('- API: does not answer (since 2026-12-29 10:00 UTC)');
    expect(anythingDown(state)).toBe(true);

    const [over, quiet] = rounds(state, UP, 2, START + 10 * MINUTE);
    expect(over!.subject).toBe('Impact Accounting System: working again: API');
    expect(quiet).toBeNull();
    expect(anythingDown(state)).toBe(false);
  });

  it('says nothing about a short stop, and starts counting again after it', () => {
    const state: MonitorState = new Map();
    expect([...rounds(state, DOWN, 2), ...rounds(state, UP, 1), ...rounds(state, DOWN, 2)].every((a) => a === null)).toBe(true);
  });

  it('tries again when the email could not be sent, both for a stop and for its end', () => {
    const state: MonitorState = new Map();
    expect(rounds(state, DOWN, 4, START, true).map(Boolean)).toEqual([false, false, true, true]);
    rounds(state, DOWN, 1);
    expect(rounds(state, UP, 2, START, true).map(Boolean)).toEqual([true, true]);
    expect(rounds(state, UP, 2).map(Boolean)).toEqual([true, false]);
  });

  it('reminds once a day while it lasts, and names a second problem at once', () => {
    const state: MonitorState = new Map();
    rounds(state, DOWN, 3);
    const told = START + 2 * MINUTE;
    expect(assess(state, DOWN, told + 23 * 60 * MINUTE, 'x')).toBeNull();
    const reminder = assess(state, DOWN, told + 24 * 60 * MINUTE, 'x');
    expect(reminder).not.toBeNull();
    reminder!.sent();
    const both = [...DOWN, { name: 'Worker', problem: 'does not answer' }];
    const later = [1, 2, 3].map((i) => assess(state, both, told + (24 * 60 + i) * MINUTE, 'x'));
    expect(later.map(Boolean)).toEqual([false, false, true]);
    expect(later[2]!.subject).toBe('Impact Accounting System: problem with API, Worker');
  });
});

describe('monitor checks', () => {
  const seconds = (ms: number) => `${ms / 1000}\n`;
  it('wants a backup from the last 26 hours, and gives a new server an hour for its first', () => {
    expect(backupProblem(seconds(START - 25 * 60 * MINUTE), START, START)).toBeNull();
    expect(backupProblem(seconds(START - 27 * 60 * MINUTE), START, START)).toBe('the last good backup is from 2026-12-28 07:00 UTC');
    expect(backupProblem(null, START + 59 * MINUTE, START)).toBeNull();
    expect(backupProblem(null, START + 61 * MINUTE, START)).toBe('no backup has been made yet');
    expect(backupProblem('', START + 61 * MINUTE, START)).toBe('no backup has been made yet');
  });

  it('reports a disk with less than 10% free', () => {
    expect(diskProblem(10, 100)).toBeNull();
    expect(diskProblem(9, 100)).toBe('only 9% of the disk is free');
    expect(diskProblem(0, 0)).toBeNull();
  });
});
