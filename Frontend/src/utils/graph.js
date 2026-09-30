// Graph-derived metrics and export helpers (no network access).

const CURRENT_YEAR = new Date().getFullYear();

/**
 * Citation-based paper metrics (citation counts come from Semantic Scholar):
 * - impactScore: citations + 2 × influential citations (citations where the citing
 *   paper builds substantially on this one), so influential uptake counts extra.
 * - citationDensity: citations per year since publication (fair to recent papers).
 * `hasCitationData` is false when no citation count is known; the scores are then 0
 * for sorting, but the UI shows "—" instead of a misleading zero.
 */
export function computeMetrics(node) {
  const m = node.metadata || {};
  const hasCitationData = Number.isFinite(m.citationCount);
  const citations = hasCitationData ? m.citationCount : 0;
  const influential = Number.isFinite(m.influentialCitationCount) ? m.influentialCitationCount : 0;
  const year = m.year || CURRENT_YEAR;
  const age = Math.max(CURRENT_YEAR - year + 1, 1);
  return {
    impactScore: citations + 2 * influential,
    citationDensity: Math.round(citations / age),
    recencyScore: CURRENT_YEAR - year,
    age,
    hasCitationData,
  };
}

export const METRIC_HELP = {
  impact: 'Impact = citations + 2 × influential citations (Semantic Scholar). Influential citations are ones where the citing paper builds substantially on this work.',
  density: 'Citations per year since publication, so newer papers are not penalised for having had less time to be cited.',
  missing: 'No citation data yet: Semantic Scholar did not return this paper (not indexed yet, or its rate limit was hit). Search again later to refresh.',
};

/** Formats a metric for display: "—" when there is no citation data, 1.2k for large values. */
export function formatMetric(value, hasData) {
  if (!hasData) return '—';
  if (value >= 10000) return `${Math.round(value / 1000)}k`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
  return String(value);
}

export function getSimilarPapers(paperId, graphData) {
  const myConnections = new Set(
    graphData.edges
      .filter((e) => e.source === paperId || e.target === paperId)
      .map((e) => (e.source === paperId ? e.target : e.source))
  );

  const scores = {};
  graphData.nodes
    .filter((n) => n.type === 'paper' && n.id !== paperId)
    .forEach((other) => {
      const otherConnections = new Set(
        graphData.edges
          .filter((e) => e.source === other.id || e.target === other.id)
          .map((e) => (e.source === other.id ? e.target : e.source))
      );
      const shared = [...myConnections].filter((id) => otherConnections.has(id)).length;
      if (shared > 0) scores[other.id] = shared;
    });

  return Object.entries(scores)
    .sort(([, a], [, b]) => b - a)
    .slice(0, 5)
    .map(([id, score]) => ({ node: graphData.nodes.find((n) => n.id === id), score }))
    .filter((r) => r.node);
}

export function exportCSV(graphData) {
  const rows = [['id', 'type', 'label', 'year', 'citationCount', 'influentialCitationCount', 'venue', 'arxivId']];
  graphData.nodes.forEach((n) => {
    const m = n.metadata || {};
    rows.push([
      n.id, n.type,
      `"${(n.label || '').replace(/"/g, '""')}"`,
      m.year || '',
      m.citationCount || '',
      m.influentialCitationCount || '',
      `"${(m.venue || '').replace(/"/g, '""')}"`,
      m.arxivId || '',
    ]);
  });
  return rows.map((r) => r.join(',')).join('\n');
}

function buildAdjacency(edges) {
  const adj = new Map();
  edges.forEach((e) => {
    const src = typeof e.source === 'object' ? e.source.id : e.source;
    const tgt = typeof e.target === 'object' ? e.target.id : e.target;
    if (!adj.has(src)) adj.set(src, []);
    if (!adj.has(tgt)) adj.set(tgt, []);
    adj.get(src).push({ neighborId: tgt, edgeId: e.id });
    adj.get(tgt).push({ neighborId: src, edgeId: e.id });
  });
  return adj;
}

export function getSubgraph(startId, edges) {
  const adj = buildAdjacency(edges);
  const visitedNodes = new Set([startId]);
  const visitedEdges = new Set();
  const queue = [startId];

  while (queue.length > 0) {
    const current = queue.shift();
    const neighbors = adj.get(current) || [];
    neighbors.forEach(({ neighborId, edgeId }) => {
      visitedEdges.add(edgeId);
      if (!visitedNodes.has(neighborId)) {
        visitedNodes.add(neighborId);
        queue.push(neighborId);
      }
    });
  }

  return {
    neighborIds: new Set([...visitedNodes].filter((id) => id !== startId)),
    edgeIds: visitedEdges,
  };
}

// Returns filters whose year range also covers every paper in `nodes`, so newly
// loaded results are not hidden by a narrower default range.
export function widenYearRange(filters, nodes) {
  const years = nodes
    .filter((n) => n.type === 'paper' && Number.isFinite(n.metadata?.year))
    .map((n) => n.metadata.year);
  if (years.length === 0) return filters;
  return {
    ...filters,
    yearMin: Math.min(filters.yearMin, ...years),
    yearMax: Math.max(filters.yearMax, ...years),
  };
}
