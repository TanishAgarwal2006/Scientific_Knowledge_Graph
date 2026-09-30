"""
The search pipeline shared by POST /search/ and background search jobs:
query translation -> arXiv search -> per-paper ingestion -> Neo4j graph read.
"""
import asyncio
from collections.abc import Callable

from core.config import settings
from core.database import get_graph_for_papers
from services.arxiv import ArxivSearchError, search_papers
from services.cloud_llm import QueryTranslationError, generate_arxiv_query
from services.process_paper import process_single_paper
from services.semantic_scholar import enrich_with_citations

ARXIV_MAX_RESULTS = 10

# Called as report(stage, processed, total, arxiv_query) whenever the pipeline advances.
ProgressCallback = Callable[[str, int, int, str | None], None]


class SearchFailed(Exception):
    """A search that cannot complete, carrying the HTTP status to report to the client."""

    def __init__(self, status_code: int, detail: str):
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _no_progress(stage: str, processed: int, total: int, arxiv_query: str | None) -> None:
    return None


async def translate_query(query: str) -> str:
    try:
        return await generate_arxiv_query(query)
    except QueryTranslationError as exc:
        raise SearchFailed(
            502,
            "Could not translate the query with the language model. Check GEMINI_API_KEY and the configured Gemini model.",
        ) from exc


async def process_papers_with_limit(papers: list[dict], on_paper_done: Callable[[], None] | None = None) -> list:
    semaphore = asyncio.Semaphore(max(settings.PAPER_PROCESS_CONCURRENCY, 1))

    async def _process(paper: dict):
        try:
            async with semaphore:
                return await process_single_paper(paper)
        finally:
            if on_paper_done is not None:
                on_paper_done()

    tasks = [_process(paper) for paper in papers]
    return await asyncio.gather(*tasks, return_exceptions=True)


def merge_search_metadata(graph_data: dict, papers: list[dict]) -> dict:
    nodes = list(graph_data.get("nodes", []))
    edges = list(graph_data.get("edges", []))
    nodes_by_id = {node.get("id"): node for node in nodes}

    for paper in papers:
        paper_id = paper["id"]
        existing_node = nodes_by_id.get(paper_id)
        paper_metadata = {**paper}
        paper_metadata.pop("id", None)
        paper_metadata.pop("label", None)

        if existing_node:
            existing_node["type"] = existing_node.get("type", "paper")
            existing_node["label"] = existing_node.get("label") or paper.get("title") or paper_id
            existing_node["metadata"] = {
                **(existing_node.get("metadata") or {}),
                **paper_metadata,
            }
            continue

        new_node = {
            "id": paper_id,
            "type": "paper",
            "label": paper.get("title") or paper_id,
            "metadata": paper_metadata,
        }
        nodes.append(new_node)
        nodes_by_id[paper_id] = new_node

    return {"nodes": nodes, "edges": edges}


async def run_search(query: str, report: ProgressCallback = _no_progress) -> dict:
    """
    1. Translates user query
    2. Searches arXiv
    3. Adds citation data from Semantic Scholar (best-effort)
    4. Concurrently processes unindexed papers (full text -> entity extraction -> Neo4j)
    5. Queries Neo4j for the final graph
    6. Returns exact Frontend JSON

    Raises SearchFailed when translation or arXiv fails.
    """
    report("translating", 0, 0, None)
    print(f"Translating user query: '{query}'")
    arxiv_string = await translate_query(query)

    report("searching", 0, 0, arxiv_string)
    print(f"Fetching top papers for: {arxiv_string}")
    try:
        papers = await search_papers(arxiv_string, max_results=ARXIV_MAX_RESULTS)
    except ArxivSearchError as exc:
        if exc.rate_limited:
            raise SearchFailed(503, "arXiv rate limit reached. Try again in a minute.") from exc
        raise SearchFailed(502, str(exc)) from exc

    # Citation counts, fields of study and TL;DRs (best-effort; arXiv has none of these).
    # Done before processing so they are also stored on the Paper nodes.
    await enrich_with_citations(papers)

    total = len(papers)
    processed = 0
    report("processing", processed, total, arxiv_string)

    def _paper_done() -> None:
        nonlocal processed
        processed += 1
        report("processing", processed, total, arxiv_string)

    print(f"Starting paper processing with concurrency={settings.PAPER_PROCESS_CONCURRENCY}...")
    task_results = await process_papers_with_limit(papers, on_paper_done=_paper_done)
    for paper, result in zip(papers, task_results):
        if isinstance(result, Exception):
            print(f"Paper processing failed for {paper['id']}: {result}")

    report("building_graph", total, total, arxiv_string)
    print("All papers processed. Fetching final graph from Neo4j...")
    graph_data = await get_graph_for_papers([p["id"] for p in papers])
    graph_data = merge_search_metadata(graph_data, papers)

    return {
        "search_query": arxiv_string,
        "results_found": total,
        "graph": graph_data,
    }
