import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Pure model of the "wrong item / last-minute add-on" rule used by the stock
// checkout + scan flows: every scan books one unit onto the active job; a
// wrong item is undone by reversing its movement, which returns the unit to
// stock and removes it from the job's usage list.
interface Movement {
  id: string;
  jobId: string | null;
  delta: number;
  reversedAt: Date | null;
}

function usableOnJob(rows: Movement[], jobId: string) {
  return rows.filter((r) => r.jobId === jobId && r.delta < 0 && !r.reversedAt);
}

function remainingStock(rows: Movement[], opening: number) {
  return rows.reduce((sum, r) => sum + r.delta, opening);
}

describe('wrong item swap + add-on on an active job', () => {
  it('scans add units to the job and lower remaining stock', () => {
    const rows: Movement[] = [
      { id: 'm1', jobId: 'job1', delta: -1, reversedAt: null },
      { id: 'm2', jobId: 'job1', delta: -1, reversedAt: null },
    ];
    assert.equal(usableOnJob(rows, 'job1').length, 2);
    assert.equal(remainingStock(rows, 5), 3);
  });

  it('a wrong item is undone: the unit returns to stock and leaves the job', () => {
    const rows: Movement[] = [
      { id: 'm1', jobId: 'job1', delta: -1, reversedAt: new Date() },
    ];
    assert.equal(usableOnJob(rows, 'job1').length, 0);
    // reverse movement adds the unit back
    rows.push({ id: 'm1r', jobId: 'job1', delta: 1, reversedAt: null });
    assert.equal(remainingStock(rows, 5), 5);
  });

  it('rescanning the correct item after an undo books only the right part', () => {
    const rows: Movement[] = [
      { id: 'm1', jobId: 'job1', delta: -1, reversedAt: new Date() },
      { id: 'm1r', jobId: 'job1', delta: 1, reversedAt: null },
      { id: 'm2', jobId: 'job1', delta: -1, reversedAt: null },
    ];
    const usable = usableOnJob(rows, 'job1');
    assert.equal(usable.length, 1);
    assert.equal(usable[0]?.id, 'm2');
    assert.equal(remainingStock(rows, 5), 4);
  });

  it('a last-minute add-on on the same job is a separate usable movement', () => {
    const rows: Movement[] = [
      { id: 'm1', jobId: 'job1', delta: -1, reversedAt: null },
      { id: 'm3', jobId: 'job1', delta: -1, reversedAt: null },
    ];
    assert.equal(usableOnJob(rows, 'job1').length, 2);
  });

  it('stock already used on another job is not counted on this one', () => {
    const rows: Movement[] = [
      { id: 'm1', jobId: 'job2', delta: -1, reversedAt: null },
    ];
    assert.equal(usableOnJob(rows, 'job1').length, 0);
  });
});
