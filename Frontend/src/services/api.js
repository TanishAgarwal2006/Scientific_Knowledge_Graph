import axios from 'axios';

// `import.meta.env` is provided by Vite; it is undefined when unit tests run in plain Node.
const API_BASE_URL = (import.meta.env?.VITE_API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const SEARCH_TIMEOUT_MS = 180000;
const REQUEST_TIMEOUT_MS = 20000;
const POLL_INTERVAL_MS = 1500;
const MAX_WAIT_MS = 15 * 60 * 1000;
const MAX_CONSECUTIVE_POLL_FAILURES = 3;

// Paper nodes read back from Neo4j store nested fields flattened (tldrText,
// publicationVenueName); rebuild the nested shape the UI reads when it is missing.
function withDisplayFields(metadata) {
  const m = { ...metadata };
  if (!m.tldr && m.tldrText) m.tldr = { text: m.tldrText };
  if (!m.publicationVenue && m.publicationVenueName) {
    m.publicationVenue = { name: m.publicationVenueName, type: m.publicationVenueType };
  }
  if (!m.openAccessPdf && m.openAccessPdfUrl) m.openAccessPdf = { url: m.openAccessPdfUrl };
  return m;
}

// Edge endpoints may be ids or node objects (D3 replaces ids with objects); null stays null.
const endpointId = (value) => (value && typeof value === 'object' ? value.id : value);

export function normalizeGraphData(graph) {
  const nodes = Array.isArray(graph?.nodes)
    ? graph.nodes.map((node) => ({
        ...node,
        type: node?.type || 'paper',
        label: node?.label || node?.id || 'Unknown',
        metadata: withDisplayFields(node?.metadata || {}),
      }))
    : [];

  const edges = Array.isArray(graph?.edges)
    ? graph.edges
        .map((edge, index) => ({
          ...edge,
          id: edge?.id || `edge_${index}`,
          source: endpointId(edge?.source),
          target: endpointId(edge?.target),
          type: normalizeEdgeType(edge?.type),
        }))
        .filter((edge) => edge.source && edge.target)
    : [];

  return { nodes, edges };
}

export function normalizeEdgeType(edgeType) {
  const t = String(edgeType || '').toLowerCase();
  if (t === 'uses_model') return 'uses_model';
  if (t === 'uses_dataset') return 'uses_dataset';
  if (t === 'cites') return 'cites';
  if (t === 'written_by') return 'written_by';
  return 'connected_to';
}

// POST /search/?query=... — synchronous search, kept for scripts. The UI uses runSearch.
// Returns { search_query, results_found, graph: { nodes, edges } }.
export async function searchGraph({ query } = {}) {
  const response = await axios.post(`${API_BASE_URL}/search/`, null, {
    params: { query },
    timeout: SEARCH_TIMEOUT_MS,
  });
  return response.data;
}

/** An error reported by a finished search job (`status` is the HTTP-style code). */
export class SearchError extends Error {
  constructor(message, { status, code } = {}) {
    super(message);
    this.name = 'SearchError';
    this.status = status;
    this.code = code;
  }
}

export function isAbortError(error) {
  return error?.name === 'AbortError' || error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED';
}

// POST /search/jobs?query=... -> 202 + job snapshot (see docs/adr/0001-async-search-jobs.md).
export async function startSearchJob(query, { signal } = {}) {
  const response = await axios.post(`${API_BASE_URL}/search/jobs`, null, {
    params: { query },
    timeout: REQUEST_TIMEOUT_MS,
    signal,
  });
  return response.data;
}

// GET /search/jobs/{job_id} -> job snapshot, 404 once the job is unknown or expired.
export async function getSearchJob(jobId, { signal } = {}) {
  const response = await axios.get(`${API_BASE_URL}/search/jobs/${encodeURIComponent(jobId)}`, {
    timeout: REQUEST_TIMEOUT_MS,
    signal,
  });
  return response.data;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const isActive = (job) => job?.status === 'queued' || job?.status === 'running';

/**
 * Starts a background search (or resumes `jobId`) and polls until it finishes.
 * `onUpdate` receives every job snapshot. Brief network failures while polling are
 * retried; aborting `signal` stops polling (the server keeps working and caches results).
 *
 * @returns {Promise<{search_query: string, results_found: number, graph: object}>}
 * @throws {SearchError} when the job fails, expires, or runs past `maxWaitMs`.
 */
export async function runSearch(query, {
  jobId,
  onUpdate,
  signal,
  pollIntervalMs = POLL_INTERVAL_MS,
  maxWaitMs = MAX_WAIT_MS,
} = {}) {
  const startedAt = Date.now();
  let job;
  try {
    job = jobId ? await getSearchJob(jobId, { signal }) : await startSearchJob(query, { signal });
  } catch (error) {
    if (jobId && error?.response?.status === 404) {
      throw new SearchError('The previous search is no longer available. Please search again.', { status: 404, code: 'JOB_GONE' });
    }
    throw error;
  }
  onUpdate?.(job);

  let failures = 0;
  while (isActive(job)) {
    if (Date.now() - startedAt > maxWaitMs) {
      throw new SearchError('The search is taking unusually long. Try again in a few minutes; finished papers are cached.', { code: 'TIMEOUT' });
    }
    await sleep(pollIntervalMs, signal);
    try {
      job = await getSearchJob(job.job_id, { signal });
      failures = 0;
    } catch (error) {
      if (isAbortError(error)) throw error;
      if (error?.response?.status === 404) {
        throw new SearchError('The search was lost, possibly because the server restarted. Please search again.', { status: 404, code: 'JOB_GONE' });
      }
      failures += 1;
      if (failures >= MAX_CONSECUTIVE_POLL_FAILURES) throw error;
      continue;
    }
    onUpdate?.(job);
  }

  if (job.status === 'failed') {
    throw new SearchError(job.error?.detail || 'The search failed.', { status: job.error?.status_code });
  }
  return job.result;
}

// Turns an error from runSearch/searchGraph into a message for the UI,
// preferring the backend's `detail` (FastAPI HTTPException) when present.
export function describeSearchError(error) {
  if (error instanceof SearchError) return error.message;
  if (error?.code === 'ECONNABORTED' || error?.code === 'ETIMEDOUT') {
    return 'The backend did not respond in time. Check that the API server is running and try again.';
  }
  const detail = error?.response?.data?.detail;
  if (typeof detail === 'string' && detail) return detail;
  if (error?.response) return `Search failed (HTTP ${error.response.status}).`;
  return 'Backend unavailable. Check that the API server is running.';
}
