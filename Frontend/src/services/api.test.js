import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import axios, { AxiosError } from 'axios';
import {
  SearchError,
  describeSearchError,
  isAbortError,
  normalizeEdgeType,
  normalizeGraphData,
  runSearch,
} from './api.js';

const RESULT = { search_query: 'all:gnn', results_found: 1, graph: { nodes: [{ id: 'p1' }], edges: [] } };
const originalAdapter = axios.defaults.adapter;

// Replaces axios' network layer: `handler(config)` returns [status, data] or throws.
function mockBackend(handler) {
  const calls = [];
  axios.defaults.adapter = async (config) => {
    calls.push({ method: config.method, url: config.url, params: config.params });
    const [status, data] = await handler(config, calls.length);
    const response = { data, status, statusText: String(status), headers: {}, config, request: {} };
    if (status >= 400) throw new AxiosError(`HTTP ${status}`, 'ERR_BAD_RESPONSE', config, {}, response);
    return response;
  };
  return calls;
}

function job(status, extra = {}) {
  return { job_id: 'abc123', query: 'gnn', status, stage: 'processing', progress: { processed: 0, total: 2 }, ...extra };
}

afterEach(() => {
  axios.defaults.adapter = originalAdapter;
});

describe('runSearch', () => {
  it('starts a job, polls until it succeeds, and reports every snapshot', async () => {
    const snapshots = [job('queued', { stage: 'queued' }), job('running'), job('succeeded', { stage: 'done', result: RESULT })];
    const calls = mockBackend(() => [200, snapshots.shift()]);
    const updates = [];

    const result = await runSearch('gnn', { pollIntervalMs: 0, onUpdate: (j) => updates.push(j.status) });

    assert.deepEqual(result, RESULT);
    assert.deepEqual(updates, ['queued', 'running', 'succeeded']);
    assert.equal(calls[0].method, 'post');
    assert.match(calls[0].url, /\/search\/jobs$/);
    assert.deepEqual(calls[0].params, { query: 'gnn' });
    assert.match(calls[1].url, /\/search\/jobs\/abc123$/);
    assert.equal(calls.length, 3);
  });

  it('throws a SearchError with the backend status and detail when the job fails', async () => {
    mockBackend(() => [200, job('failed', { stage: 'searching', error: { status_code: 503, detail: 'arXiv rate limit reached. Try again in a minute.' } })]);

    await assert.rejects(runSearch('gnn', { pollIntervalMs: 0 }), (error) => {
      assert.ok(error instanceof SearchError);
      assert.equal(error.status, 503);
      assert.equal(describeSearchError(error), 'arXiv rate limit reached. Try again in a minute.');
      return true;
    });
  });

  it('resumes an existing job by id instead of starting a new one', async () => {
    const calls = mockBackend(() => [200, job('succeeded', { result: RESULT })]);
    await runSearch('gnn', { jobId: 'abc123', pollIntervalMs: 0 });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, 'get');
  });

  it('reports a resumed job that no longer exists', async () => {
    mockBackend(() => [404, { detail: 'Search job not found or expired.' }]);
    await assert.rejects(runSearch('gnn', { jobId: 'gone', pollIntervalMs: 0 }), { name: 'SearchError', code: 'JOB_GONE' });
  });

  it('reports a job that disappears while polling (server restart)', async () => {
    mockBackend((config, n) => (n === 1 ? [202, job('running')] : [404, { detail: 'Search job not found or expired.' }]));
    await assert.rejects(runSearch('gnn', { pollIntervalMs: 0 }), { code: 'JOB_GONE' });
  });

  it('retries a brief network failure while polling', async () => {
    mockBackend((config, n) => {
      if (n === 1) return [202, job('running')];
      if (n === 2) throw new AxiosError('Network Error', 'ERR_NETWORK', config);
      return [200, job('succeeded', { result: RESULT })];
    });
    assert.deepEqual(await runSearch('gnn', { pollIntervalMs: 0 }), RESULT);
  });

  it('gives up after repeated polling failures', async () => {
    mockBackend((config, n) => {
      if (n === 1) return [202, job('running')];
      throw new AxiosError('Network Error', 'ERR_NETWORK', config);
    });
    await assert.rejects(runSearch('gnn', { pollIntervalMs: 0 }), { code: 'ERR_NETWORK' });
  });

  it('stops polling when aborted', async () => {
    mockBackend(() => [202, job('running')]);
    const controller = new AbortController();
    const pending = runSearch('gnn', { pollIntervalMs: 50, signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await assert.rejects(pending, (error) => isAbortError(error));
  });

  it('times out a job that never finishes', async () => {
    mockBackend(() => [202, job('running')]);
    await assert.rejects(runSearch('gnn', { pollIntervalMs: 1, maxWaitMs: 5 }), { code: 'TIMEOUT' });
  });
});

describe('describeSearchError', () => {
  it('prefers the backend detail string', () => {
    const error = new AxiosError('x', 'ERR_BAD_RESPONSE', {}, {}, { status: 429, data: { detail: 'Too many searches are running. Try again shortly.' } });
    assert.equal(describeSearchError(error), 'Too many searches are running. Try again shortly.');
  });

  it('falls back to the HTTP status when detail is not a string (422 validation)', () => {
    const error = new AxiosError('x', 'ERR_BAD_REQUEST', {}, {}, { status: 422, data: { detail: [{ msg: 'bad' }] } });
    assert.equal(describeSearchError(error), 'Search failed (HTTP 422).');
  });

  it('explains timeouts and unreachable backends', () => {
    assert.match(describeSearchError({ code: 'ECONNABORTED' }), /did not respond in time/);
    assert.match(describeSearchError(new AxiosError('Network Error', 'ERR_NETWORK')), /Backend unavailable/);
  });
});

describe('normalizeGraphData', () => {
  it('fills defaults, flattens object endpoints, and drops dangling edges', () => {
    const graph = normalizeGraphData({
      nodes: [{ id: 'p1' }, { id: 'm1', type: 'model', label: 'BERT', metadata: { task: 'NLP' } }],
      edges: [
        { source: { id: 'p1' }, target: { id: 'm1' }, type: 'USES_MODEL' },
        { source: 'p1', target: null, type: 'cites' },
      ],
    });
    assert.deepEqual(graph.nodes[0], { id: 'p1', type: 'paper', label: 'p1', metadata: {} });
    assert.equal(graph.edges.length, 1);
    assert.deepEqual(graph.edges[0], { id: 'edge_0', source: 'p1', target: 'm1', type: 'uses_model' });
  });

  it('returns an empty graph for malformed input', () => {
    assert.deepEqual(normalizeGraphData(null), { nodes: [], edges: [] });
    assert.deepEqual(normalizeGraphData({ nodes: 'x', edges: {} }), { nodes: [], edges: [] });
  });

  it('maps unknown edge types to connected_to', () => {
    assert.equal(normalizeEdgeType('WRITTEN_BY'), 'written_by');
    assert.equal(normalizeEdgeType('something_else'), 'connected_to');
    assert.equal(normalizeEdgeType(undefined), 'connected_to');
  });
});
