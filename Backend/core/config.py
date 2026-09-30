import os
from dotenv import load_dotenv

# Load credentials from the .env file
load_dotenv()


def _env(name: str, default: str | None = None) -> str | None:
    """Reads an env var, treating a blank value (e.g. `NEO4J_USER=`) as unset."""
    value = (os.getenv(name) or "").strip()
    return value or default


def _csv_env(name: str, default: str) -> list[str]:
    return [item.strip() for item in _env(name, default).split(",") if item.strip()]


class Settings:
    NEO4J_URI = _env("NEO4J_URI")
    # Aura credential files use NEO4J_USERNAME / NEO4J_DATABASE; NEO4J_USER is accepted too.
    NEO4J_USER = _env("NEO4J_USER") or _env("NEO4J_USERNAME", "neo4j")
    NEO4J_PASSWORD = _env("NEO4J_PASSWORD")
    NEO4J_DATABASE = _env("NEO4J_DATABASE")  # None = the user's default database
    GEMINI_API_KEY = _env("GEMINI_API_KEY")
    GEMINI_QUERY_MODEL = _env("GEMINI_QUERY_MODEL", "gemini-3.1-flash-lite-preview")
    # Flash-Lite: fast, and its free-tier quota fits full-paper extraction (Gemma's 16k tokens/min does not).
    GEMINI_EXTRACTION_MODEL = _env("GEMINI_EXTRACTION_MODEL", "gemini-3.1-flash-lite-preview")
    # Optional: raises Semantic Scholar rate limits (citation counts). Works without it.
    SEMANTIC_SCHOLAR_API_KEY = _env("SEMANTIC_SCHOLAR_API_KEY")
    CORS_ORIGINS = _csv_env("CORS_ORIGINS", "http://localhost:5173,http://127.0.0.1:5173")
    PAPER_PROCESS_CONCURRENCY = int(_env("PAPER_PROCESS_CONCURRENCY", "3"))
    PAPER_HTML_TIMEOUT_SECONDS = int(_env("PAPER_HTML_TIMEOUT_SECONDS", "30"))
    PAPER_EXTRACTION_TIMEOUT_SECONDS = int(_env("PAPER_EXTRACTION_TIMEOUT_SECONDS", "90"))
    # ~4 characters per token: 24k chars keeps a paper to ~6k input tokens for extraction.
    PAPER_EXTRACTION_MAX_CHARS = int(_env("PAPER_EXTRACTION_MAX_CHARS", "24000"))
    PAPER_DB_TIMEOUT_SECONDS = int(_env("PAPER_DB_TIMEOUT_SECONDS", "30"))
    SEARCH_MAX_ACTIVE_JOBS = int(_env("SEARCH_MAX_ACTIVE_JOBS", "3"))
    SEARCH_JOB_TTL_SECONDS = int(_env("SEARCH_JOB_TTL_SECONDS", "3600"))

# Create an instance to be imported across our app
settings = Settings()
