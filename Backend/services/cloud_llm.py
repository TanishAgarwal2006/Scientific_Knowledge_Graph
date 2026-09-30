import asyncio
import json
import logging
import re
from typing import List, Optional
from pydantic import BaseModel, Field

from google import genai
from google.genai import errors, types
from core.config import settings

logger = logging.getLogger(__name__)


class QueryTranslationError(RuntimeError):
    """Raised when a user query cannot be turned into an arXiv search string."""


class EntityExtractionError(RuntimeError):
    """Raised when entity extraction fails, so the paper can be retried on a later search."""


# Minimum delays (seconds) between attempts for transient GenAI failures (5xx, 429).
# A 429 that says how long to wait ("retryDelay") is honoured up to MAX_RETRY_DELAY.
RETRY_DELAYS = (2.0, 5.0)
MAX_RETRY_DELAY = 60.0

_REFERENCES_HEADING = re.compile(r"\n(?:references|bibliography)\n", re.IGNORECASE)
_RETRY_IN = re.compile(r"retry in ([\d.]+)s", re.IGNORECASE)


def _is_transient(exc: Exception) -> bool:
    return isinstance(exc, errors.ServerError) or (isinstance(exc, errors.ClientError) and exc.code == 429)


def _describe(exc: Exception) -> str:
    """One-line summary of a GenAI error (the raw ones include large JSON payloads)."""
    if isinstance(exc, errors.APIError):
        message = (exc.message or "").split("\n")[0][:160]
        return f"{exc.code} {exc.status}: {message}"
    return str(exc)[:200]


def _server_retry_delay(exc: Exception) -> float | None:
    """Seconds the API asked us to wait before retrying, if it said."""
    if not isinstance(exc, errors.APIError):
        return None
    for detail in ((exc.details or {}).get("error") or {}).get("details") or []:
        delay = str(detail.get("retryDelay", "")).rstrip("s")
        if delay:
            try:
                return float(delay)
            except ValueError:
                pass
    match = _RETRY_IN.search(exc.message or "")
    return float(match.group(1)) if match else None


async def _generate_content(**kwargs):
    """generate_content with retries for transient server errors and rate limits."""
    for delay in (*RETRY_DELAYS, None):
        try:
            return await _get_client().aio.models.generate_content(**kwargs)
        except Exception as exc:
            if delay is None or not _is_transient(exc):
                raise
            wait = min(max(delay, _server_retry_delay(exc) or 0.0), MAX_RETRY_DELAY)
            logger.warning(f"Transient GenAI error, retrying in {wait:.0f}s: {_describe(exc)}")
            await asyncio.sleep(wait)


def condense_for_extraction(text: str, max_chars: int) -> str:
    """
    Shrinks paper text to fit the extraction model's token budget.
    Drops the reference list (it names other papers, not the models/datasets used),
    then keeps the start (abstract, intro, method) and the end of the body
    (experiments, results), where models and datasets are described.
    """
    headings = list(_REFERENCES_HEADING.finditer(text))
    if headings and headings[-1].start() > len(text) // 2:
        text = text[: headings[-1].start()]
    if len(text) <= max_chars:
        return text
    head = int(max_chars * 0.6)
    tail = max_chars - head
    return f"{text[:head]}\n[...]\n{text[-tail:]}"


_client: genai.Client | None = None


def _get_client() -> genai.Client:
    """Creates the GenAI client on first use so the API can start without a key."""
    global _client
    if _client is None:
        if not settings.GEMINI_API_KEY:
            raise RuntimeError("GEMINI_API_KEY is not configured")
        _client = genai.Client(api_key=settings.GEMINI_API_KEY)
    return _client


# ---------------------------------------------------------------------------
# SCHEMA DEFINITIONS (For strict JSON extraction)
# ---------------------------------------------------------------------------

class ExtractedModel(BaseModel):
    label: str = Field(description="The name of one specific model or architecture (e.g., 'BERT-base', 'SchNet', 'Gemma 7B'), never a generic family")
    framework: Optional[str] = Field(None, description="Software framework used, if mentioned (e.g., 'PyTorch', 'JAX')")
    task: Optional[str] = Field(None, description="Machine learning task performed (e.g., 'Text Classification')")
    paramCount: Optional[str] = Field(None, description="Number of parameters, if explicitly mentioned (e.g., '340M', '7B')")

class ExtractedDataset(BaseModel):
    label: str = Field(description="The name of one specific, named dataset or benchmark (e.g., 'ImageNet', 'QM9', 'SQuAD')")
    size: Optional[str] = Field(None, description="Size or number of samples in the dataset, if mentioned (e.g., '1.2M samples', '50GB')")
    task: Optional[str] = Field(None, description="The machine learning task the dataset is primarily used for")

class PaperExtraction(BaseModel):
    models: List[ExtractedModel]
    datasets: List[ExtractedDataset]


# ---------------------------------------------------------------------------
# CORE AI FUNCTIONS
# ---------------------------------------------------------------------------
async def generate_arxiv_query(user_input: str) -> str:
    """
    Translates a natural language user query into an optimized arXiv API boolean string.
    """
    prompt = f"""
    You are an expert academic research assistant. Convert the following user query into an optimized arXiv API boolean search string.
    
    CRITICAL RULES FOR ARXIV API:
    1. NO EXACT PHRASES: Never put long phrases in quotes (e.g., avoid "handwriting detection"). Break them into individual AND keywords (e.g., all:handwriting AND all:detection).
    2. USE SYNONYMS: Use OR statements grouped in parentheses for common synonyms to avoid missing papers (e.g., (all:handwriting OR all:handwritten)).
    3. STRIP FILLER: Completely ignore conversational words like "latest", "recent", "papers", "show me", "about", "via", "using".
    4. Use exact quotes ONLY for highly specific, unique named entities like "SIMCLR" or "ResNet".
    5. Return ONLY the search string without any quotes, markdown formatting, or conversational text.
    
    Examples:
    User: "latest research papers on handwriting detection via image processing"
    Output: (all:handwriting OR all:handwritten) AND all:detection AND (all:image OR all:vision)
    
    User: "Show me recent papers about graph neural networks"
    Output: all:graph AND all:neural AND all:network
    
    User: "LLMs used for healthcare and medicine"
    Output: (all:LLM OR all:"large language model") AND (all:healthcare OR all:medicine)
    
    User: "{user_input}"
    Output:
    """
    
    try:
        response = await _generate_content(
            model=settings.GEMINI_QUERY_MODEL,
            contents=prompt
        )
        cleaned_query = (response.text or "").strip()
        if not cleaned_query:
            raise ValueError("Empty response from Gemini")
    except Exception as e:
        logger.error(f"⚠️ Error communicating with Gemini for query translation: {_describe(e)}")
        raise QueryTranslationError(str(e)) from e

    # Print the legible response to the terminal
    print(f"--- Generated arXiv Query: {cleaned_query} ---")
    return cleaned_query

def build_extraction_prompt(paper_text: str) -> str:
    return f"""
    You are an expert AI research assistant. Read the following academic paper text
    and extract the explicit Machine Learning Models and Datasets used or evaluated by the authors.

    Rules:
    - Do not guess or hallucinate. If a field like 'paramCount' or 'framework' is not stated, leave it null.
    - Normalize the 'label' (e.g., if they say "we used the PyTorch implementation of ResNet-50", label is "ResNet-50", framework is "PyTorch").
    - Only extract models/datasets directly relevant to the paper's core experiments.
    - A model must be a specific, named model or architecture: the authors' own model (by the name
      the paper gives it) or a named baseline, e.g. "SchNet", "BERT-base", "ResNet-50", "GPT-4".
    - Do NOT list generic method families or techniques, e.g. "neural networks", "graph neural networks",
      "CNNs", "transformers", "random forests", "support vector machines", "attention".
    - A dataset must be a specific, named dataset or benchmark, e.g. "QM9", "ImageNet", "ZINC 15".
      Do not list unnamed or generic data such as "molecular data" or "our dataset".
    - Include named baselines the authors compare against, not only their own model.

    PAPER TEXT:
    {paper_text}
    """


async def extract_entities(parsed_text: str) -> dict:
    """
    Passes the raw paper text to the GenAI API to extract models and datasets.
    Forces the output into a strict JSON format based on the PaperExtraction schema.
    Raises EntityExtractionError if the model call or JSON parsing fails.
    """
    logger.info("🧠 Passing text to GenAI for deep entity extraction...")
    
    prompt = build_extraction_prompt(condense_for_extraction(parsed_text, settings.PAPER_EXTRACTION_MAX_CHARS))
    
    try:
        response = await _generate_content(
            model=settings.GEMINI_EXTRACTION_MODEL,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=PaperExtraction,
                temperature=0.0 # Strict 0.0 for factual extraction
            )
        )
        
        response_text = response.text
        if response_text is None:
             raise Exception("Empty response from Gemini")
             
        # Parse the guaranteed JSON string into a Python dictionary
        extracted_data = json.loads(response_text)
        return extracted_data

    except Exception as e:
        logger.error(f"🔴 Entity Extraction failed: {_describe(e)}")
        raise EntityExtractionError(_describe(e)) from e