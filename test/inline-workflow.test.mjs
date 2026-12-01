import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { useTempHome } from './helpers/temp-home.mjs';
import { expandWorkflowIncludes, WORKFLOW_PORTS } from '../src/shared/graph/inline-workflow.mjs';
import { validateGraph } from '../src/shared/graph/validate.mjs';
import { portsFnFor } from '../src/shared/graph/ports.mjs';
import { writeGraphWorkflow, assertRunnableWorkflow } from '../src/core/workflows.mjs';
import { loadAgentRegistry } from '../src/core/agent-registry.mjs';

const home = useTempHome(after, 'worca-cc-include-');

const FRAG_ID = 'wf_frag_context_result_fixture';
const COLLAB_ID = 'wf_submit_only_collab_fixture';

/** Tiny Fragment: json context → script → json result. */
function fragmentGraph() {
  return {
    version: 2,
    id: FRAG_ID,
    name: 'Fixture Fragment',
    domain: 'ticket',
    include: {
      inputs: [{ id: 'context', node: 'n_work', port: 'context' }],
      outputs: [{ id: 'result', node: 'n_work', port: 'result' }],
    },
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_work', kind: 'script', key: 'fragPass', x: 200, y: 0, config: {} },
      { id: 'n_end', kind: 'end', x: 400, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_work', port: 'context' } },
      { id: 'w2', from: { node: 'n_work', port: 'result' }, to: { node: 'n_end', port: 'result' } },
    ],
  };
}

/** Collab-shaped include: card/seed → accept|cancel|patched. */
function collabGraph() {
  return {
    version: 2,
    id: COLLAB_ID,
    name: 'Fixture Collab',
    domain: 'ticket',
    include: {
      inputs: [
        { id: 'card', node: 'n_gate', port: 'card' },
        { id: 'seed', node: 'n_router', port: 'card' },
      ],
      outputs: [
        { id: 'accept', node: 'n_outor', port: 'out' },
        { id: 'cancel', node: 'n_divert', port: 'cancel' },
        { id: 'patched', node: 'n_apply', port: 'card' },
      ],
    },
    nodes: [
      { id: 'n_gate', kind: 'script', key: 'hitlGate', x: 0, y: 0, config: {} },
      { id: 'n_router', kind: 'script', key: 'collabRouter', x: 200, y: 0, config: { awaitAll: true } },
      { id: 'n_divert', kind: 'script', key: 'collabDivert', x: 200, y: 120, config: {} },
      { id: 'n_apply', kind: 'script', key: 'pitchEdit', x: 0, y: 120, config: {} },
      { id: 'n_outor', kind: 'or', x: 400, y: 40, config: { arity: 2 } },
    ],
    wires: [
      { id: 'wc1', from: { node: 'n_gate', port: 'card' }, to: { node: 'n_router', port: 'card' } },
      { id: 'wc2', from: { node: 'n_router', port: 'accept' }, to: { node: 'n_outor', port: 'in1' } },
      { id: 'wc3', from: { node: 'n_router', port: 'cancel' }, to: { node: 'n_divert', port: 'card' } },
      { id: 'wc4', from: { node: 'n_divert', port: 'cancel' }, to: { node: 'n_outor', port: 'in2' } },
      { id: 'wc5', from: { node: 'n_divert', port: 'edit' }, to: { node: 'n_apply', port: 'card' } },
    ],
  };
}

const SCRIPTS = {
  fragPass: {
    key: 'fragPass', runtime: 'node', params: [],
    inputs: [{ id: 'context', type: 'json', required: true }],
    outputs: [{ id: 'result', type: 'json', when: 'always', filename: 'result.json' }],
  },
  ctxEmit: {
    key: 'ctxEmit', runtime: 'node', params: [],
    inputs: [{ id: 'task', type: 'md', required: true }],
    outputs: [{ id: 'context', type: 'json', when: 'always', filename: 'context.json' }],
  },
  hitlGate: {
    key: 'hitlGate', runtime: 'node', params: [],
    inputs: [{ id: 'card', type: 'json', required: true }],
    outputs: [{ id: 'card', type: 'json', when: 'always', filename: 'card.json' }],
  },
  collabRouter: {
    key: 'collabRouter', runtime: 'node', params: [],
    inputs: [{ id: 'card', type: 'json', required: true }],
    outputs: [
      { id: 'accept', type: 'json', when: 'always', filename: 'a.json' },
      { id: 'cancel', type: 'json', when: 'always', filename: 'c.json' },
    ],
  },
  collabDivert: {
    key: 'collabDivert', runtime: 'node', params: [],
    inputs: [{ id: 'card', type: 'json', required: true }],
    outputs: [
      { id: 'cancel', type: 'json', when: 'always', filename: 'x.json' },
      { id: 'edit', type: 'json', when: 'always', filename: 'e.json' },
    ],
  },
  pitchEdit: {
    key: 'pitchEdit', runtime: 'node', params: [],
    inputs: [{ id: 'card', type: 'json', required: true }],
    outputs: [{ id: 'card', type: 'json', when: 'always', filename: 'p.json' }],
  },
  cardEmit: {
    key: 'cardEmit', runtime: 'node', params: [],
    inputs: [{ id: 'task', type: 'md', required: true }],
    outputs: [{ id: 'card', type: 'json', when: 'always', filename: 'card.json' }],
  },
};

function writeFsWorkflow(graph) {
  const dir = join(home, '.worca-cc', 'workflows');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${graph.id}.json`), JSON.stringify(graph, null, 2));
}

test('WORKFLOW_PORTS exposes Fragment context/result alongside collab ports', () => {
  const inIds = WORKFLOW_PORTS.inputs.map((p) => p.id);
  const outIds = WORKFLOW_PORTS.outputs.map((p) => p.id);
  assert.ok(inIds.includes('context'), 'context input');
  assert.ok(inIds.includes('card'), 'collab card input kept');
  assert.ok(outIds.includes('result'), 'result output');
  assert.ok(outIds.includes('accept') && outIds.includes('cancel') && outIds.includes('patched'));
});

test('expandWorkflowIncludes: Fragment context → result rewires onto child boundary', async () => {
  const child = fragmentGraph();
  const host = {
    version: 2,
    id: 'wf_host_frag',
    name: 'Host',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_emit', kind: 'script', key: 'ctxEmit', x: 120, y: 0, config: {} },
      { id: 'n_inc', kind: 'workflow', key: FRAG_ID, x: 280, y: 0, config: {} },
      { id: 'n_end', kind: 'end', x: 480, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_emit', port: 'task' } },
      { id: 'w2', from: { node: 'n_emit', port: 'context' }, to: { node: 'n_inc', port: 'context' } },
      { id: 'w3', from: { node: 'n_inc', port: 'result' }, to: { node: 'n_end', port: 'result' } },
    ],
  };
  const flat = await expandWorkflowIncludes(host, {
    loadWorkflow: async (id) => (id === FRAG_ID ? child : null),
  });
  assert.equal(flat.nodes.some((n) => n.kind === 'workflow'), false, 'include host removed');
  assert.ok(flat.nodes.some((n) => n.kind === 'script' && n.key === 'fragPass'), 'child work inlined');
  const work = flat.nodes.find((n) => n.key === 'fragPass');
  assert.ok(flat.wires.some((w) => w.from.node === 'n_emit' && w.from.port === 'context'
    && w.to.node === work.id && w.to.port === 'context'));
  assert.ok(flat.wires.some((w) => w.from.node === work.id && w.from.port === 'result'
    && w.to.node === 'n_end' && w.to.port === 'result'));
});

test('expandWorkflowIncludes: collab card/seed → accept|cancel|patched still expands', async () => {
  const child = collabGraph();
  const host = {
    version: 2,
    id: 'wf_host_collab',
    name: 'Host Collab',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_emit', kind: 'script', key: 'cardEmit', x: 100, y: 0, config: {} },
      { id: 'n_inc', kind: 'workflow', key: COLLAB_ID, x: 260, y: 0, config: {} },
      { id: 'n_end', kind: 'end', x: 500, y: 0, config: {} },
      { id: 'n_fail', kind: 'end', x: 500, y: 120, config: {} },
      { id: 'n_rejoin', kind: 'end', x: 500, y: 240, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_emit', port: 'task' } },
      { id: 'w2', from: { node: 'n_emit', port: 'card' }, to: { node: 'n_inc', port: 'card' } },
      { id: 'w3', from: { node: 'n_inc', port: 'accept' }, to: { node: 'n_end', port: 'result' } },
      { id: 'w4', from: { node: 'n_inc', port: 'cancel' }, to: { node: 'n_fail', port: 'result' } },
      { id: 'w5', from: { node: 'n_inc', port: 'patched' }, to: { node: 'n_rejoin', port: 'result' } },
    ],
  };
  const flat = await expandWorkflowIncludes(host, {
    loadWorkflow: async (id) => (id === COLLAB_ID ? child : null),
  });
  assert.equal(flat.nodes.some((n) => n.kind === 'workflow'), false);
  assert.ok(flat.nodes.some((n) => n.key === 'hitlGate'));
  const gate = flat.nodes.find((n) => n.key === 'hitlGate');
  const outor = flat.nodes.find((n) => n.kind === 'or');
  const divert = flat.nodes.find((n) => n.key === 'collabDivert');
  const apply = flat.nodes.find((n) => n.key === 'pitchEdit');
  assert.ok(flat.wires.some((w) => w.to.node === gate.id && w.to.port === 'card'));
  assert.ok(flat.wires.some((w) => w.from.node === outor.id && w.to.node === 'n_end'));
  assert.ok(flat.wires.some((w) => w.from.node === divert.id && w.from.port === 'cancel' && w.to.node === 'n_fail'));
  assert.ok(flat.wires.some((w) => w.from.node === apply.id && w.from.port === 'card' && w.to.node === 'n_rejoin'));
});

test('expanded Fragment host validates and assertRunnableWorkflow is green', async () => {
  writeFsWorkflow(fragmentGraph());
  const host = {
    version: 2,
    id: 'wf_host_frag_run',
    name: 'Frag Host Runnable',
    domain: 'ticket',
    nodes: [
      { id: 'n_task', kind: 'task', x: 0, y: 0, config: {} },
      { id: 'n_emit', kind: 'script', key: 'ctxEmit', x: 120, y: 0, config: {} },
      { id: 'n_inc', kind: 'workflow', key: FRAG_ID, x: 280, y: 0, config: {} },
      { id: 'n_end', kind: 'end', x: 480, y: 0, config: {} },
    ],
    wires: [
      { id: 'w1', from: { node: 'n_task', port: 'task' }, to: { node: 'n_emit', port: 'task' } },
      { id: 'w2', from: { node: 'n_emit', port: 'context' }, to: { node: 'n_inc', port: 'context' } },
      { id: 'w3', from: { node: 'n_inc', port: 'result' }, to: { node: 'n_end', port: 'result' } },
    ],
  };
  const flat = await expandWorkflowIncludes(host, {
    loadWorkflow: async (id) => (id === FRAG_ID ? fragmentGraph() : null),
  });
  const portsFn = portsFnFor({}, SCRIPTS);
  const { ok, errors } = validateGraph(flat, portsFn);
  assert.equal(ok, true, JSON.stringify(errors));

  await writeGraphWorkflow(host);
  const live = await assertRunnableWorkflow('wf_host_frag_run', {
    registry: loadAgentRegistry(undefined, { userAgentsDir: null }),
    scripts: SCRIPTS,
  });
  assert.equal(live.id, 'wf_host_frag_run');
});
