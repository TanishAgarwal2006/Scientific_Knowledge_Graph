import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { describeProgress, formatElapsed } from './searchProgress.js';

const states = (view) => view.steps.map((s) => s.state);

describe('describeProgress', () => {
  it('shows a starting state before the first job snapshot arrives', () => {
    const view = describeProgress(null);
    assert.equal(view.headline, 'Starting search…');
    assert.equal(view.determinate, false);
    assert.deepEqual(states(view), ['pending', 'pending', 'pending', 'pending']);
  });

  it('marks earlier steps done and the current step active', () => {
    const view = describeProgress({ stage: 'searching', progress: { processed: 0, total: 0 } });
    assert.deepEqual(states(view), ['done', 'active', 'pending', 'pending']);
    assert.equal(view.headline, 'Searching arXiv…');
  });

  it('reports paper counts and a determinate percentage while processing', () => {
    const half = describeProgress({ stage: 'processing', progress: { processed: 5, total: 10 } });
    assert.equal(half.determinate, true);
    assert.equal(half.percent, 56);
    assert.equal(half.headline, 'Reading papers (5 of 10)…');
    assert.equal(half.steps[2].detail, '5/10');

    const start = describeProgress({ stage: 'processing', progress: { processed: 0, total: 10 } });
    const end = describeProgress({ stage: 'processing', progress: { processed: 10, total: 10 } });
    assert.ok(start.percent < half.percent && half.percent < end.percent);
  });

  it('handles a search that found no papers', () => {
    const view = describeProgress({ stage: 'processing', progress: { processed: 0, total: 0 } });
    assert.equal(view.determinate, false);
    assert.equal(view.steps[2].detail, undefined);
  });

  it('completes every step when done', () => {
    const view = describeProgress({ stage: 'done', progress: { processed: 3, total: 3 } });
    assert.equal(view.percent, 100);
    assert.deepEqual(states(view), ['done', 'done', 'done', 'done']);
  });
});

describe('formatElapsed', () => {
  it('formats milliseconds as m:ss', () => {
    assert.equal(formatElapsed(0), '0:00');
    assert.equal(formatElapsed(65_400), '1:05');
    assert.equal(formatElapsed(-5), '0:00');
  });
});
