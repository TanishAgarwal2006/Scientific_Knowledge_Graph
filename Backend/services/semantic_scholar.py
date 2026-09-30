"""
Citation metadata from the Semantic Scholar Graph API.

arXiv returns no citation data, so after an arXiv search the papers are looked up
here in one batch request (by arXiv ID) to fill citationCount,
influentialCitationCount, fieldsOfStudy, tldr and the published venue that the
frontend's metrics (impact score, citations/year) and filters use.

Enrichment is best-effort: without an API key Semantic Scholar shares one rate
limit between all anonymous callers, so a failure is logged and the search
continues without citation data.
"""
import asyncio
import logging
import re

import httpx

from core.config import settings

logger = logging.getLogger(__name__)

BATCH_URL = "https://api.semanticscholar.org/graph/v1/paper/batch"
FIELDS = "citationCount,influentialCitationCount,referenceCount,fieldsOfStudy,venue,publicationVenue,tldr,url"
# Waits (seconds) before retrying a 429/5xx response; anonymous access is often throttled briefly.
RETRY_DELAYS = (2.0, 5.0)
REQUEST_TIMEOUT_SECONDS = 15.0
# Venue names Semantic Scholar uses for plain arXiv preprints; keep "arXiv" for those.
_ARXIV_VENUES = {"arxiv", "arxiv.org"}
_VERSION_SUFFIX = re.compile(r"v\d+$")


def arxiv_base_id(paper_id: str) -> str:
    """'2309.03907v1' -> '2309.03907' (Semantic Scholar indexes arXiv IDs without versions)."""
    return _VERSION_SUFFIX.sub("", paper_id)


async def fetch_citation_records(arxiv_ids: list[str]) -> dict[str, dict]:
    """Returns {arxiv_id: semantic scholar record} for the papers Semantic Scholar knows."""
    if not arxiv_ids:
        return {}
    headers = {"x-api-key": settings.SEMANTIC_SCHOLAR_API_KEY} if settings.SEMANTIC_SCHOLAR_API_KEY else {}
    body = {"ids": [f"ARXIV:{arxiv_base_id(i)}" for i in arxiv_ids]}

    async with httpx.AsyncClient(timeout=REQUEST_TIMEOUT_SECONDS, headers=headers) as client:
        for delay in (*RETRY_DELAYS, None):
            try:
                response = await client.post(BATCH_URL, params={"fields": FIELDS}, json=body)
            except httpx.RequestError as exc:
                logger.warning(f"Semantic Scholar unreachable, skipping citation data: {exc}")
                return {}
            retryable = response.status_code == 429 or response.status_code >= 500
            if retryable and delay is not None:
                await asyncio.sleep(delay)
                continue
            if response.status_code != 200:
                logger.warning(f"Semantic Scholar returned HTTP {response.status_code}, skipping citation data")
                return {}
            records = response.json()
            return {pid: rec for pid, rec in zip(arxiv_ids, records) if isinstance(rec, dict)}
    return {}


def apply_citation_record(paper: dict, record: dict) -> None:
    """Merges one Semantic Scholar record into an arXiv paper dict (in place)."""
    for key in ("citationCount", "influentialCitationCount", "referenceCount"):
        if isinstance(record.get(key), int):
            paper[key] = record[key]
    if record.get("fieldsOfStudy"):
        paper["fieldsOfStudy"] = list(record["fieldsOfStudy"])
    tldr = (record.get("tldr") or {}).get("text")
    if tldr:
        paper["tldr"] = {"text": tldr}
    venue = (record.get("venue") or "").strip()
    if venue and venue.lower() not in _ARXIV_VENUES:
        venue_type = (record.get("publicationVenue") or {}).get("type") or "journal"
        paper["venue"] = venue
        paper["publicationVenue"] = {"name": venue, "type": venue_type}
    if record.get("url"):
        paper["semanticScholarUrl"] = record["url"]


async def enrich_with_citations(papers: list[dict]) -> int:
    """Adds citation metadata to arXiv papers in place; returns how many were enriched."""
    records = await fetch_citation_records([p["id"] for p in papers])
    for paper in papers:
        record = records.get(paper["id"])
        if record:
            apply_citation_record(paper, record)
    if papers:
        print(f"Citation data from Semantic Scholar for {len(records)}/{len(papers)} papers")
    return len(records)
