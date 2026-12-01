// Expand keyed `workflow` include nodes into a flat graph (macro).
// No nested scheduler: parent wires to boundary ports are re-stitched onto
// the included template's include.inputs / include.outputs.
//
// Included template shape (extra field, stripped on expand):
//   include: {
//     inputs:  [{ id: 'card', node: 'n_gate', port: 'card' },
//               { id: 'seed', node: 'n_router', port: 'card' }],  // optional awaitAll cold-start
//     outputs: [{ id: 'accept', node: 'n_outor', port: 'out' },
//               { id: 'cancel', node: 'n_divert', port: 'cancel' },
//               { id: 'patched', node: 'n_apply', port: 'card' }], // ask/edit exits; parent rejoins validate
//   }
// Ask/edit must NOT loop inside the include (V11). Parent wires patched → valor/validate.
//
// Parent node config.bind: { [includeSlot]: agentOrScriptKey | string }
// Child nodes with config.includeSlot get their `key` replaced; script params
// may also be set from bind when config.includeParams lists param ids.

import { NODE_ID_RE, WIRE_ID_RE } from './constants.mjs';

const SLOT_RE = /^[a-zA-Z][A-Za-z0-9_]{0,63}$/;

function err(message, code = 'BAD_INCLUDE') {
  return Object.assign(new Error(message), { code });
}

function clone(v) {
  return structuredClone(v);
}

function prefixId(prefix, id, kind) {
  // NODE_ID_RE / WIRE_ID_RE allow only [a-z0-9] after the n_/w_ prefix — no underscores.
  const p = String(prefix || '').replace(/^n_/, '').replace(/[^a-z0-9]/gi, '').slice(0, 8) || 'inc';
  const s = String(id || '').replace(/^n_/, '').replace(/^w_?/, '').replace(/[^a-z0-9]/gi, '').slice(0, 16) || 'x';
  if (kind === 'node') {
    const raw = `n_${p}${s}`.slice(0, 34);
    return NODE_ID_RE.test(raw) ? raw : `n_${(p + s).slice(0, 32)}`;
  }
  const raw = `w_${p}${s}`.slice(0, 34);
  return WIRE_ID_RE.test(raw) ? raw : `w_${(p + s).slice(0, 32)}`;
}

function applyBind(node, bind) {
  if (!bind || typeof bind !== 'object') return node;
  const slot = node.config?.includeSlot;
  if (typeof slot === 'string' && SLOT_RE.test(slot) && bind[slot] != null && bind[slot] !== '') {
    if (node.kind === 'agent' || node.kind === 'script') {
      node = { ...node, key: String(bind[slot]) };
    }
  }
  const paramSlots = node.config?.includeParams;
  if (Array.isArray(paramSlots) && node.kind === 'script') {
    const params = { ...(node.config?.params || {}) };
    for (const pid of paramSlots) {
      if (typeof pid !== 'string' || !SLOT_RE.test(pid)) continue;
      if (bind[pid] == null || bind[pid] === '') continue;
      const v = bind[pid];
      params[pid] = typeof v === 'boolean' ? v : String(v);
    }
    node = { ...node, config: { ...node.config, params } };
  }
  // Drop include authoring keys from the flattened runtime node.
  if (node.config && (node.config.includeSlot || node.config.includeParams)) {
    const { includeSlot, includeParams, ...rest } = node.config;
    node = { ...node, config: rest };
  }
  return node;
}

function boundaryMap(include, side) {
  const list = Array.isArray(include?.[side]) ? include[side] : [];
  const out = new Map();
  for (const e of list) {
    if (!e || typeof e.id !== 'string' || typeof e.node !== 'string' || typeof e.port !== 'string') continue;
    out.set(e.id, { node: e.node, port: e.port });
  }
  return out;
}

/**
 * Expand every `kind:'workflow'` node in `graph` using `loadWorkflow(id)`.
 * @param {object} graph  { nodes, wires, ... }
 * @param {{ loadWorkflow: (id: string) => Promise<object|null>, stack?: string[] }} opts
 * @returns {Promise<object>} flat graph (include field stripped from children)
 */
export async function expandWorkflowIncludes(graph, { loadWorkflow, stack = [] } = {}) {
  if (!graph || !Array.isArray(graph.nodes)) return graph;
  if (typeof loadWorkflow !== 'function') throw err('expandWorkflowIncludes needs loadWorkflow');

  let nodes = graph.nodes.map((n) => clone(n));
  let wires = (graph.wires || []).map((w) => clone(w));
  const includes = nodes.filter((n) => n && n.kind === 'workflow');
  if (!includes.length) {
    const { include, ...rest } = graph;
    return { ...rest, nodes, wires };
  }

  for (const host of includes) {
    const key = typeof host.key === 'string' ? host.key.trim() : '';
    if (!key) throw err(`workflow node '${host.id}' has no key`);
    if (stack.includes(key)) {
      throw err(`workflow include cycle: ${[...stack, key].join(' → ')}`, 'INCLUDE_CYCLE');
    }
    const child = await loadWorkflow(key);
    if (!child || child.version !== 2) {
      throw err(`unknown or non-v2 include workflow "${key}"`, 'INCLUDE_NOT_FOUND');
    }
    const childGraph = await expandWorkflowIncludes(child, {
      loadWorkflow,
      stack: [...stack, key],
    });

    const includeMeta = child.include || childGraph.include || {};
    const inputs = boundaryMap(includeMeta, 'inputs');
    const outputs = boundaryMap(includeMeta, 'outputs');
    if (!inputs.has('card')) throw err(`include "${key}" must declare include.inputs card`, 'INCLUDE_BOUNDARY');
    if (!outputs.has('accept') || !outputs.has('cancel') || !outputs.has('patched')) {
      throw err(`include "${key}" must declare include.outputs accept, cancel, and patched`, 'INCLUDE_BOUNDARY');
    }

    const bind = host.config?.bind && typeof host.config.bind === 'object' ? host.config.bind : {};
    const idMap = new Map();
    const childNodes = [];
    for (const n of childGraph.nodes || []) {
      if (!n || n.kind === 'task' || n.kind === 'end') continue; // fragments may omit; skip if present
      const nid = prefixId(host.id, n.id, 'node');
      idMap.set(n.id, nid);
      let nn = applyBind(clone(n), bind);
      nn = { ...nn, id: nid, x: (host.x || 0) + (n.x || 0) * 0.15, y: (host.y || 0) + (n.y || 0) * 0.15 };
      childNodes.push(nn);
    }
    const childWires = [];
    for (const w of childGraph.wires || []) {
      const fromN = idMap.get(w.from?.node);
      const toN = idMap.get(w.to?.node);
      if (!fromN || !toN) continue;
      childWires.push({
        ...clone(w),
        id: prefixId(host.id, w.id, 'wire'),
        from: { node: fromN, port: w.from.port },
        to: { node: toN, port: w.to.port },
      });
    }

    const mapBound = (side, portId) => {
      const b = side === 'in' ? inputs.get(portId) : outputs.get(portId);
      if (!b) return null;
      const nid = idMap.get(b.node);
      if (!nid) throw err(`include "${key}" boundary ${portId} node '${b.node}' missing after filter`, 'INCLUDE_BOUNDARY');
      return { node: nid, port: b.port };
    };

    const inBounds = {};
    for (const id of inputs.keys()) inBounds[id] = mapBound('in', id);
    const outBounds = {};
    for (const id of outputs.keys()) outBounds[id] = mapBound('out', id);

    // Rewire parent edges that touched the host boundary ports.
    wires = wires.map((w) => {
      if (w.to?.node === host.id && inBounds[w.to.port]) {
        const b = inBounds[w.to.port];
        return { ...w, to: { node: b.node, port: b.port } };
      }
      if (w.from?.node === host.id && outBounds[w.from.port]) {
        const b = outBounds[w.from.port];
        return { ...w, from: { node: b.node, port: b.port } };
      }
      return w;
    }).filter((w) => w.from?.node !== host.id && w.to?.node !== host.id);

    nodes = nodes.filter((n) => n.id !== host.id).concat(childNodes);
    wires = wires.concat(childWires);
  }

  const { include, ...rest } = graph;
  return { ...rest, nodes, wires };
}

/** Synthetic ports for a workflow include card (pre-expand). */
export const WORKFLOW_PORTS = Object.freeze({
  inputs: Object.freeze([
    Object.freeze({ id: 'card', type: 'json', required: true }),
    Object.freeze({ id: 'seed', type: 'json', required: false }),
  ]),
  outputs: Object.freeze([
    Object.freeze({ id: 'accept', type: 'json', when: 'always' }),
    Object.freeze({ id: 'cancel', type: 'json', when: 'always' }),
    Object.freeze({ id: 'patched', type: 'json', when: 'always' }),
  ]),
});
