// Turns a search job snapshot (see services/api.js runSearch) into what the progress UI shows.

export const SEARCH_STEPS = [
  { stage: 'translating',    label: 'Understanding query' },
  { stage: 'searching',      label: 'Searching arXiv' },
  { stage: 'processing',     label: 'Reading papers' },
  { stage: 'building_graph', label: 'Building graph' },
];

const STAGE_PERCENT = { queued: 2, translating: 8, searching: 16, building_graph: 95, done: 100 };
// Share of the bar covered by the processing stage, which dominates search time.
const PROCESSING_START = 20;
const PROCESSING_SPAN = 72;

/**
 * @param {object | null} job  latest job snapshot, or null before the first response
 * @returns {{ percent: number, determinate: boolean, headline: string,
 *             steps: Array<{stage: string, label: string, state: 'done'|'active'|'pending', detail?: string}> }}
 */
export function describeProgress(job) {
  const stage = job?.stage ?? 'queued';
  const processed = job?.progress?.processed ?? 0;
  const total = job?.progress?.total ?? 0;
  const activeIndex = stage === 'done' ? SEARCH_STEPS.length : SEARCH_STEPS.findIndex((s) => s.stage === stage);

  const percent = stage === 'processing'
    ? PROCESSING_START + (total > 0 ? (PROCESSING_SPAN * processed) / total : 0)
    : STAGE_PERCENT[stage] ?? 0;

  const steps = SEARCH_STEPS.map((step, index) => ({
    ...step,
    state: index < activeIndex ? 'done' : index === activeIndex ? 'active' : 'pending',
    detail: step.stage === 'processing' && total > 0 ? `${processed}/${total}` : undefined,
  }));

  let headline = 'Starting search…';
  if (stage === 'translating') headline = 'Understanding your query…';
  else if (stage === 'searching') headline = 'Searching arXiv…';
  else if (stage === 'processing') {
    headline = total > 0 ? `Reading papers (${processed} of ${total})…` : 'No papers to read…';
  } else if (stage === 'building_graph') headline = 'Building the knowledge graph…';
  else if (stage === 'done') headline = 'Done';

  return {
    percent: Math.max(0, Math.min(100, Math.round(percent))),
    determinate: stage === 'processing' && total > 0,
    headline,
    steps,
  };
}

/** Formats a duration in milliseconds as m:ss. */
export function formatElapsed(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}
