import { useEffect, useState } from 'react';
import { describeProgress, formatElapsed } from '../utils/searchProgress';

const STEP_COLORS = {
  done:    { dot: 'var(--accent-green)', text: 'var(--text-secondary)' },
  active:  { dot: 'var(--accent-blue)',  text: 'var(--text-primary)' },
  pending: { dot: 'var(--border-strong)', text: 'var(--text-muted)' },
};

function useElapsed(startedAt) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return startedAt ? now - startedAt : 0;
}

export default function SearchProgress({ job, query, startedAt, onCancel }) {
  const { percent, determinate, headline, steps } = describeProgress(job);
  const elapsed = useElapsed(startedAt);

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        width: 'min(460px, 100%)', pointerEvents: 'auto',
        background: 'var(--bg-surface)', border: '1px solid var(--border-default)',
        borderRadius: 12, padding: '14px 16px', boxShadow: 'var(--shadow-lg)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{headline}</div>
          <div
            title={query}
            style={{
              fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2, fontFamily: 'var(--font-mono)',
              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
            }}
          >
            “{query}”
          </div>
        </div>
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', flexShrink: 0 }}>
          {formatElapsed(elapsed)}
        </span>
        <button className="btn btn-ghost" onClick={onCancel} style={{ padding: '3px 10px', fontSize: 11.5, flexShrink: 0 }}>
          Cancel
        </button>
      </div>

      <div
        role="progressbar"
        aria-label="Search progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        style={{ height: 6, borderRadius: 999, background: 'var(--bg-input)', overflow: 'hidden', margin: '12px 0 10px' }}
      >
        <div
          className={determinate ? undefined : 'progress-indeterminate'}
          style={{
            height: '100%', width: `${percent}%`, borderRadius: 999,
            background: 'linear-gradient(90deg, var(--accent-blue), var(--accent-cyan))',
            transition: 'width 0.6s ease',
          }}
        />
      </div>

      <ol style={{ display: 'flex', gap: 6, listStyle: 'none', margin: 0, padding: 0, flexWrap: 'wrap' }}>
        {steps.map((step) => {
          const colors = STEP_COLORS[step.state];
          return (
            <li
              key={step.stage}
              aria-current={step.state === 'active' ? 'step' : undefined}
              style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: colors.text, flex: '1 1 auto' }}
            >
              <span
                aria-hidden="true"
                className={step.state === 'active' ? 'animate-pulse-dot' : undefined}
                style={{ width: 7, height: 7, borderRadius: '50%', background: colors.dot, flexShrink: 0 }}
              />
              {step.state === 'done' ? '✓ ' : ''}{step.label}
              {step.detail && <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-muted)' }}>{step.detail}</span>}
            </li>
          );
        })}
      </ol>

      <p style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5, margin: '10px 0 0' }}>
        New topics read each paper's full text, which can take a few minutes. Papers already in the
        graph database are reused, so repeat searches are much faster. You can keep exploring while you wait.
      </p>
    </div>
  );
}
