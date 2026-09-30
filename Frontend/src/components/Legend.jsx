import { useState } from 'react';
import { NODE_CONFIG, EDGE_CONFIG } from './graphConfig';

export default function Legend() {
  // Collapsible so the legend does not hide nodes in the lower-left corner.
  const [open, setOpen] = useState(() => typeof window === 'undefined' || window.innerWidth >= 700);

  return (
    <div style={{
      background: 'var(--bg-surface)',
      border: '1px solid var(--border-default)',
      borderRadius: 10,
      padding: open ? '12px 14px' : '8px 12px',
      minWidth: open ? 155 : 0,
      boxShadow: 'var(--shadow-md)',
    }}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls="graph-legend-body"
        onClick={() => setOpen((o) => !o)}
        className="section-label"
        style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', width: '100%', marginBottom: open ? undefined : 0 }}
      >
        Legend {open ? '▾' : '▸'}
      </button>
      {open && (
      <div id="graph-legend-body">
      <div style={{ marginBottom: 10 }}>
        <div style={{ fontSize: 9, color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: 6, textTransform: 'uppercase', fontWeight: 600 }}>
          Nodes
        </div>
        {Object.entries(NODE_CONFIG).map(([type, cfg]) => (
          <div key={type} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
            <NodeIcon type={type} color={cfg.color} size={13} />
            <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', fontWeight: 500 }}>{cfg.label}</span>
          </div>
        ))}
      </div>
      <div>
        <div style={{ fontSize: 9, color: 'var(--text-muted)', letterSpacing: '0.1em', marginBottom: 6, textTransform: 'uppercase', fontWeight: 600 }}>
          Edges
        </div>
        {Object.entries(EDGE_CONFIG).map(([type, cfg]) => (
          <div key={type} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5 }}>
            <svg width="22" height="8">
              <line x1="0" y1="4" x2="22" y2="4"
                stroke={cfg.color} strokeWidth="1.5"
                strokeDasharray={cfg.dashed ? '3,2' : '0'} />
            </svg>
            <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{cfg.label}</span>
          </div>
        ))}
      </div>
      </div>
      )}
    </div>
  );
}

export function NodeIcon({ type, color, size = 13 }) {
  const cfg = NODE_CONFIG[type] || NODE_CONFIG.paper;
  const c = color || cfg.color;
  const r = size / 2;

  if (type === 'paper') {
    return (
      <svg width={size} height={size} viewBox={`${-r} ${-r} ${size} ${size}`}>
        <circle r={r - 0.5} fill={c + '22'} stroke={c} strokeWidth="1.5" />
        <circle r={r * 0.35} fill={c} />
      </svg>
    );
  }
  if (type === 'model') {
    return (
      <svg width={size} height={size} viewBox={`${-r} ${-r} ${size} ${size}`}>
        <path d={`M0,${-(r - 0.5)} L${r - 0.5},${r - 0.5} L${-(r - 0.5)},${r - 0.5} Z`} fill={c + '22'} stroke={c} strokeWidth="1.5" />
      </svg>
    );
  }
  if (type === 'dataset') {
    return (
      <svg width={size} height={size} viewBox={`${-r} ${-r} ${size} ${size}`}>
        <path d={`M0,${-(r - 0.5)} L${r - 0.5},0 L0,${r - 0.5} L${-(r - 0.5)},0 Z`} fill={c + '22'} stroke={c} strokeWidth="1.5" />
        <circle r={r * 0.28} fill={c} />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox={`${-r} ${-r} ${size} ${size}`}>
      <rect x={-r + 0.5} y={-r + 0.5} width={size - 1} height={size - 1} rx="2" fill={c + '22'} stroke={c} strokeWidth="1.5" />
      <rect x={-r * 0.4} y={-r * 0.4} width={r * 0.8} height={r * 0.8} rx="1" fill={c} />
    </svg>
  );
}
