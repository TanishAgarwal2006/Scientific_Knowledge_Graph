// Builds the visible graph from the loaded data: filters, Top-K, sorting and the
// node limit. Pure function so it can be unit tested (see graphView.test.js).
import { computeMetrics } from './graph.js';

export const DEFAULT_MAX_NODES = 100;

function degreeMapOf(edges) {
  const map = new Map();
  edges.forEach((e) => {
    map.set(e.source, (map.get(e.source) || 0) + 1);
    map.set(e.target, (map.get(e.target) || 0) + 1);
  });
  return map;
}

function matchesFilters(n, filters, q, selectedVenues, selectedFields, selectedAuthors) {
  if (filters[n.type] === false) return false;

  if (q) {
    const titleMatch    = (n.label || '').toLowerCase().includes(q);
    const titleMeta     = (n.metadata?.title || '').toLowerCase().includes(q);
    const tldrMatch     = (n.metadata?.tldr?.text || '').toLowerCase().includes(q);
    const abstractMatch = (n.metadata?.abstract || '').toLowerCase().includes(q);
    if (!titleMatch && !titleMeta && !tldrMatch && !abstractMatch) return false;
  }

  if (n.type === 'paper') {
    const year = n.metadata?.year;
    if (year != null && (year < filters.yearMin || year > filters.yearMax)) return false;

    const citations = n.metadata?.citationCount;
    if (citations != null && citations < (filters.minCitations || 0)) return false;

    if (filters.openAccess === false && n.metadata?.isOpenAccess === true) return false;
    if (filters.closedAccess === false && n.metadata?.isOpenAccess === false) return false;

    if (selectedVenues.size > 0) {
      const venue = n.metadata?.publicationVenue?.name || n.metadata?.venue;
      if (!venue || !selectedVenues.has(venue)) return false;
    }

    if (selectedFields.size > 0) {
      const fields = n.metadata?.fieldsOfStudy || [];
      if (!fields.some((f) => selectedFields.has(f))) return false;
    }

    if (selectedAuthors.size > 0) {
      const authors = (n.metadata?.authors || []).map((a) => (typeof a === 'object' ? a.name : a));
      if (!authors.some((a) => selectedAuthors.has(a))) return false;
    }
  }
  return true;
}

function sortNodes(nodes, { sortBy, sortOrder }, degreeMap) {
  return [...nodes].sort((a, b) => {
    let aVal, bVal;
    if (sortBy === 'citations') {
      aVal = a.metadata?.citationCount || 0;
      bVal = b.metadata?.citationCount || 0;
    } else if (sortBy === 'influential') {
      aVal = a.metadata?.influentialCitationCount || 0;
      bVal = b.metadata?.influentialCitationCount || 0;
    } else if (sortBy === 'year') {
      aVal = a.metadata?.year || 0;
      bVal = b.metadata?.year || 0;
    } else if (sortBy === 'degree') {
      aVal = degreeMap.get(a.id) || 0;
      bVal = degreeMap.get(b.id) || 0;
    } else if (sortBy === 'impact') {
      aVal = a.type === 'paper' ? computeMetrics(a).impactScore : 0;
      bVal = b.type === 'paper' ? computeMetrics(b).impactScore : 0;
    } else if (sortBy === 'alpha') {
      return sortOrder === 'asc'
        ? (a.label || '').localeCompare(b.label || '')
        : (b.label || '').localeCompare(a.label || '');
    } else {
      return 0;
    }
    return sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
  });
}

/**
 * Applies the node limit without losing papers: papers are kept first (in sort order),
 * then the remaining slots go to entities that connect several kept papers, then to
 * each paper's entities in turn, so one paper with many models cannot crowd out the rest.
 */
function capNodes(sorted, maxNodes, edges) {
  if (sorted.length <= maxNodes) return sorted;

  const papers = sorted.filter((n) => n.type === 'paper').slice(0, maxNodes);
  const paperIds = new Set(papers.map((p) => p.id));
  const others = sorted.filter((n) => n.type !== 'paper');
  const otherIds = new Set(others.map((n) => n.id));

  // For each entity: how many kept papers it links to, and its best position among
  // any kept paper's neighbours (for round-robin fairness across papers).
  const linkedPapers = new Map();
  const turn = new Map();
  const seenPerPaper = new Map();
  edges.forEach((e) => {
    const [paper, other] = paperIds.has(e.source) ? [e.source, e.target] : [e.target, e.source];
    if (!paperIds.has(paper) || !otherIds.has(other)) return;
    if (!linkedPapers.has(other)) linkedPapers.set(other, new Set());
    linkedPapers.get(other).add(paper);
    const position = seenPerPaper.get(paper) || 0;
    seenPerPaper.set(paper, position + 1);
    turn.set(other, Math.min(turn.get(other) ?? Infinity, position));
  });

  const order = new Map(others.map((n, i) => [n.id, i]));
  const rankedOthers = others
    .filter((n) => linkedPapers.has(n.id))
    .sort((a, b) =>
      (linkedPapers.get(b.id).size - linkedPapers.get(a.id).size) ||
      (turn.get(a.id) - turn.get(b.id)) ||
      (order.get(a.id) - order.get(b.id)));

  return [...papers, ...rankedOthers.slice(0, Math.max(maxNodes - papers.length, 0))];
}

/**
 * @returns {{ nodes: object[], edges: object[], matchingNodes: number, matchingPapers: number }}
 *   `matchingNodes`/`matchingPapers` count what passed the filters before the node limit,
 *   so the UI can say how much is hidden.
 */
export function buildGraphView(rawData, filters, topK = null) {
  const q = (filters.search || '').toLowerCase();
  const selectedVenues  = new Set(filters.venues  || []);
  const selectedFields  = new Set(filters.fields  || []);
  const selectedAuthors = new Set(filters.authors || []);

  let nodes = rawData.nodes.filter((n) => matchesFilters(n, filters, q, selectedVenues, selectedFields, selectedAuthors));

  if (topK !== null) {
    const papers = nodes
      .filter((n) => n.type === 'paper')
      .sort((a, b) => (b.metadata?.citationCount || 0) - (a.metadata?.citationCount || 0))
      .slice(0, topK);
    const paperIds = new Set(papers.map((p) => p.id));
    const nonPapers = nodes.filter((n) => n.type !== 'paper');
    nodes = [
      ...papers,
      ...nonPapers.filter((n) => rawData.edges.some(
        (e) => (e.source === n.id || e.target === n.id) && (paperIds.has(e.source) || paperIds.has(e.target)),
      )),
    ];
  }

  const matchingNodes = nodes.length;
  const matchingPapers = nodes.filter((n) => n.type === 'paper').length;
  const sorted = sortNodes(nodes, filters, degreeMapOf(rawData.edges));
  const capped = capNodes(sorted, filters.maxNodes || DEFAULT_MAX_NODES, rawData.edges);

  const visibleIds = new Set(capped.map((n) => n.id));
  const edges = rawData.edges.filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target));

  return { nodes: capped, edges, matchingNodes, matchingPapers };
}
