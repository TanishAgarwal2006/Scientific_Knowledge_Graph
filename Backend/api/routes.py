from typing import Annotated

from fastapi import APIRouter, HTTPException, Path, Query, status

from services.search import SearchFailed, run_search, translate_query
from services.search_jobs import TooManyActiveJobs, search_jobs
from worker.queue import paper_queue

# Create a router we will plug into our main app
router = APIRouter()

# Query string parameter shared by the search endpoints; must contain non-whitespace text.
UserQuery = Annotated[str, Query(min_length=1, max_length=500, pattern=r"\S")]
JobId = Annotated[str, Path(min_length=1, max_length=64)]

# Seconds a client should wait before retrying when too many searches are running.
JOBS_RETRY_AFTER_SECONDS = 15


def _http_error(exc: SearchFailed) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.detail)


@router.get("/")
async def root():
    return {"message": "ArXiv Grapher API is running!"}


@router.post("/test-queue/{paper_id}")
async def add_to_queue(paper_id: str):
    """
    A temporary endpoint to test dropping items into our background queue.
    """
    await paper_queue.put(paper_id)
    return {"message": f"Paper '{paper_id}' added to the queue."}


@router.post("/test-translate/")
async def test_translation(query: UserQuery):
    """
    A temporary endpoint to test our Gemini query translator.
    """
    try:
        arxiv_string = await translate_query(query)
    except SearchFailed as exc:
        raise _http_error(exc) from exc
    return {
        "user_input": query,
        "arxiv_query": arxiv_string,
    }


@router.post("/search/")
async def search_and_graph_papers(query: UserQuery):
    """
    Runs the whole search pipeline inside this request and returns the graph.
    Cold searches can take minutes; the frontend uses /search/jobs instead.
    """
    try:
        return await run_search(query)
    except SearchFailed as exc:
        raise _http_error(exc) from exc


@router.post("/search/jobs", status_code=status.HTTP_202_ACCEPTED)
async def create_search_job(query: UserQuery):
    """
    Starts the search pipeline in the background and returns a job to poll.
    An active job for the same query is reused instead of starting a duplicate.
    """
    try:
        job = search_jobs.submit(query)
    except TooManyActiveJobs as exc:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many searches are running. Try again shortly.",
            headers={"Retry-After": str(JOBS_RETRY_AFTER_SECONDS)},
        ) from exc
    return job.snapshot()


@router.get("/search/jobs/{job_id}")
async def get_search_job(job_id: JobId):
    """Returns a search job's stage, progress and, once finished, its result or error."""
    job = search_jobs.get(job_id)
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Search job not found or expired.")
    return job.snapshot()
