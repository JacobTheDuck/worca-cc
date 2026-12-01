import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  WIRE_GRAPH_MAX_NODES,
  graphNeedsLazyPaint,
  graphNodeCount,
  slimStepperForWire,
  slimWsPayload,
} from '../src/shared/graph/wire-stepper.mjs';

const big = (n) => ({
  version: 2,
  graph: {
    nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, kind: 'agent' })),
    wires: [{ id: 'w0', from: { node: 'n0' }, to: { node: 'n1' } }],
  },
});

test('slimStepperForWire leaves small graphs alone', () => {
  const s = big(10);
  assert.equal(slimStepperForWire(s), s);
  assert.equal(graphNeedsLazyPaint(s), false);
});

test('slimStepperForWire drops nodes/wires above the cap and stamps deferred counts', () => {
  const s = big(WIRE_GRAPH_MAX_NODES + 20);
  const out = slimStepperForWire(s);
  assert.notEqual(out, s);
  assert.equal(out.graph.nodes.length, 0);
  assert.equal(out.graph.wires.length, 0);
  assert.deepEqual(out.graph.deferred, { nodes: WIRE_GRAPH_MAX_NODES + 20, wires: 1 });
  assert.equal(graphNodeCount(out), WIRE_GRAPH_MAX_NODES + 20);
  assert.equal(graphNeedsLazyPaint(out), true);
  // Input untouched
  assert.equal(s.graph.nodes.length, WIRE_GRAPH_MAX_NODES + 20);
});

test('slimWsPayload slims hello runs[] and state.stepper', () => {
  const hello = slimWsPayload({ type: 'hello', runs: [{ runId: 'r1', stepper: big(100) }] });
  assert.equal(hello.runs[0].stepper.graph.nodes.length, 0);
  assert.equal(hello.runs[0].stepper.graph.deferred.nodes, 100);
  const state = slimWsPayload({ type: 'state', runId: 'r1', stepper: big(90) });
  assert.equal(state.stepper.graph.deferred.nodes, 90);
});
