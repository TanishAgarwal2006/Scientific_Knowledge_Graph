import asyncio
from worker.queue import paper_queue
from services.process_paper import process_single_paper

async def background_worker():
    """
    Continuously listens to the paper_queue and runs each paper ID through
    the same ingestion pipeline used by /search (cache check, ar5iv fetch,
    entity extraction, Neo4j save, with timeouts).
    """
    print("🤖 Background worker started. Listening for tasks...")
    while True:
        try:
            # The queue carries bare arXiv IDs, so no search metadata is saved here.
            paper_id = await paper_queue.get()
        except asyncio.CancelledError:
            print("🛑 Background worker gracefully shutting down...")
            break

        print(f"⚙️ Worker picked up paper ID: {paper_id}")
        try:
            await process_single_paper({"id": paper_id})
            print(f"✅ Finished processing task for: {paper_id}")
        except asyncio.CancelledError:
            print("🛑 Background worker gracefully shutting down...")
            break
        except Exception as e:
            print(f"⚠️ Error processing paper in queue: {e}")
        finally:
            # Always mark the task done so paper_queue.join() cannot hang on a failure.
            paper_queue.task_done()
