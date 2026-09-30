import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildGraphView } from './graphView.js';

const FILTERS = {
  search: '', paper: true, model: true, dataset: true, author: true,
  yearMin: 2000, yearMax: 2100, minCitations: 0, openAccess: true, closedAccess: true,
  venues: [], fields: [], authors: [], sortBy: 'citations', sortOrder: 'desc', maxNodes: 100,
};

// Mirrors the real search that hid papers: 10 papers without citation data, one of
// them with 87 models, the others with 12 entities each, plus one shared dataset.
function searchLikeGraph() {
  const nodes = [];
  const edges = [];
  for (let p = 0; p < 10; p += 1) {
    const paperId = `paper${p}`;
    nodes.push({ id: paperId, type: 'paper', label: paperId, metadata: { year: 2024 } });
    const count = p === 0 ? 87 : 12;
    for (let i = 0; i < count; i += 1) {
      const id = `${paperId}_model${i}`;
      nodes.push({ id, type: 'model', label: id, metadata: {} });
      edges.push({ id: `${paperId}-${id}`, source: paperId, target: id, type: 'uses_model' });
    }
    edges.push({ id: `${paperId}-shared`, source: paperId, target: 'dataset_shared', type: 'uses_dataset' });
  }
  nodes.push({ id: 'dataset_shared', type: 'dataset', label: 'QM9', metadata: {} });
  return { nodes, edges };
}

describe('buildGraphView node limit', () => {
  it('keeps every paper when there are more nodes than the limit', () => {
    const view = buildGraphView(searchLikeGraph(), FILTERS);
    assert.equal(view.nodes.length, 100);
    assert.equal(view.nodes.filter((n) => n.type === 'paper').length, 10);
    assert.equal(view.matchingNodes, 10 + 87 + 9 * 12 + 1);
    assert.equal(view.matchingPapers, 10);
  });

  it('keeps entities shared by several papers first', () => {
    const view = buildGraphView(searchLikeGraph(), FILTERS);
    assert.ok(view.nodes.some((n) => n.id === 'dataset_shared'));
  });

  it('shares the remaining slots between papers instead of filling them from one paper', () => {
    const view = buildGraphView(searchLikeGraph(), FILTERS);
    const visible = new Set(view.nodes.map((n) => n.id));
    for (let p = 0; p < 10; p += 1) {
      const kept = [...visible].filter((id) => id.startsWith(`paper${p}_`)).length;
      assert.ok(kept >= 8, `paper${p} kept only ${kept} entities`);
    }
    assert.ok(view.edges.every((e) => visible.has(e.source) && visible.has(e.target)));
  });

  it('shows everything when the limit is All (Infinity) or not reached', () => {
    const graph = searchLikeGraph();
    const all = buildGraphView(graph, { ...FILTERS, maxNodes: Infinity });
    assert.equal(all.nodes.length, graph.nodes.length);
    assert.equal(all.edges.length, graph.edges.length);
  });

  it('keeps the requested sort order among papers', () => {
    const graph = {
      nodes: [
        { id: 'low', type: 'paper', label: 'low', metadata: { citationCount: 1 } },
        { id: 'high', type: 'paper', label: 'high', metadata: { citationCount: 90 } },
        { id: 'm', type: 'model', label: 'm', metadata: {} },
      ],
      edges: [{ id: 'e', source: 'low', target: 'm', type: 'uses_model' }],
    };
    const view = buildGraphView(graph, { ...FILTERS, maxNodes: 2 });
    assert.deepEqual(view.nodes.map((n) => n.id), ['high', 'low']);
  });
});

describe('buildGraphView filters', () => {
  it('hides node types that are switched off and papers outside the year range', () => {
    const graph = {
      nodes: [
        { id: 'old', type: 'paper', label: 'old', metadata: { year: 1990 } },
        { id: 'new', type: 'paper', label: 'new', metadata: { year: 2024 } },
        { id: 'a', type: 'author', label: 'a', metadata: {} },
      ],
      edges: [],
    };
    const view = buildGraphView(graph, { ...FILTERS, author: false, yearMin: 2000 });
    assert.deepEqual(view.nodes.map((n) => n.id), ['new']);
  });

  it('lets papers without citation data pass the minimum-citations filter only when it is 0', () => {
    const graph = { nodes: [{ id: 'p', type: 'paper', label: 'p', metadata: {} }, { id: 'q', type: 'paper', label: 'q', metadata: { citationCount: 3 } }], edges: [] };
    assert.equal(buildGraphView(graph, { ...FILTERS, minCitations: 5 }).nodes.length, 1);
  });
});
