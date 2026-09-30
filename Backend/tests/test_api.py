"""
Offline regression tests for the search API. External services (Gemini, arXiv,
Neo4j) are replaced with fakes, so no credentials or network are needed.

Run from the Backend directory:  python -m unittest
"""
import asyncio
import json
import unittest
from unittest.mock import AsyncMock, patch

import httpx
from fastapi.testclient import TestClient

import services.search as search_service
import core.database as database
import services.arxiv as arxiv
import services.cloud_llm as cloud_llm
import services.process_paper as process_paper
import services.semantic_scholar as semantic_scholar
from google.genai import errors
from core.config import settings
from main import app

PAPER = {"id": "2401.00001v1", "title": "A Paper", "label": "A Paper", "year": 2024}


class SearchEndpointTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)  # no `with`: lifespan (Neo4j + workers) is not started

    def test_translation_failure_returns_502_without_querying_arxiv(self):
        search = AsyncMock()
        with patch.object(search_service, "generate_arxiv_query", AsyncMock(side_effect=cloud_llm.QueryTranslationError("boom"))), \
             patch.object(search_service, "search_papers", search):
            response = self.client.post("/search/", params={"query": "graph neural networks"})
        self.assertEqual(response.status_code, 502)
        self.assertIn("detail", response.json())
        search.assert_not_awaited()

    def test_arxiv_rate_limit_returns_503(self):
        with patch.object(search_service, "generate_arxiv_query", AsyncMock(return_value="all:gnn")), \
             patch.object(search_service, "search_papers", AsyncMock(side_effect=arxiv.ArxivSearchError("429", rate_limited=True))):
            response = self.client.post("/search/", params={"query": "gnn"})
        self.assertEqual(response.status_code, 503)

    def test_arxiv_failure_returns_502(self):
        with patch.object(search_service, "generate_arxiv_query", AsyncMock(return_value="all:gnn")), \
             patch.object(search_service, "search_papers", AsyncMock(side_effect=arxiv.ArxivSearchError("Bad response from arXiv: 500"))):
            response = self.client.post("/search/", params={"query": "gnn"})
        self.assertEqual(response.status_code, 502)
        self.assertEqual(response.json()["detail"], "Bad response from arXiv: 500")

    def test_blank_query_is_rejected(self):
        for params in ({"query": "   "}, {}):
            response = self.client.post("/search/", params=params)
            self.assertEqual(response.status_code, 422, params)

    def test_successful_search_returns_graph_payload(self):
        graph = {
            "nodes": [{"id": PAPER["id"], "type": "paper", "label": "A Paper", "metadata": {}}],
            "edges": [],
        }
        with patch.object(search_service, "generate_arxiv_query", AsyncMock(return_value="all:gnn")), \
             patch.object(search_service, "search_papers", AsyncMock(return_value=[dict(PAPER)])), \
             patch.object(search_service, "enrich_with_citations", AsyncMock(return_value=0)), \
             patch.object(search_service, "process_single_paper", AsyncMock(return_value=PAPER["id"])), \
             patch.object(search_service, "get_graph_for_papers", AsyncMock(return_value=graph)):
            response = self.client.post("/search/", params={"query": "gnn"})
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["search_query"], "all:gnn")
        self.assertEqual(body["results_found"], 1)
        self.assertEqual(body["graph"]["nodes"][0]["metadata"]["year"], 2024)

    def test_cors_allows_configured_frontend_origin(self):
        origin = settings.CORS_ORIGINS[0]
        response = self.client.options(
            "/search/",
            headers={"Origin": origin, "Access-Control-Request-Method": "POST"},
        )
        self.assertEqual(response.headers.get("access-control-allow-origin"), origin)


class PipelineProgressTests(unittest.TestCase):
    def test_run_search_reports_stages_and_paper_counts_in_order(self):
        events = []
        papers = [dict(PAPER, id=f"2401.0000{i}v1") for i in range(3)]
        with patch.object(search_service, "generate_arxiv_query", AsyncMock(return_value="all:gnn")), \
             patch.object(search_service, "search_papers", AsyncMock(return_value=papers)), \
             patch.object(search_service, "enrich_with_citations", AsyncMock(return_value=0)), \
             patch.object(search_service, "process_single_paper", AsyncMock(side_effect=[None, RuntimeError("boom"), None])), \
             patch.object(search_service, "get_graph_for_papers", AsyncMock(return_value={"nodes": [], "edges": []})):
            result = asyncio.run(search_service.run_search("gnn", lambda *event: events.append(event)))

        self.assertEqual(events[0], ("translating", 0, 0, None))
        self.assertEqual(events[1], ("searching", 0, 0, "all:gnn"))
        processing = [event[1] for event in events if event[0] == "processing"]
        self.assertEqual(processing, [0, 1, 2, 3], "a failed paper still counts as processed")
        self.assertEqual(events[-1], ("building_graph", 3, 3, "all:gnn"))
        self.assertEqual(result["results_found"], 3)
        self.assertEqual(len(result["graph"]["nodes"]), 3)


class _FakeResult:
    def __init__(self, records):
        self._records = records

    async def data(self):
        return self._records


class _FakeSession:
    def __init__(self, records):
        self._records = records

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    async def run(self, query, **params):
        return _FakeResult(self._records)


class _FakeDriver:
    def __init__(self, records):
        self._records = records

    def session(self, **kwargs):
        return _FakeSession(self._records)


class GraphProjectionTests(unittest.TestCase):
    def test_relationship_types_map_to_frontend_edge_types(self):
        paper = {"id": "p1", "type": "paper", "title": "P1"}
        records = [
            {"p": paper, "rel_type": "USES_MODEL", "target": {"id": "model_bert", "type": "model", "label": "BERT"}},
            {"p": paper, "rel_type": "USES_DATASET", "target": {"id": "dataset_squad", "type": "dataset", "label": "SQuAD"}},
            {"p": paper, "rel_type": "WRITTEN_BY", "target": {"id": "author_x", "type": "author", "name": "X"}},
            {"p": {"id": "p2", "title": "P2"}, "rel_type": None, "target": None},
        ]
        with patch.object(database.db, "driver", _FakeDriver(records)):
            graph = asyncio.run(database.get_graph_for_papers(["p1", "p2"]))

        self.assertEqual(
            sorted(edge["type"] for edge in graph["edges"]),
            ["uses_dataset", "uses_model", "written_by"],
        )
        self.assertIn("p1-uses_model-model_bert", {edge["id"] for edge in graph["edges"]})
        self.assertEqual(len(graph["nodes"]), 5)


class ArxivClientTests(unittest.TestCase):
    def _run_search(self, handler):
        real_client = httpx.AsyncClient

        def client_factory(*args, **kwargs):
            return real_client(*args, transport=httpx.MockTransport(handler), **kwargs)

        with patch.object(arxiv.httpx, "AsyncClient", client_factory), \
             patch.object(arxiv.asyncio, "sleep", AsyncMock()):
            return asyncio.run(arxiv.search_papers("all:x"))

    def test_rate_limit_raises(self):
        with self.assertRaises(arxiv.ArxivSearchError) as ctx:
            self._run_search(lambda request: httpx.Response(429))
        self.assertTrue(ctx.exception.rate_limited)

    def test_server_error_raises(self):
        with self.assertRaises(arxiv.ArxivSearchError) as ctx:
            self._run_search(lambda request: httpx.Response(500))
        self.assertFalse(ctx.exception.rate_limited)

    def test_empty_feed_returns_no_papers(self):
        feed = '<feed xmlns="http://www.w3.org/2005/Atom"></feed>'
        self.assertEqual(self._run_search(lambda request: httpx.Response(200, text=feed)), [])


class GenAIConfigTests(unittest.TestCase):
    def setUp(self):
        self._saved_key = settings.GEMINI_API_KEY
        settings.GEMINI_API_KEY = None
        cloud_llm._client = None

    def tearDown(self):
        settings.GEMINI_API_KEY = self._saved_key
        cloud_llm._client = None

    def test_missing_key_raises_translation_error(self):
        with self.assertRaises(cloud_llm.QueryTranslationError):
            asyncio.run(cloud_llm.generate_arxiv_query("transformers"))

    def test_missing_key_extraction_raises(self):
        with self.assertRaises(cloud_llm.EntityExtractionError):
            asyncio.run(cloud_llm.extract_entities("text"))


def _server_error():
    return errors.ServerError(500, {"error": {"code": 500, "message": "Internal error encountered.", "status": "INTERNAL"}})


class _FlakyModels:
    """Fails with the given errors, then returns a canned response."""

    def __init__(self, failures, text):
        self.failures = list(failures)
        self.text = text
        self.calls = 0

    async def generate_content(self, **kwargs):
        self.calls += 1
        if self.failures:
            raise self.failures.pop(0)
        return type("Response", (), {"text": self.text})()


class GenAIRetryTests(unittest.TestCase):
    def _run_with(self, models, coro_factory):
        client = type("Client", (), {"aio": type("Aio", (), {"models": models})()})()
        with patch.object(cloud_llm, "_client", client), patch.object(cloud_llm, "RETRY_DELAYS", (0, 0)):
            return asyncio.run(coro_factory())

    def test_transient_server_error_is_retried(self):
        models = _FlakyModels([_server_error()], '{"models": [{"label": "BERT"}], "datasets": []}')
        result = self._run_with(models, lambda: cloud_llm.extract_entities("paper text"))
        self.assertEqual(result["models"][0]["label"], "BERT")
        self.assertEqual(models.calls, 2)

    def test_gives_up_after_retries(self):
        models = _FlakyModels([_server_error(), _server_error(), _server_error()], "unused")
        with self.assertRaises(cloud_llm.EntityExtractionError):
            self._run_with(models, lambda: cloud_llm.extract_entities("paper text"))
        self.assertEqual(models.calls, 3)

    def test_non_transient_error_is_not_retried(self):
        bad_request = errors.ClientError(400, {"error": {"code": 400, "message": "Bad request", "status": "INVALID_ARGUMENT"}})
        models = _FlakyModels([bad_request], "unused")
        with self.assertRaises(cloud_llm.QueryTranslationError):
            self._run_with(models, lambda: cloud_llm.generate_arxiv_query("gnn"))
        self.assertEqual(models.calls, 1)


class ExtractionInputTests(unittest.TestCase):
    def test_reference_list_is_dropped(self):
        text = "Abstract\nWe train BERT on SQuAD.\n" * 50 + "\nReferences\n" + "[1] Someone et al. 2019.\n" * 40
        condensed = cloud_llm.condense_for_extraction(text, max_chars=100_000)
        self.assertIn("BERT", condensed)
        self.assertNotIn("Someone et al.", condensed)

    def test_a_references_mention_early_in_the_paper_is_kept(self):
        text = "Intro\nReferences\nare discussed later.\n" + "Body text. " * 500
        self.assertEqual(cloud_llm.condense_for_extraction(text, max_chars=100_000), text)

    def test_long_text_keeps_the_start_and_the_end_within_budget(self):
        text = "ABSTRACT " + "x" * 50_000 + " EXPERIMENTS on ImageNet"
        condensed = cloud_llm.condense_for_extraction(text, max_chars=1_000)
        self.assertLessEqual(len(condensed), 1_000 + len("\n[...]\n"))
        self.assertTrue(condensed.startswith("ABSTRACT"))
        self.assertTrue(condensed.endswith("EXPERIMENTS on ImageNet"))

    def test_server_retry_delay_is_honoured_and_capped(self):
        def quota_error(delay):
            return errors.ClientError(429, {"error": {"code": 429, "message": "Quota exceeded.", "status": "RESOURCE_EXHAUSTED",
                                                      "details": [{"@type": "RetryInfo", "retryDelay": delay}]}})
        self.assertEqual(cloud_llm._server_retry_delay(quota_error("56s")), 56.0)
        self.assertIsNone(cloud_llm._server_retry_delay(RuntimeError("boom")))

        sleeps = []

        async def fake_sleep(seconds):
            sleeps.append(seconds)

        models = _FlakyModels([quota_error("56s"), quota_error("600s")], '{"models": [], "datasets": []}')
        client = type("Client", (), {"aio": type("Aio", (), {"models": models})()})()
        with patch.object(cloud_llm, "_client", client), patch.object(cloud_llm.asyncio, "sleep", fake_sleep):
            asyncio.run(cloud_llm.extract_entities("paper text"))
        self.assertEqual(sleeps, [56.0, cloud_llm.MAX_RETRY_DELAY])


class SemanticScholarTests(unittest.TestCase):
    RECORD = {
        "citationCount": 83, "influentialCitationCount": 3, "referenceCount": 40,
        "fieldsOfStudy": ["Computer Science", "Biology"], "venue": "Chemical Reviews",
        "publicationVenue": {"name": "Chemical Reviews", "type": "journal"},
        "tldr": {"text": "A ChatGPT-like system for drug molecule graphs."},
        "url": "https://www.semanticscholar.org/paper/abc",
    }

    def _fetch(self, handler, ids=("2309.03907v1", "9999.99999v2")):
        real_client = httpx.AsyncClient
        requests = []

        def recording_handler(request):
            requests.append(request)
            return handler(request, len(requests))

        def client_factory(*args, **kwargs):
            return real_client(*args, transport=httpx.MockTransport(recording_handler), **kwargs)

        with patch.object(semantic_scholar.httpx, "AsyncClient", client_factory), \
             patch.object(semantic_scholar.asyncio, "sleep", AsyncMock()):
            return asyncio.run(semantic_scholar.fetch_citation_records(list(ids))), requests

    def test_batch_lookup_by_versionless_arxiv_id(self):
        records, requests = self._fetch(lambda request, n: httpx.Response(200, json=[self.RECORD, None]))
        self.assertEqual(list(records), ["2309.03907v1"], "unknown papers (null) are skipped")
        self.assertEqual(json.loads(requests[0].content)["ids"], ["ARXIV:2309.03907", "ARXIV:9999.99999"])

    def test_rate_limit_is_retried(self):
        records, requests = self._fetch(
            lambda request, n: httpx.Response(429) if n == 1 else httpx.Response(200, json=[self.RECORD, None]))
        self.assertEqual(len(requests), 2)
        self.assertIn("2309.03907v1", records)

    def test_persistent_failure_returns_no_data_instead_of_raising(self):
        with self.assertLogs("services.semantic_scholar", level="WARNING"):
            records, requests = self._fetch(lambda request, n: httpx.Response(429))
        self.assertEqual(records, {})
        self.assertEqual(len(requests), 3)

    def test_record_is_merged_into_arxiv_paper(self):
        paper = dict(PAPER, venue="arXiv", publicationVenue={"name": "arXiv", "type": "repository"})
        semantic_scholar.apply_citation_record(paper, self.RECORD)
        self.assertEqual((paper["citationCount"], paper["influentialCitationCount"]), (83, 3))
        self.assertEqual(paper["fieldsOfStudy"], ["Computer Science", "Biology"])
        self.assertEqual(paper["tldr"], {"text": "A ChatGPT-like system for drug molecule graphs."})
        self.assertEqual(paper["publicationVenue"], {"name": "Chemical Reviews", "type": "journal"})

    def test_preprint_venue_stays_arxiv(self):
        paper = dict(PAPER, venue="arXiv")
        semantic_scholar.apply_citation_record(paper, dict(self.RECORD, venue="arXiv.org"))
        self.assertEqual(paper["venue"], "arXiv")


class ExtractionFlagTests(unittest.TestCase):
    def _process(self, extract):
        save = AsyncMock()
        with patch.object(process_paper, "check_if_paper_exists", AsyncMock(return_value=False)), \
             patch.object(process_paper, "fetch_and_parse_ar5iv", AsyncMock(return_value="full text")), \
             patch.object(process_paper, "extract_entities", extract), \
             patch.object(process_paper, "save_graph_to_db", save):
            asyncio.run(process_paper.process_single_paper(dict(PAPER)))
        return save.await_args.kwargs

    def test_successful_extraction_is_flagged(self):
        kwargs = self._process(AsyncMock(return_value={"models": [], "datasets": []}))
        self.assertIs(kwargs["entities_extracted"], True)

    def test_failed_extraction_is_saved_but_flagged_for_retry(self):
        kwargs = self._process(AsyncMock(side_effect=cloud_llm.EntityExtractionError("500")))
        self.assertIs(kwargs["entities_extracted"], False)
        self.assertEqual(kwargs["paper_metadata"]["id"], PAPER["id"])


if __name__ == "__main__":
    unittest.main()
