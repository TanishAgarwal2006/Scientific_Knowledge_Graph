import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { computeMetrics, exportCSV, formatMetric, getSimilarPapers, getSubgraph, widenYearRange } from './graph.js';

const CURRENT_YEAR = new Date().getFullYear();

describe('computeMetrics', () => {
  it('weights influential citations double and spreads citations over paper age', () => {
    const metrics = computeMetrics({ metadata: { citationCount: 100, influentialCitationCount: 10, year: CURRENT_YEAR - 4 } });
    assert.equal(metrics.impactScore, 120);
    assert.equal(metrics.age, 5);
    assert.equal(metrics.citationDensity, 20);
    assert.equal(metrics.hasCitationData, true);
  });

  it('flags papers without citation data instead of treating them as uncited', () => {
    assert.deepEqual(computeMetrics({}), { impactScore: 0, citationDensity: 0, recencyScore: 0, age: 1, hasCitationData: false });
  });

  it('treats a real zero citation count as data', () => {
    assert.equal(computeMetrics({ metadata: { citationCount: 0, year: CURRENT_YEAR } }).hasCitationData, true);
  });
});

describe('formatMetric', () => {
  it('shows a dash when there is no citation data, and abbreviates large values', () => {
    assert.equal(formatMetric(0, false), '—');
    assert.equal(formatMetric(0, true), '0');
    assert.equal(formatMetric(89, true), '89');
    assert.equal(formatMetric(1234, true), '1.2k');
    assert.equal(formatMetric(87000, true), '87k');
  });
});

describe('getSubgraph', () => {
  it('returns every node reachable from the start node, excluding the start', () => {
    const edges = [
      { id: 'e1', source: 'a', target: 'b' },
      { id: 'e2', source: { id: 'b' }, target: { id: 'c' } },
      { id: 'e3', source: 'x', target: 'y' },
    ];
    const { neighborIds, edgeIds } = getSubgraph('a', edges);
    assert.deepEqual([...neighborIds].sort(), ['b', 'c']);
    assert.deepEqual([...edgeIds].sort(), ['e1', 'e2']);
  });
});

describe('getSimilarPapers', () => {
  it('ranks papers by shared neighbours', () => {
    const graph = {
      nodes: [
        { id: 'p1', type: 'paper' }, { id: 'p2', type: 'paper' }, { id: 'p3', type: 'paper' },
        { id: 'm1', type: 'model' }, { id: 'd1', type: 'dataset' },
      ],
      edges: [
        { source: 'p1', target: 'm1' }, { source: 'p1', target: 'd1' },
        { source: 'p2', target: 'm1' }, { source: 'p2', target: 'd1' },
        { source: 'p3', target: 'd1' },
      ],
    };
    const similar = getSimilarPapers('p1', graph);
    assert.deepEqual(similar.map((s) => [s.node.id, s.score]), [['p2', 2], ['p3', 1]]);
  });
});

describe('exportCSV', () => {
  it('writes a header and escapes quotes in labels and venues', () => {
    const csv = exportCSV({
      nodes: [{ id: 'p1', type: 'paper', label: 'Say "hi", world', metadata: { year: 2020, venue: 'A "B" C', arxivId: '2001.1' } }],
    });
    const [header, row] = csv.split('\n');
    assert.equal(header, 'id,type,label,year,citationCount,influentialCitationCount,venue,arxivId');
    assert.equal(row, 'p1,paper,"Say ""hi"", world",2020,,,"A ""B"" C",2001.1');
  });
});

describe('widenYearRange', () => {
  const filters = { yearMin: 2015, yearMax: 2020, other: true };

  it('expands the range to include older and newer papers', () => {
    const nodes = [
      { type: 'paper', metadata: { year: 2010 } },
      { type: 'paper', metadata: { year: 2024 } },
      { type: 'model', metadata: { year: 1990 } },
    ];
    assert.deepEqual(widenYearRange(filters, nodes), { yearMin: 2010, yearMax: 2024, other: true });
  });

  it('never narrows the range and ignores papers without a year', () => {
    const nodes = [{ type: 'paper', metadata: { year: 2017 } }, { type: 'paper', metadata: {} }];
    assert.deepEqual(widenYearRange(filters, nodes), filters);
    assert.equal(widenYearRange(filters, []), filters);
  });
});
