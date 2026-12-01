// src/shared/graph/wire-stepper.mjs
// Include-flattened orch graphs (100+ nodes) freeze the UI when painted or when
// shoved through every WS hello/state frame. Slim on the wire; paint only on demand.

/** Node count above which clients must not auto-mount the run graph. */
export const WIRE_GRAPH_MAX_NODES = 80;

/** True when `stepper` is a v2 manifest with a graph.nodes array (possibly empty/deferred). */
export function isWireGraph(stepper) {
  return !!(stepper && stepper.version === 2 && stepper.graph && Array.isArray(stepper.graph.nodes));
}

/** Authoritative node/wire counts — prefers `graph.deferred` when the wire slimmed the arrays. */
export function graphWireCounts(stepper) {
  if (!isWireGraph(stepper)) return { nodes: 0, wires: 0 };
  const g = stepper.graph;
  const d = g.deferred;
  if (d && Number.isFinite(d.nodes)) {
    return { nodes: d.nodes, wires: Number.isFinite(d.wires) ? d.wires : 0 };
  }
  return {
    nodes: g.nodes.filter(Boolean).length,
    wires: Array.isArray(g.wires) ? g.wires.filter(Boolean).length : 0,
  };
}

export function graphNodeCount(stepper) {
  return graphWireCounts(stepper).nodes;
}

/** True when the graph is too large to auto-paint (or was slimmed for the wire). */
export function graphNeedsLazyPaint(stepper, maxNodes = WIRE_GRAPH_MAX_NODES) {
  if (!isWireGraph(stepper)) return false;
  if (stepper.graph.deferred) return true;
  return graphNodeCount(stepper) > maxNodes;
}

/**
 * Clone a stepper for WS/hello payloads: drop nodes/wires above the cap, keep
 * counts on `graph.deferred`. In-memory orch state is untouched (callers pass a
 * value; we never mutate the input's arrays in place).
 */
export function slimStepperForWire(stepper, maxNodes = WIRE_GRAPH_MAX_NODES) {
  if (!isWireGraph(stepper)) return stepper;
  const g = stepper.graph;
  if (g.deferred && g.nodes.length === 0) return stepper;
  const nodes = g.nodes.filter(Boolean).length;
  const wires = Array.isArray(g.wires) ? g.wires.filter(Boolean).length : 0;
  if (nodes <= maxNodes) return stepper;
  return {
    ...stepper,
    graph: {
      ...g,
      nodes: [],
      wires: [],
      deferred: { nodes, wires },
    },
  };
}

/** Slim `stepper` on a WS payload and on each hello `runs[]` entry. */
export function slimWsPayload(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  let out = obj;
  if (obj.stepper) {
    const s = slimStepperForWire(obj.stepper);
    if (s !== obj.stepper) out = { ...out, stepper: s };
  }
  if (Array.isArray(obj.runs)) {
    let changed = false;
    const runs = obj.runs.map((r) => {
      if (!r || !r.stepper) return r;
      const s = slimStepperForWire(r.stepper);
      if (s === r.stepper) return r;
      changed = true;
      return { ...r, stepper: s };
    });
    if (changed) out = out === obj ? { ...obj, runs } : { ...out, runs };
  }
  return out;
}
