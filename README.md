# Scientific Literature Knowledge Graph

A full-stack research exploration system that:

- Accepts natural-language research queries
- Translates them to arXiv API search syntax with an LLM
- Retrieves papers from arXiv
- Extracts entities (models and datasets) from full text
- Stores/query relationships in Neo4j
- Visualizes the resulting graph interactively in React + D3

---

## 1) What the Project Does

This project builds an **interactive knowledge graph of scientific literature** centered on:

- **Paper nodes**
- **Model nodes**
- **Dataset nodes**
- **Author nodes**
- Relationships like `uses_model`, `uses_dataset`, `written_by`, and `cites`

Users search from the frontend, the backend ingests/arbitrates data + extraction + graph persistence, and the frontend renders and filters the graph in real time.

---

## 2) High-Level Architecture

```mermaid
flowchart LR
    U[User]
    FE[Frontend - React + D3]
    API[Backend API - FastAPI]
    ARXIV[arXiv API]
    AR5IV[ar5iv HTML]
    GENAI[Google GenAI Models]
    NEO4J[(Neo4j)]

    U --> FE
    FE -->|POST /search/jobs + poll GET /search/jobs/:id| API

    API --> ARXIV
    API --> AR5IV
    API --> GENAI
    API --> NEO4J

    NEO4J --> API
    API --> FE
```

---

## 3) Repository Structure (Current)

| Path | Purpose |
|---|---|
| `Backend/main.py` | FastAPI app bootstrap, lifespan, CORS, router wiring |
| `Backend/api/routes.py` | API endpoints (thin HTTP layer) |
| `Backend/services/search.py` | Search pipeline shared by `/search/` and search jobs, with progress callbacks |
| `Backend/services/semantic_scholar.py` | Citation counts, fields of study, TL;DRs and venues from Semantic Scholar (batch lookup by arXiv ID) |
| `Backend/services/search_jobs.py` | In-memory background search jobs (stage, progress, result/error) |
| `Backend/core/config.py` | Environment-driven runtime settings |
| `Backend/core/database.py` | Neo4j connect/read/write, graph shaping, metadata sanitization |
| `Backend/services/arxiv.py` | arXiv query + paper parsing + GitHub link extraction |
| `Backend/services/html_parser.py` | ar5iv HTML fetch + plain text extraction |
| `Backend/services/cloud_llm.py` | Query translation + entity extraction via Google GenAI |
| `Backend/services/process_paper.py` | Per-paper processing pipeline with timeouts |
| `Backend/worker/*` | Async queue + background worker (reuses `process_single_paper`) |
| `Backend/tests/` | Offline API/graph regression tests (external services faked) |
| `Frontend/src/pages/Landing.jsx` | Product/feature landing page |
| `Frontend/src/pages/ResearchGraph.jsx` | Main graph explorer page (active implementation) |
| `Frontend/src/components/*` | Graph rendering, filters, legend, sort controls, details panel, navbar |
| `Frontend/src/components/graphConfig.js` | Node/edge visual encoding shared by graph, legend and panels |
| `Frontend/src/services/api.js` | Backend API client (`searchGraph`), response normalization, error messages |
| `Frontend/src/utils/graph.js` | Graph metrics, similar papers, subgraph traversal, CSV export |
| `Frontend/src/data/demoGraph.js` | Demo graph shown before the first search |
| `Frontend/src/hooks/useGraphSearch.js` | Starts/polls/cancels/resumes background searches for the graph page |
| `Frontend/src/components/SearchProgress.jsx` | Live search progress card (stages, paper count, elapsed time, cancel) |
| `Frontend/src/utils/graphView.js` | Filters, Top-K, sorting and the node limit (keeps every paper, then shares slots fairly) |
| `Frontend/src/utils/searchProgress.js` | Maps a job snapshot to progress percentage, headline and step states |
| `docs/adr/0001-async-search-jobs.md` | Design decision record for background search jobs |

---

## 4) Backend Architecture

### 4.1 Backend module interaction

```mermaid
flowchart TD
    subgraph API["api/routes.py"]
        R1["search_and_graph_papers(query)"]
        R2["process_papers_with_limit(papers)"]
        R3["merge_search_metadata(graph_data, papers)"]
    end

    subgraph SVC["services"]
        L1["cloud_llm.generate_arxiv_query(user_input)"]
        A1["arxiv.search_papers(arxiv_query, max_results)"]
        P1["process_paper.process_single_paper(paper_data)"]
        H1["html_parser.fetch_and_parse_ar5iv(paper_id)"]
        L2["cloud_llm.extract_entities(parsed_text)"]
    end

    subgraph CORE["core"]
        D1["database.check_if_paper_exists(paper_id)"]
        D2["database.save_graph_to_db(paper_id, entities, metadata)"]
        D3["database.get_graph_for_papers(paper_ids)"]
    end

    EXT1["arXiv API"]
    EXT2["ar5iv HTML"]
    DB[("Neo4j")]

    R1 -->|"translate query"| L1
    R1 -->|"fetch papers"| A1
    A1 -->|"HTTP XML query"| EXT1

    R1 -->|"concurrent per-paper processing"| R2
    R2 -->|"for each paper"| P1
    P1 -->|"cache check"| D1
    P1 -->|"fetch full text"| H1
    H1 -->|"HTTP HTML fetch"| EXT2
    P1 -->|"entity extraction"| L2
    P1 -->|"persist graph entities + metadata"| D2

    D1 --> DB
    D2 --> DB
    R1 -->|"load graph slice by paper ids"| D3
    D3 --> DB
    R1 -->|"merge metadata into graph nodes"| R3
```

### 4.2 Runtime lifecycle

- `main.py` connects Neo4j on startup (`db.connect()`)
- Creates background worker tasks (`CONCURRENCY_LIMIT = 3`)
- Registers CORS for `CORS_ORIGINS` (default: Vite dev server on `localhost:5173` / `127.0.0.1:5173`)
- Registers API router
- On shutdown: cancels queue workers and running search jobs, then closes DB

### 4.3 Backend modules and responsibilities

| Module | Core responsibilities | Key interactions |
|---|---|---|
| `api/routes.py` | Endpoint definitions, query translation call, arXiv fetch, concurrent processing, graph fetch + merge metadata | Calls `cloud_llm`, `arxiv`, `process_paper`, `database` |
| `core/config.py` | Loads env vars and timeout/concurrency settings | Used across backend |
| `core/database.py` | Neo4j connect/close, cache check, metadata sanitization, graph persistence, graph read projection | Talks to Neo4j driver |
| `services/arxiv.py` | arXiv API XML parsing, metadata normalization, GitHub link extraction from paper pages | Called from `/search` |
| `services/cloud_llm.py` | LLM prompt-based arXiv query generation + JSON-schema entity extraction | Uses Google GenAI SDK |
| `services/html_parser.py` | Downloads and strips ar5iv HTML into plain text for extraction | Used in paper processing |
| `services/process_paper.py` | End-to-end single paper ingest with timeout wrappers and DB caching logic | Uses parser, LLM, DB |
| `worker/queue.py` | Shared asyncio queue | Used by test worker route/process |
| `worker/processor.py` | Continuous queue consumer for background processing | Calls `process_single_paper` |

### 4.4 Search pipeline sequence

```mermaid
sequenceDiagram
    participant UI as Frontend UI
    participant API as FastAPI /search
    participant Q as LLM Query Translator
    participant AX as arXiv API
    participant PP as process_single_paper
    participant H as ar5iv HTML parser
    participant X as LLM Entity Extractor
    participant DB as Neo4j

    UI->>API: POST /search/jobs?query=... (202 + job_id), then poll GET /search/jobs/{job_id}
    API->>Q: generate_arxiv_query(user_query)
    Q-->>API: arxiv_boolean_query
    API->>AX: search_papers(arxiv_query)
    AX-->>API: paper list

    loop per paper (bounded concurrency)
        API->>PP: process_single_paper(paper)
        PP->>DB: check_if_paper_exists
        alt not indexed
            PP->>H: fetch_and_parse_ar5iv
            H-->>PP: plain text
            PP->>X: extract_entities(text)
            X-->>PP: models/datasets
            PP->>DB: save_graph_to_db
        else indexed
            PP->>DB: metadata refresh save
        end
    end

    API->>DB: get_graph_for_papers(ids)
    DB-->>API: nodes/edges
    API-->>UI: graph payload
```

---

## 5) Backend API Endpoints

| Method | Path | Used by frontend? | Purpose | Response shape |
|---|---|---|---|---|
| `GET` | `/` | No | Health/info message | `{ "message": ... }` |
| `POST` | `/search/jobs?query=` | **Yes** | Start a background search (reuses an active job for the same query); `429` + `Retry-After` when `SEARCH_MAX_ACTIVE_JOBS` are running | `202` + job snapshot |
| `GET` | `/search/jobs/{job_id}` | **Yes** (polled every 1.5 s) | Job stage/progress, then `result` or `error`; `404` once unknown/expired | job snapshot |
| `POST` | `/search/?query=` | No (scripts) | Same pipeline, synchronous; can take minutes | `{ search_query, results_found, graph: { nodes, edges } }` |
| `POST` | `/test-translate/` | No (dev/test) | Test query translation only | `{ user_input, arxiv_query }` |
| `POST` | `/test-queue/{paper_id}` | No (dev/test) | Push paper id to background queue | `{ message }` |

### Frontend→Backend contract notes

- Frontend calls `POST {VITE_API_BASE_URL}/search/jobs?query=...` (no request body), then polls `GET /search/jobs/{job_id}` until `status` is `succeeded` or `failed`. Full contract: `docs/adr/0001-async-search-jobs.md`.
- Job snapshot: `{ job_id, query, status: queued|running|succeeded|failed, stage: queued|translating|searching|processing|building_graph|done, arxiv_query, progress: { processed, total }, created_at, updated_at, result?, error? }`. `result` has the same shape as the synchronous `/search/` response.
- `query` must contain non-whitespace text (max 500 chars), otherwise `422`.
- Upstream failures: `/search/` returns `{ "detail": "..." }` with `502` (Gemini translation or arXiv failed) or `503` (arXiv rate limit); a job reports the same as `error: { status_code, detail }`. The frontend shows `detail` to the user with a Retry button.
- A search that finds no papers succeeds with an empty graph.
- Edge `type` values come from Neo4j relationship types (`USES_MODEL` → `uses_model`, etc.). The backend response is normalized on the frontend to ensure robust node/edge typing.

---

## 6) Frontend Architecture

### 6.1 Frontend component architecture

```mermaid
flowchart TD
    A[App.jsx]
    B[Navbar]
    C[Landing Page]
    D[ResearchGraph Page]

    E[SidebarFilters]
    F[Graph - D3 Canvas]
    G[SortingControls]
    H[NodeDetailsPanel]
    I[Legend]
    J[NodeHoverPreview]
    K[services/api.js]

    A --> B
    A --> C
    A --> D

    D --> E
    D --> F
    D --> G
    D --> H
    D --> I
    D --> J
    D --> K
```

### 6.2 Active frontend flow

1. `App.jsx` sets theme and routes (`/`, `/graph`)
2. `pages/ResearchGraph.jsx` manages:
   - raw graph data
   - filters/sort/top-k/bookmarks
   - background search via `hooks/useGraphSearch.js` (progress, cancel, resume after reload, errors)
   - panel visibility, keyboard shortcuts, demo/result banners
3. `components/Graph.jsx` renders D3 force-directed graph
4. Sidebars control visibility/filter/ranking/export
5. Details panel and hover preview surface metadata and derived metrics

---

## 7) Frontend Features (Detailed)

### 7.1 Search and data-loading features

| Feature | Behavior |
|---|---|
| Backend search bar | Starts a background search job (`/search/jobs`) and polls it; `/` focuses the search box |
| Search progress | Card with stages (understanding query → searching arXiv → reading papers n/N → building graph), progress bar, elapsed time and Cancel. Cancel only stops waiting; the server finishes and caches the papers |
| Resume after reload | The running job id is kept in `sessionStorage`, so reloading the page resumes polling instead of starting a duplicate search |
| Demo data | Demo graph shown until the first successful search, with a banner and one-click example searches; failed/empty searches keep the current graph |
| Result summary | "Results for “query” · N papers" banner (hover shows the arXiv query) with a Back-to-demo button |
| Graph normalization | Sanitizes/normalizes incoming nodes/edges before rendering |
| Error handling | Dismissible banner with the backend `detail` (e.g. arXiv rate limit), backend-unavailable and timeout messages, plus Retry |
| Layout & accessibility | Filters and Insights panels can be collapsed (closed by default below 1100 px, choice remembered); legend collapses (closed by default on phones); filter toggles are keyboard-operable switches; Escape closes the details panel; reduced-motion respected |
| Year range | New results widen the year filter so papers outside the default range stay visible |

### 7.2 Filtering features (SidebarFilters)

| Filter category | Supported controls |
|---|---|
| Text search | Local graph filter over label/title/TLDR/abstract |
| Node type toggles | Paper / Model / Dataset / Author |
| Publication year | Min/max numeric + dual range sliders |
| Min citations | Slider with dynamic max and paper count indicator |
| Access type | Open-access / closed-access toggles |
| Edge visibility | `uses_model`, `uses_dataset`, `cites`, `written_by` toggles |
| Venue filter | Multi-select venue chips/list |
| Field-of-study filter | Multi-select fields |
| Author filter | Multi-select author list |
| Reset all | Restores full default filter state |

### 7.3 Ranking, scope, and actions (SortingControls)

| Feature | Options |
|---|---|
| Sort key | Citations, Influential citations, Most recent, Graph degree, Impact score, A–Z |
| Sort order | Desc / Asc |
| Node cap | 25 / 50 / 100 / 200 |
| Top-K papers mode | Top 5 / 10 / 20 / 50 (by citation) |
| Export | JSON and CSV export of current visible graph |
| Graph reset | Restores demo graph + clears transient graph UI state |
| Bookmark utilities | Bookmark count and clear-all bookmarks |
| Insight cards | Most cited, highest impact, summary metrics |

### 7.4 Graph interaction features (Graph.jsx)

| Interaction | Behavior |
|---|---|
| Zoom/pan | Mouse/touch zoom and pan over D3 canvas |
| Node drag | Reposition nodes with drag behavior |
| Hover | Live tooltip with metadata preview |
| Click | Select node and open details panel |
| Double-click | Focus/highlight connected subgraph |
| Edge visibility | Per-edge-type runtime visibility based on filters |
| Visual encoding | Distinct node shapes/colors by type + edge style by relationship |

### 7.5 Node details panel features

| Section | What it shows |
|---|---|
| Info tab | Metadata rows, TLDR, abstract expansion, links |
| Connections tab | Connected nodes with quick navigation |
| Similar papers tab | Similarity based on shared graph neighbors |
| Metrics | Impact score, citation density, open-access status |
| External links | PDF, paper URL, GitHub URL when available |
| Bookmarking | Toggle bookmarked state per node |

---

## 8) Data Model and Graph Schema

### Node types

- `paper`
- `model`
- `dataset`
- `author`

### Edge types

- `uses_model`
- `uses_dataset`
- `written_by`
- `cites`
- fallback: `connected_to`

### Graph payload contract

```json
{
  "nodes": [
    {
      "id": "...",
      "type": "paper|model|dataset|author",
      "label": "...",
      "metadata": { "...": "..." }
    }
  ],
  "edges": [
    {
      "id": "...",
      "source": "node_id",
      "target": "node_id",
      "type": "uses_model|uses_dataset|written_by|cites|connected_to"
    }
  ]
}
```

---

## 9) External Dependencies

## 9.1 Frontend dependencies (`Frontend/package.json`)

| Package | Role |
|---|---|
| `react`, `react-dom` | UI rendering |
| `d3` | Graph layout + drawing |
| `axios` | HTTP client |
| `react-router-dom` | Routing |
| `tailwindcss`, `@tailwindcss/vite` | Styling pipeline |
| `vite`, `@vitejs/plugin-react` | Build/dev tooling |
| `eslint`, `@eslint/js`, `eslint-plugin-react-hooks`, `eslint-plugin-react-refresh`, `globals` | Linting |
| `@types/react`, `@types/react-dom` | Type packages used in tooling ecosystem |

## 9.2 Backend dependencies (full pinned list)

Pinned backend dependencies are in the repository-root `requirements.txt`.

Primary runtime libraries used directly in code paths include:

- `fastapi`, `starlette`, `uvicorn`
- `neo4j` (async driver)
- `python-dotenv`
- `httpx`
- `beautifulsoup4`, `lxml`
- `pydantic`
- `google-genai` (Google GenAI client)

## 9.3 External services/APIs integrated

| Service | Usage |
|---|---|
| arXiv API (`export.arxiv.org`) | Paper search |
| ar5iv (`ar5iv.labs.arxiv.org`) | HTML full-text retrieval |
| Google GenAI | Query translation + entity extraction |
| Neo4j | Graph persistence and querying |

---

## 10) Configuration

### Backend environment variables (`Backend/.env`)

Copy `Backend/.env.example` to `Backend/.env` and fill in the values. The API starts without `GEMINI_API_KEY` or Neo4j, but searches then fail with a `502`, and nothing is stored in or read from the graph database.

| Variable | Required | Description |
|---|---|---|
| `NEO4J_URI` | Yes | Neo4j connection URI |
| `NEO4J_USERNAME` (or `NEO4J_USER`) | Optional | Defaults to `neo4j`. Newer Aura instances use the instance ID; Aura's downloaded credentials file can be pasted into `.env` as-is |
| `NEO4J_DATABASE` | Optional | Database name; defaults to the user's home database |
| `NEO4J_PASSWORD` | Yes | Neo4j password |
| `GEMINI_API_KEY` | Yes | API key for GenAI calls |
| `GEMINI_QUERY_MODEL` | Optional | Query-translation model (default `gemini-3.1-flash-lite-preview`) |
| `GEMINI_EXTRACTION_MODEL` | Optional | Entity-extraction model (default `gemini-3.1-flash-lite-preview`). `gemma-4-26b-a4b-it` is slightly more precise, but its free tier allows ~16k input tokens/minute (1–2 papers/minute) |
| `PAPER_EXTRACTION_MAX_CHARS` | Optional | Max paper text sent for extraction (default `24000` ≈ 6k tokens); the reference list is dropped first |
| `CORS_ORIGINS` | Optional | Comma-separated allowed frontend origins (default `http://localhost:5173,http://127.0.0.1:5173`) |
| `SEMANTIC_SCHOLAR_API_KEY` | Optional | Raises Semantic Scholar rate limits for citation data; works without it (anonymous access is shared and sometimes throttled) |
| `SEARCH_MAX_ACTIVE_JOBS` | Optional | Background searches allowed to run at once (default `3`) |
| `SEARCH_JOB_TTL_SECONDS` | Optional | How long finished jobs stay pollable (default `3600`) |
| `PAPER_PROCESS_CONCURRENCY` | Optional | Concurrent paper processing limit |
| `PAPER_HTML_TIMEOUT_SECONDS` | Optional | ar5iv fetch timeout |
| `PAPER_EXTRACTION_TIMEOUT_SECONDS` | Optional | LLM extraction timeout |
| `PAPER_DB_TIMEOUT_SECONDS` | Optional | DB write timeout |

### Frontend environment variables

| Variable | Required | Description |
|---|---|---|
| `VITE_API_BASE_URL` | Optional | Backend base URL (default `http://127.0.0.1:8000`); see `Frontend/.env.example` |

---

## 11) Run Instructions

### Cloning the GitHub Repository:-

```bash
git clone https://github.com/Group18SWE/Scientific_Literature_Knowledge_Graph.git
```

### Backend

```bash
cd Backend
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

uvicorn main:app --reload --host 127.0.0.1 --port 8000
```
### Note-
You need to get environmental variables like API keys into the backend for running it.
Like your Gemini API Key and Neo4j credentials. 

### Frontend

```bash
cd Frontend
npm install
npm run dev
```

Frontend default dev URL is typically `http://localhost:5173`.

### Checks

```bash
# Backend tests (no API keys, network, or Neo4j needed)
cd Backend
python -m unittest

# Frontend unit tests (Node's built-in test runner), lint, production build
# (Node 20.19+ / 22.12+ for Vite 8)
cd Frontend
npm test
npm run lint
npm run build
```

---

## 12) Implementation Notes and Current-State Caveats

- Backend includes queue/worker test endpoints (`/test-queue`, `/test-translate`) in addition to main `/search` path.
- `Backend/services/core_records.json` is a large sample/raw records artifact and not the active API response contract.
- `Backend/config.yaml` is GLM-OCR pipeline config left over from an OCR/PDF path; no code in the repository reads it (ar5iv HTML extraction is the only active path).
- `Frontend/src/components/DummyData.txt` is a reference dump of the richer Semantic Scholar-style demo schema; it is not imported by the app.
- Citation data: arXiv has no citation counts, so after each arXiv search the papers are looked up in one Semantic Scholar batch request (retried on rate limits). This fills `citationCount`, `influentialCitationCount`, `fieldsOfStudy`, `tldr` and the published venue, which are also stored on the Paper nodes. If Semantic Scholar is unavailable, the search still succeeds and the UI shows "—" for citation metrics.
- Metrics: **Impact** = citations + 2 × influential citations; **Cites/yr** = citations ÷ years since publication. The details panel compares them with the highest value among papers in the current graph.
- Node limit ("Max nodes"): every paper that passes the filters is kept first; remaining slots go to entities shared by several papers, then to each paper's entities in turn. A banner says how many nodes are hidden, with a "Show all" button (Max nodes → All).
- Entity extraction: the paper text (minus its reference list, trimmed to `PAPER_EXTRACTION_MAX_CHARS`) is sent to the extraction model. Transient GenAI errors (5xx, 429) are retried, honouring the API's `retryDelay`. If extraction still fails, the paper is saved with `entitiesExtracted = false` and is re-extracted on the next search that returns it.
- Search jobs are kept in memory: they are lost when the backend restarts and are not shared between several uvicorn worker processes, so run a single worker (the default). See `docs/adr/0001-async-search-jobs.md`.

---

## 13) Frontend-Backend Interaction Diagram

```mermaid
flowchart LR
    FEQ[Frontend query input]
    FEAPI[Frontend API helper]
    BESRCH[/POST /search/jobs + GET /search/jobs/:id/]
    PROC[process_single_paper + services]
    DB[(Neo4j)]
    FERENDER[D3 Graph Render + Filters + Panels]

    FEQ --> FEAPI --> BESRCH --> PROC --> DB
    DB --> BESRCH --> FEAPI --> FERENDER
```
### Contributors:-
## Contributors
- [Ishaan Singh](https://github.com/lordryuga)
- [Tanish Agarwal](https://github.com/tanishagarwal2006)  
- [Vishnu](https://github.com/vishnubishnoi17)  
- [Amirishetty Sai Vignesh](https://github.com/migikun474)
- [Dakshit Tanay](https://github.com/dt-hacker)
- [Gunakala Piyoosh Pranav](https://github.com/piyoosh693)  
