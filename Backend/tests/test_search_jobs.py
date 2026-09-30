"""
Tests for background search jobs (services/search_jobs.py and the /search/jobs API).
The search pipeline is replaced with fakes, so no credentials or network are needed.
"""
import asyncio
import time
import unittest
from unittest.mock import patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

import api.routes as routes
from services.search import SearchFailed
from services.search_jobs import SearchJobManager, TooManyActiveJobs

RESULT = {"search_query": "all:gnn", "results_found": 1, "graph": {"nodes": [], "edges": []}}


class FakeClock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


async def successful_runner(query, report):
    report("translating", 0, 0, None)
    report("searching", 0, 0, "all:gnn")
    report("processing", 0, 2, "all:gnn")
    report("processing", 1, 2, "all:gnn")
    report("processing", 2, 2, "all:gnn")
    report("building_graph", 2, 2, "all:gnn")
    return RESULT


async def rate_limited_runner(query, report):
    report("searching", 0, 0, "all:gnn")
    raise SearchFailed(503, "arXiv rate limit reached. Try again in a minute.")


async def crashing_runner(query, report):
    raise RuntimeError("secret internal detail")


def blocking_runner_factory():
    """A runner that reports progress, then waits until the test releases it."""
    release = asyncio.Event()

    async def runner(query, report):
        report("processing", 1, 3, "all:gnn")
        await release.wait()
        return RESULT

    return runner, release


async def wait_until_finished(job):
    for _ in range(100):
        if not job.active:
            return
        await asyncio.sleep(0)
    raise AssertionError("job did not finish")


class SearchJobManagerTests(unittest.IsolatedAsyncioTestCase):
    async def test_successful_job_reports_result(self):
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=successful_runner)
        job = manager.submit("  Graph Neural Networks ")
        self.assertEqual(job.snapshot()["status"], "queued")
        self.assertEqual(job.query, "Graph Neural Networks")

        await wait_until_finished(job)
        snapshot = job.snapshot()
        self.assertEqual(snapshot["status"], "succeeded")
        self.assertEqual(snapshot["stage"], "done")
        self.assertEqual(snapshot["arxiv_query"], "all:gnn")
        self.assertEqual(snapshot["progress"], {"processed": 2, "total": 2})
        self.assertEqual(snapshot["result"], RESULT)
        self.assertNotIn("error", snapshot)

    async def test_progress_is_visible_while_running(self):
        runner, release = blocking_runner_factory()
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=runner)
        job = manager.submit("gnn")
        await asyncio.sleep(0)

        snapshot = manager.get(job.job_id).snapshot()
        self.assertEqual(snapshot["status"], "running")
        self.assertEqual(snapshot["stage"], "processing")
        self.assertEqual(snapshot["progress"], {"processed": 1, "total": 3})
        self.assertNotIn("result", snapshot)

        release.set()
        await wait_until_finished(job)
        self.assertEqual(job.status, "succeeded")

    async def test_search_failure_is_reported_with_status_code(self):
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=rate_limited_runner)
        job = manager.submit("gnn")
        await wait_until_finished(job)
        snapshot = job.snapshot()
        self.assertEqual(snapshot["status"], "failed")
        self.assertEqual(snapshot["stage"], "searching")
        self.assertEqual(snapshot["error"]["status_code"], 503)
        self.assertNotIn("result", snapshot)

    async def test_unexpected_error_does_not_leak_internal_details(self):
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=crashing_runner)
        job = manager.submit("gnn")
        with self.assertLogs("services.search_jobs", level="ERROR"):
            await wait_until_finished(job)
        self.assertEqual(job.error["status_code"], 500)
        self.assertNotIn("secret", job.error["detail"])

    async def test_same_active_query_reuses_job(self):
        runner, release = blocking_runner_factory()
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=runner)
        first = manager.submit("Graph neural networks")
        second = manager.submit("  graph   NEURAL networks")
        self.assertIs(first, second)
        release.set()
        await wait_until_finished(first)

        third = manager.submit("graph neural networks")
        self.assertIsNot(third, first, "a finished job must not be reused")
        await wait_until_finished(third)

    async def test_active_job_limit(self):
        runner, release = blocking_runner_factory()
        manager = SearchJobManager(max_active=2, ttl_seconds=60, runner=runner)
        jobs = [manager.submit("a"), manager.submit("b")]
        with self.assertRaises(TooManyActiveJobs):
            manager.submit("c")
        release.set()
        for job in jobs:
            await wait_until_finished(job)
        manager.submit("c")  # capacity is available again
        await manager.shutdown()

    async def test_finished_jobs_expire_after_ttl(self):
        clock = FakeClock()
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=successful_runner, clock=clock)
        job = manager.submit("gnn")
        await wait_until_finished(job)

        clock.now += 59
        self.assertIsNotNone(manager.get(job.job_id))
        clock.now += 2
        self.assertIsNone(manager.get(job.job_id))

    async def test_shutdown_cancels_running_jobs(self):
        runner, _release = blocking_runner_factory()
        manager = SearchJobManager(max_active=3, ttl_seconds=60, runner=runner)
        job = manager.submit("gnn")
        await asyncio.sleep(0)
        await manager.shutdown()
        self.assertEqual(job.status, "failed")
        self.assertEqual(job.error["status_code"], 503)


class SearchJobApiTests(unittest.TestCase):
    """Exercises the HTTP contract with a router-only app (no lifespan, no Neo4j)."""

    def _client_with(self, manager):
        app = FastAPI()
        app.include_router(routes.router)
        patcher = patch.object(routes, "search_jobs", manager)
        patcher.start()
        self.addCleanup(patcher.stop)
        client = TestClient(app)
        client.__enter__()  # keep one event loop alive so background tasks can run
        self.addCleanup(client.__exit__, None, None, None)
        return client

    def _poll(self, client, job_id):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            body = client.get(f"/search/jobs/{job_id}").json()
            if body["status"] in ("succeeded", "failed"):
                return body
            time.sleep(0.01)
        raise AssertionError("job did not finish")

    def test_create_and_poll_job_until_succeeded(self):
        client = self._client_with(SearchJobManager(max_active=3, ttl_seconds=60, runner=successful_runner))
        response = client.post("/search/jobs", params={"query": "graph neural networks"})
        self.assertEqual(response.status_code, 202)
        created = response.json()
        self.assertEqual(len(created["job_id"]), 32)
        self.assertIn(created["status"], ("queued", "running", "succeeded"))

        final = self._poll(client, created["job_id"])
        self.assertEqual(final["status"], "succeeded")
        self.assertEqual(final["result"]["graph"], {"nodes": [], "edges": []})

    def test_failed_job_exposes_error_detail(self):
        client = self._client_with(SearchJobManager(max_active=3, ttl_seconds=60, runner=rate_limited_runner))
        job_id = client.post("/search/jobs", params={"query": "gnn"}).json()["job_id"]
        final = self._poll(client, job_id)
        self.assertEqual(final["status"], "failed")
        self.assertEqual(final["error"], {"status_code": 503, "detail": "arXiv rate limit reached. Try again in a minute."})

    def test_unknown_job_returns_404(self):
        client = self._client_with(SearchJobManager(max_active=3, ttl_seconds=60, runner=successful_runner))
        response = client.get("/search/jobs/does-not-exist")
        self.assertEqual(response.status_code, 404)

    def test_too_many_jobs_returns_429_with_retry_after(self):
        runner, release = blocking_runner_factory()
        client = self._client_with(SearchJobManager(max_active=1, ttl_seconds=60, runner=runner))
        self.assertEqual(client.post("/search/jobs", params={"query": "a"}).status_code, 202)
        response = client.post("/search/jobs", params={"query": "b"})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers.get("retry-after"), str(routes.JOBS_RETRY_AFTER_SECONDS))
        client.portal.call(release.set)

    def test_blank_query_is_rejected(self):
        client = self._client_with(SearchJobManager(max_active=3, ttl_seconds=60, runner=successful_runner))
        self.assertEqual(client.post("/search/jobs", params={"query": "  "}).status_code, 422)


if __name__ == "__main__":
    unittest.main()
