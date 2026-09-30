import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import Graph from '../components/Graph';
import SearchProgress from '../components/SearchProgress';
import { useGraphSearch } from '../hooks/useGraphSearch';
import SidebarFilters from '../components/SidebarFilters';
import SortingControls from '../components/SortingControls';
import NodeDetailsPanel, { NodeHoverPreview } from '../components/NodeDetailsPanel';
import Legend from '../components/Legend';
import { normalizeGraphData } from '../services/api';
import { exportCSV, getSubgraph, widenYearRange } from '../utils/graph';
import { buildGraphView } from '../utils/graphView';
import { DUMMY_DATA } from '../data/demoGraph';

const CURRENT_YEAR = new Date().getFullYear();

const DEFAULT_FILTERS = {
  search: '',
  paper: true, model: true, dataset: true, author: true,
  yearMin: 2015, yearMax: CURRENT_YEAR,
  minCitations: 0,
  openAccess: true, closedAccess: true,
  showModelEdges: true, showDatasetEdges: true, showCiteEdges: true, showAuthorEdges: true,
  venues: [], fields: [], authors: [],
  sortBy: 'citations', sortOrder: 'desc', maxNodes: 100,
};

const EXAMPLE_QUERIES = [
  'graph neural networks for drug discovery',
  'diffusion models for image generation',
  'large language models in healthcare',
];

// Side panels start open on wide screens; the choice is remembered per browser.
const PANELS_KEY = 'researchGraph.panels';

function loadPanels() {
  const wide = typeof window === 'undefined' || window.innerWidth >= 1100;
  try {
    const saved = JSON.parse(localStorage.getItem(PANELS_KEY) || 'null');
    if (saved && typeof saved.filters === 'boolean' && typeof saved.insights === 'boolean') return saved;
  } catch {
    // Storage unavailable: fall back to the screen-size default.
  }
  return { filters: wide, insights: wide };
}

function isTypingTarget(target) {
  const tag = target?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable;
}

export default function ResearchGraph({ darkMode }) {
  const [rawData, setRawData]         = useState(DUMMY_DATA);
  const [filters, setFilters]         = useState(DEFAULT_FILTERS);
  const [selectedNode, setSelectedNode] = useState(null);
  const [hoverInfo, setHoverInfo]     = useState(null);
  const [apiQuery, setApiQuery]       = useState('');
  const [notice, setNotice]           = useState('');
  const [lastSearch, setLastSearch]   = useState(null);
  const [topK, setTopK]               = useState(null);
  const [graphKey, setGraphKey]       = useState(0);
  const [bookmarks, setBookmarks]     = useState(new Set());
  const [panels, setPanels]           = useState(loadPanels);
  const [demoHintOpen, setDemoHintOpen] = useState(true);
  const searchInputRef = useRef(null);

  const applySearchResult = useCallback((result, query) => {
    const normalized = normalizeGraphData(result?.graph || result);
    const paperCount = normalized.nodes.filter((n) => n.type === 'paper').length;
    if (paperCount === 0) {
      setNotice(`No papers found for “${query}”. Try broader or different keywords.`);
      return;
    }
    setNotice('');
    setRawData(normalized);
    setSelectedNode(null);
    setTopK(null);
    setFilters((f) => widenYearRange(f, normalized.nodes));
    setLastSearch({
      query,
      arxivQuery: result?.search_query,
      papers: result?.results_found ?? paperCount,
    });
  }, []);

  const graphSearch = useGraphSearch({ onResult: applySearchResult });
  const { search, isSearching, clearError } = graphSearch;

  // A search resumed after a page reload should show its query in the search box.
  const [shownQuery, setShownQuery] = useState('');
  if (graphSearch.query && graphSearch.query !== shownQuery) {
    setShownQuery(graphSearch.query);
    if (!apiQuery) setApiQuery(graphSearch.query);
  }
  const bannerMessage = graphSearch.error || notice;
  const isDemo = rawData === DUMMY_DATA;

  const runQuery = useCallback((query) => {
    const q = query.trim();
    if (!q) return;
    setApiQuery(q);
    setNotice('');
    search(q);
  }, [search]);

  const handleApiSearch = useCallback(() => runQuery(apiQuery), [runQuery, apiQuery]);

  const dismissBanner = useCallback(() => {
    setNotice('');
    clearError();
  }, [clearError]);

  const togglePanel = useCallback((name) => {
    setPanels((prev) => {
      const next = { ...prev, [name]: !prev[name] };
      try {
        localStorage.setItem(PANELS_KEY, JSON.stringify(next));
      } catch {
        // Remembering panel state is optional.
      }
      return next;
    });
  }, []);

  // "/" focuses the search box; Escape closes the details panel.
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === '/' && !isTypingTarget(e.target)) {
        e.preventDefault();
        searchInputRef.current?.focus();
      } else if (e.key === 'Escape' && !isTypingTarget(e.target)) {
        setSelectedNode(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const graphView = useMemo(() => buildGraphView(rawData, filters, topK), [rawData, filters, topK]);
  const graphData = useMemo(() => ({ nodes: graphView.nodes, edges: graphView.edges }), [graphView]);
  const hiddenNodes = graphView.matchingNodes - graphView.nodes.length;

  const neighborIds = useMemo(() => {
    if (!selectedNode) return new Set();
    const { neighborIds } = getSubgraph(selectedNode.id, graphData.edges);
    return neighborIds;
  }, [selectedNode, graphData.edges]);

  const graphMeta = useMemo(() => ({
    paper:   graphData.nodes.filter((n) => n.type === 'paper').length,
    model:   graphData.nodes.filter((n) => n.type === 'model').length,
    dataset: graphData.nodes.filter((n) => n.type === 'dataset').length,
    author:  graphData.nodes.filter((n) => n.type === 'author').length,
    total:   graphData.nodes.length,
  }), [graphData.nodes]);

  const handleExport = useCallback(() => {
    const blob = new Blob([JSON.stringify(graphData, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'literature-graph.json'; a.click();
    URL.revokeObjectURL(url);
  }, [graphData]);

  const handleExportCSV = useCallback(() => {
    const csv = exportCSV(graphData);
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'literature-graph.csv'; a.click();
    URL.revokeObjectURL(url);
  }, [graphData]);

  const handleResetGraph = useCallback(() => {
    setRawData(DUMMY_DATA);
    setSelectedNode(null);
    setTopK(null);
    setApiQuery('');
    setLastSearch(null);
    dismissBanner();
    setGraphKey((k) => k + 1);
  }, [dismissBanner]);

  // Clears filters but keeps the current graph (search results stay loaded).
  const handleResetFilters = useCallback(() => {
    setFilters(widenYearRange(DEFAULT_FILTERS, rawData.nodes));
    setTopK(null);
  }, [rawData.nodes]);

  const handleBookmark = useCallback((nodeId) => {
    setBookmarks((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId); else next.add(nodeId);
      return next;
    });
  }, []);

  const NODE_COLORS = { paper: '#5b9df9', model: '#f59e0b', dataset: '#10b981', author: '#fb923c' };
  const overlayCard = {
    pointerEvents: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
    padding: '6px 12px', borderRadius: 999, maxWidth: '100%',
    background: 'var(--bg-surface)', border: '1px solid var(--border-default)',
    fontSize: 11.5, color: 'var(--text-secondary)', boxShadow: 'var(--shadow-md)',
  };
  const closeButton = { background: 'none', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 15, lineHeight: 1, padding: 0 };

  return (
    <div
      style={{
        display: 'flex', flexDirection: 'column',
        height: 'calc(100vh - 52px)',
        background: 'var(--bg-base)', overflow: 'hidden',
      }}
    >
      <div style={{
        display: 'flex', alignItems: 'center', gap: 10, padding: '8px 16px',
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-default)',
        flexShrink: 0,
      }}>
        <button
          className="btn btn-ghost toggle-btn"
          aria-pressed={panels.filters}
          aria-controls="filters-panel"
          aria-label="Filters"
          onClick={() => togglePanel('filters')}
          title={panels.filters ? 'Hide filters' : 'Show filters'}
          style={{ flexShrink: 0, padding: '6px 10px' }}
        >
          ☰ <span className="toolbar-label">Filters</span>
        </button>

        <form
          role="search"
          onSubmit={(e) => { e.preventDefault(); handleApiSearch(); }}
          style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, maxWidth: 560 }}
        >
          <div style={{ position: 'relative', flex: 1, minWidth: 180 }}>
            <span aria-hidden="true" style={{
              position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)',
              color: 'var(--text-muted)', fontSize: 13, pointerEvents: 'none',
            }}>⌕</span>
            <input
              ref={searchInputRef}
              type="search"
              aria-label="Search arXiv for a research topic"
              value={apiQuery}
              maxLength={500}
              onChange={(e) => setApiQuery(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Escape') e.currentTarget.blur(); }}
              placeholder="Search a research topic…"
              style={{
                width: '100%', background: 'var(--bg-input)',
                border: '1px solid var(--border-default)',
                color: 'var(--text-primary)',
                borderRadius: 8, padding: '6px 34px 6px 28px',
                fontSize: 12.5, fontFamily: 'var(--font-mono)',
                outline: 'none', transition: 'border-color 0.15s',
              }}
              onFocus={(e) => { e.target.style.borderColor = 'var(--border-focus)'; }}
              onBlur={(e) => { e.target.style.borderColor = 'var(--border-default)'; }}
            />
            {!apiQuery && (
              <kbd aria-hidden="true" title="Press / to search" style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)' }}>/</kbd>
            )}
          </div>

          <button
            type="submit"
            disabled={isSearching || !apiQuery.trim()}
            className="btn btn-primary"
            style={{ flexShrink: 0 }}
          >
            {isSearching ? (
              <>
                <span className="animate-spin-slow" style={{ display: 'inline-block', width: 12, height: 12, border: '2px solid rgba(255,255,255,0.4)', borderTopColor: '#fff', borderRadius: '50%' }} />
                Searching
              </>
            ) : 'Search'}
          </button>
        </form>

        <div className="toolbar-counts" style={{ display: 'flex', alignItems: 'center', gap: 12, marginLeft: 4 }}>
          {Object.entries(NODE_COLORS).map(([t, c]) => {
            const count = graphMeta[t];
            if (!count) return null;
            return (
              <span key={t} style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                <span style={{ width: 6, height: 6, borderRadius: '50%', background: c, flexShrink: 0, boxShadow: `0 0 5px ${c}80` }} />
                <span style={{ color: c, fontWeight: 600 }}>{count}</span> {t}s
              </span>
            );
          })}
        </div>

        {bookmarks.size > 0 && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 5,
            padding: '3px 10px', borderRadius: 6,
            background: 'var(--glow-amber)',
            border: '1px solid rgba(245,158,11,0.3)',
            fontSize: 11.5, color: 'var(--accent-amber)',
          }}>
            ☆ {bookmarks.size} bookmark{bookmarks.size !== 1 ? 's' : ''}
          </div>
        )}

        <div style={{ flex: 1 }} />

        <button
          className="btn btn-ghost toggle-btn"
          aria-pressed={panels.insights}
          aria-controls="insights-panel"
          aria-label="Insights"
          onClick={() => togglePanel('insights')}
          title={panels.insights ? 'Hide ranking & insights' : 'Show ranking & insights'}
          style={{ flexShrink: 0, padding: '6px 10px' }}
        >
          <span className="toolbar-label">Insights</span> ▤
        </button>
      </div>

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        {panels.filters && (
          <div id="filters-panel" style={{ display: 'flex', flexShrink: 0 }}>
            <SidebarFilters
              filters={filters}
              onFiltersChange={setFilters}
              graphData={rawData}
            />
          </div>
        )}

        <div style={{ flex: 1, position: 'relative', overflow: 'hidden' }} className="graph-grid">
          {graphData.nodes.length === 0 ? (
            <div style={{
              position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center', gap: 12,
              color: 'var(--text-faint)',
            }}>
              <div style={{ fontSize: 40 }}>⬡</div>
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>No nodes match the current filters</div>
              <button className="btn btn-ghost" onClick={handleResetFilters}>
                ↺ Reset Filters
              </button>
            </div>
          ) : (
            <Graph
              key={graphKey}
              graphData={graphData}
              selectedNode={selectedNode}
              onSelectNode={setSelectedNode}
              onHoverNode={setHoverInfo}
              darkMode={darkMode}
              filters={filters}
            />
          )}

          <div style={{ position: 'absolute', bottom: 14, left: 14 }}>
            <Legend />
          </div>

          <div style={{
            position: 'absolute', top: 12, left: 12, right: 12, zIndex: 20,
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
            pointerEvents: 'none',
          }}>
            {bannerMessage && (
              <div role="alert" style={{
                ...overlayCard, borderRadius: 10,
                border: `1px solid ${graphSearch.error ? 'rgba(248,113,113,0.45)' : 'var(--border-default)'}`,
                color: graphSearch.error ? 'var(--accent-red)' : 'var(--text-secondary)',
              }}>
                <span style={{ flex: '1 1 200px' }}>{bannerMessage}</span>
                {graphSearch.error && graphSearch.query && (
                  <button className="btn btn-ghost" style={{ padding: '2px 10px', fontSize: 11.5 }} onClick={() => runQuery(graphSearch.query)}>
                    ↻ Retry
                  </button>
                )}
                <button aria-label="Dismiss message" onClick={dismissBanner} style={closeButton}>×</button>
              </div>
            )}

            {isSearching && (
              <SearchProgress
                job={graphSearch.job}
                query={graphSearch.query}
                startedAt={graphSearch.startedAt}
                onCancel={graphSearch.cancel}
              />
            )}

            {!isSearching && isDemo && demoHintOpen && (
              <div style={{ ...overlayCard, borderRadius: 12, flexDirection: 'column', alignItems: 'center', padding: '10px 14px', gap: 8, position: 'relative' }}>
                <button aria-label="Hide demo hint" onClick={() => setDemoHintOpen(false)} style={{ ...closeButton, position: 'absolute', top: 6, right: 9 }}>×</button>
                <span style={{ padding: '0 14px', textAlign: 'center' }}>
                  <strong style={{ color: 'var(--text-primary)' }}>You're viewing a demo graph.</strong>{' '}
                  Search a topic to build one from arXiv papers.
                </span>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
                  {EXAMPLE_QUERIES.map((q) => (
                    <button key={q} className="chip" onClick={() => runQuery(q)}>⌕ {q}</button>
                  ))}
                </div>
              </div>
            )}

            {!isSearching && !isDemo && lastSearch && (
              <div style={overlayCard} title={lastSearch.arxivQuery ? `arXiv query: ${lastSearch.arxivQuery}` : undefined}>
                <span>
                  Results for <strong style={{ color: 'var(--text-primary)' }}>“{lastSearch.query}”</strong>
                  {' · '}{lastSearch.papers} paper{lastSearch.papers !== 1 ? 's' : ''} from arXiv
                </span>
                <button className="btn btn-ghost" style={{ padding: '2px 10px', fontSize: 11 }} onClick={handleResetGraph}>
                  Back to demo
                </button>
              </div>
            )}

            {hiddenNodes > 0 && (
              <div style={overlayCard}>
                <span>
                  Showing {graphData.nodes.length} of {graphView.matchingNodes} nodes
                  {graphView.matchingPapers > 0 && ` · all ${graphView.matchingPapers} paper${graphView.matchingPapers !== 1 ? 's' : ''} kept`}
                </span>
                <button
                  className="btn btn-ghost"
                  style={{ padding: '2px 10px', fontSize: 11 }}
                  onClick={() => setFilters((f) => ({ ...f, maxNodes: Infinity }))}
                >
                  Show all
                </button>
              </div>
            )}

            {topK !== null && (
              <div style={{ ...overlayCard, border: '1px solid rgba(245,158,11,0.35)', color: 'var(--accent-amber)' }}>
                <span>Top {topK} most cited papers</span>
                <button aria-label="Show all papers" onClick={() => setTopK(null)} style={closeButton}>×</button>
              </div>
            )}
          </div>

          {hoverInfo && <NodeHoverPreview hoverInfo={hoverInfo} />}
        </div>

        {panels.insights && (
          <div id="insights-panel" style={{ display: 'flex', flexShrink: 0 }}>
            <SortingControls
              filters={filters}
              onFiltersChange={setFilters}
              graphData={graphData}
              onExport={handleExport}
              onExportCSV={handleExportCSV}
              onTopK={setTopK}
              topK={topK}
              onResetGraph={handleResetGraph}
              bookmarkCount={bookmarks.size}
              onClearBookmarks={() => setBookmarks(new Set())}
            />
          </div>
        )}

        {selectedNode && (
          <NodeDetailsPanel
            node={selectedNode}
            neighborIds={neighborIds}
            graphData={graphData}
            onClose={() => setSelectedNode(null)}
            onSelectNode={setSelectedNode}
            onBookmark={handleBookmark}
            bookmarks={bookmarks}
            darkMode={darkMode}
          />
        )}
      </div>
    </div>
  );
}
