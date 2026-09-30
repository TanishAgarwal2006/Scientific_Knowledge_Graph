import { useCallback, useEffect, useRef, useState } from 'react';
import { describeSearchError, isAbortError, runSearch } from '../services/api';

// Session storage remembers the running job so a reload resumes polling instead of
// starting a duplicate search. Storage can be unavailable (private mode), so every
// access is guarded and the hook works without it.
const ACTIVE_SEARCH_KEY = 'researchGraph.activeSearch';

function loadActiveSearch() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(ACTIVE_SEARCH_KEY) || 'null');
    return saved?.jobId && saved?.query ? saved : null;
  } catch {
    return null;
  }
}

function saveActiveSearch(value) {
  try {
    if (value) sessionStorage.setItem(ACTIVE_SEARCH_KEY, JSON.stringify(value));
    else sessionStorage.removeItem(ACTIVE_SEARCH_KEY);
  } catch {
    // Resume-after-reload is a convenience; ignore storage failures.
  }
}

/**
 * Runs backend searches as background jobs.
 * `onResult(result, query)` is called with `{ search_query, results_found, graph }`.
 */
export function useGraphSearch({ onResult }) {
  const [job, setJob] = useState(null);
  const [query, setQuery] = useState('');
  const [startedAt, setStartedAt] = useState(null);
  const [error, setError] = useState('');
  const controllerRef = useRef(null);
  const onResultRef = useRef(onResult);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  const run = useCallback(async (searchQuery, jobId) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setQuery(searchQuery);
    setJob(null);
    setError('');
    setStartedAt(Date.now());

    try {
      const result = await runSearch(searchQuery, {
        jobId,
        signal: controller.signal,
        onUpdate: (snapshot) => {
          if (controllerRef.current !== controller) return;
          setJob(snapshot);
          saveActiveSearch({ jobId: snapshot.job_id, query: searchQuery });
        },
      });
      if (controllerRef.current !== controller) return;
      saveActiveSearch(null);
      onResultRef.current?.(result, searchQuery);
    } catch (err) {
      if (isAbortError(err) || controllerRef.current !== controller) return;
      saveActiveSearch(null);
      setError(describeSearchError(err));
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
        setJob(null);
        setStartedAt(null);
      }
    }
  }, []);

  const search = useCallback((searchQuery) => {
    const trimmed = searchQuery.trim();
    if (trimmed) run(trimmed);
  }, [run]);

  // Stops waiting for the current search. The server finishes it anyway and caches
  // the processed papers, so searching the same topic again is faster.
  const cancel = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    saveActiveSearch(null);
    setJob(null);
    setStartedAt(null);
  }, []);

  const clearError = useCallback(() => setError(''), []);

  useEffect(() => {
    const saved = loadActiveSearch();
    if (saved) run(saved.query, saved.jobId);
    return () => controllerRef.current?.abort();
  }, [run]);

  return {
    search,
    cancel,
    clearError,
    isSearching: startedAt !== null,
    job,
    query,
    startedAt,
    error,
  };
}
