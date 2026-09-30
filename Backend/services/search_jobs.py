"""
In-process background search jobs (see docs/adr/0001-async-search-jobs.md).

Jobs live in memory: they are lost on restart and are not shared between
multiple uvicorn worker processes.
"""
import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any, Literal

from core.config import settings
from services.search import ProgressCallback, SearchFailed, run_search

logger = logging.getLogger(__name__)

JobStatus = Literal["queued", "running", "succeeded", "failed"]
SearchRunner = Callable[[str, ProgressCallback], Awaitable[dict]]


class TooManyActiveJobs(Exception):
    """Raised when SEARCH_MAX_ACTIVE_JOBS searches are already running."""


@dataclass
class SearchJob:
    job_id: str
    query: str
    created_at: float
    updated_at: float
    status: JobStatus = "queued"
    stage: str = "queued"
    arxiv_query: str | None = None
    processed: int = 0
    total: int = 0
    finished_at: float | None = None
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    task: asyncio.Task | None = field(default=None, repr=False)

    @property
    def active(self) -> bool:
        return self.status in ("queued", "running")

    def snapshot(self) -> dict[str, Any]:
        data: dict[str, Any] = {
            "job_id": self.job_id,
            "query": self.query,
            "status": self.status,
            "stage": self.stage,
            "arxiv_query": self.arxiv_query,
            "progress": {"processed": self.processed, "total": self.total},
            "created_at": self.created_at,
            "updated_at": self.updated_at,
        }
        if self.result is not None:
            data["result"] = self.result
        if self.error is not None:
            data["error"] = self.error
        return data


def _query_key(query: str) -> str:
    return " ".join(query.split()).lower()


class SearchJobManager:
    def __init__(
        self,
        max_active: int,
        ttl_seconds: float,
        max_jobs: int = 200,
        runner: SearchRunner = run_search,
        clock: Callable[[], float] = time.time,
    ):
        self._max_active = max(max_active, 1)
        self._ttl_seconds = ttl_seconds
        self._max_jobs = max_jobs
        self._runner = runner
        self._clock = clock
        self._jobs: dict[str, SearchJob] = {}

    def get(self, job_id: str) -> SearchJob | None:
        self._prune()
        return self._jobs.get(job_id)

    def submit(self, query: str) -> SearchJob:
        """Starts a search job, or returns the active job already running the same query."""
        self._prune()
        key = _query_key(query)
        active_jobs = [job for job in self._jobs.values() if job.active]
        for job in active_jobs:
            if _query_key(job.query) == key:
                return job
        if len(active_jobs) >= self._max_active:
            raise TooManyActiveJobs()

        now = self._clock()
        job = SearchJob(job_id=uuid.uuid4().hex, query=query.strip(), created_at=now, updated_at=now)
        self._jobs[job.job_id] = job
        job.task = asyncio.create_task(self._run(job))
        return job

    async def _run(self, job: SearchJob) -> None:
        def report(stage: str, processed: int, total: int, arxiv_query: str | None) -> None:
            job.status = "running"
            job.stage = stage
            job.processed = processed
            job.total = total
            if arxiv_query:
                job.arxiv_query = arxiv_query
            job.updated_at = self._clock()

        try:
            job.result = await self._runner(job.query, report)
            job.status = "succeeded"
            job.stage = "done"
        except SearchFailed as exc:
            job.status = "failed"
            job.error = {"status_code": exc.status_code, "detail": exc.detail}
        except asyncio.CancelledError:
            job.status = "failed"
            job.error = {"status_code": 503, "detail": "The search was stopped because the server is shutting down."}
            raise
        except Exception:
            logger.exception("Search job %s failed", job.job_id)
            job.status = "failed"
            job.error = {"status_code": 500, "detail": "Unexpected error while searching. Check the server logs."}
        finally:
            job.finished_at = job.updated_at = self._clock()
            job.task = None

    def _prune(self) -> None:
        now = self._clock()
        finished = [job for job in self._jobs.values() if not job.active]
        for job in finished:
            if job.finished_at is not None and now - job.finished_at > self._ttl_seconds:
                del self._jobs[job.job_id]
        # Hard cap on memory: drop the oldest finished jobs first.
        overflow = len(self._jobs) - self._max_jobs
        if overflow > 0:
            oldest = sorted((j for j in self._jobs.values() if not j.active), key=lambda j: j.finished_at or 0)
            for job in oldest[:overflow]:
                del self._jobs[job.job_id]

    async def shutdown(self) -> None:
        tasks = [job.task for job in self._jobs.values() if job.task is not None]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


search_jobs = SearchJobManager(
    max_active=settings.SEARCH_MAX_ACTIVE_JOBS,
    ttl_seconds=settings.SEARCH_JOB_TTL_SECONDS,
)
