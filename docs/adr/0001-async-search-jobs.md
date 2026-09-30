# ADR-0001: Run searches as background jobs polled by the frontend

## Status
Accepted (2026-09-30)

## Context
`POST /search/` did all the work inside one HTTP request: Gemini query translation,
a rate-limited arXiv call (3.1 s delay), then up to 10 papers processed with
concurrency 3, each allowed 30 s (ar5iv) + 90 s (LLM extraction) + 30 s (Neo4j).
A cold search can take several minutes, while the frontend gave up after 180 s
and showed only a spinner with no idea of progress. Work continued on the server
after the browser timed out, so the user's retry started a second, duplicate run.

Requirements:
- Searches can run for minutes without the HTTP request timing out.
- The user sees what stage the search is in and how many papers are done.
- Retrying or reloading the page must not start duplicate work.
- No new infrastructure or dependencies (single FastAPI process, Neo4j, Gemini).

## Decision
Add a small in-process job manager (`Backend/services/search_jobs.py`) that runs the
existing pipeline (`Backend/services/search.py`) as an `asyncio` task and records
its stage and progress. The frontend starts a job and polls it.

| Method | Path | Result |
|---|---|---|
| `POST` | `/search/jobs?query=...` | `202` + job snapshot. An active job with the same query is reused. `429` + `Retry-After` when too many jobs are active. |
| `GET` | `/search/jobs/{job_id}` | `200` + job snapshot, `404` if unknown or expired. |
| `POST` | `/search/?query=...` | Unchanged synchronous endpoint, kept for scripts and backwards compatibility. |

Job snapshot (snake_case like the rest of the API):

```json
{
  "job_id": "3f0c…", "query": "graph neural networks",
  "status": "queued | running | succeeded | failed",
  "stage": "queued | translating | searching | processing | building_graph | done",
  "arxiv_query": "all:graph AND …", "progress": { "processed": 4, "total": 10 },
  "created_at": 1790000000.0, "updated_at": 1790000012.5,
  "result": { "search_query": "…", "results_found": 10, "graph": { "nodes": [], "edges": [] } },
  "error": { "status_code": 502, "detail": "…" }
}
```
`result` is present only when `succeeded`, `error` only when `failed`. The error
codes match the synchronous endpoint (502 upstream failure, 503 arXiv rate limit).

## Alternatives considered
- **Longer HTTP timeout**: still no progress feedback, and proxies/browsers may cut
  the connection anyway.
- **Server-Sent Events**: pushes progress with lower latency, but `EventSource`
  cannot send a POST, a stream breaks on reload, and progress changes only every
  few seconds, so polling every 1.5 s loses almost nothing.
- **WebSockets**: bidirectional channel is unnecessary for one-way progress.
- **Celery/RQ + Redis**: durable and multi-process, but adds a broker and a worker
  process to run and deploy; overkill for a single-user research tool.

## Consequences
- Positive: no request timeouts; visible stages and paper counts; duplicate
  searches are merged; the frontend can resume polling after a reload.
- Negative: jobs live in memory, so they are lost on restart and are not shared
  between multiple uvicorn worker processes. Run a single worker, or move the job
  store to Redis if the app is ever scaled out.
- Bounded resource use: at most `SEARCH_MAX_ACTIVE_JOBS` (default 3) jobs run at
  once, and finished jobs are dropped after `SEARCH_JOB_TTL_SECONDS` (default 3600).
- Security: job IDs are random 128-bit values; job data is public arXiv metadata,
  so there is no per-user authorization. Queries are validated (1–500 chars).
