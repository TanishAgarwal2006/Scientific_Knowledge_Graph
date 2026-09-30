// Visual encoding for node and edge types, shared by the graph, legend and panels.
export const NODE_CONFIG = {
  paper:   { color: '#5b9df9', glow: '#3b82f6', radius: 16, label: 'Paper',   shape: 'circle'   },
  model:   { color: '#f59e0b', glow: '#d97706', radius: 13, label: 'Model',   shape: 'triangle'  },
  dataset: { color: '#10b981', glow: '#059669', radius: 13, label: 'Dataset', shape: 'diamond'   },
  author:  { color: '#fb923c', glow: '#ea580c', radius: 11, label: 'Author',  shape: 'square'    },
};

export const EDGE_CONFIG = {
  uses_model:   { color: '#f59e0b99', width: 1.5, label: 'Uses Model',   dashed: false },
  uses_dataset: { color: '#10b98199', width: 1.5, label: 'Uses Dataset', dashed: true  },
  cites:        { color: '#5b9df999', width: 1.2, label: 'Cites',        dashed: false },
  written_by:   { color: '#fb923c99', width: 1.2, label: 'Written By',   dashed: true  },
  connected_to: { color: '#6b728055', width: 1.0, label: 'Connected',    dashed: false },
};
