#!/usr/bin/env node
/* Regression checks for the teaching model. Run: node bin/check_pipetempo.cjs
 * Expectations are derived from the manuscript's equations and physical
 * dependencies, rather than the simulator's internal execution functions. */
'use strict';
const assert = require('node:assert/strict');
const { simulate, configuration, checkpointBoundary, synchronousPhase } = require('../assets/js/pipetempo.js');
let checks = 0;
function equal(actual, expected, label) {
  assert.deepEqual(actual, expected, label);
  checks += 1;
}
function ok(value, label) {
  assert.ok(value, label);
  checks += 1;
}
const methods = ['pipetempo', 'pipedream', '2bw', 'synchronous'];
const expectedPeaks = { pipetempo: [2, 2, 2, 1], pipedream: [4, 3, 2, 1], '2bw': [2, 2, 2, 2], synchronous: [1, 1, 1, 1] };
const expectedUpdates = { pipetempo: [4, 6, 12, 12], pipedream: [12, 12, 12, 12], '2bw': [3, 3, 3, 3], synchronous: [3, 3, 3, 3] };
const traces = Object.fromEntries(methods.map(method => [method, simulate(method)]));
function event(trace, stage, kind, microbatch) {
  return trace.events.find(e => e.stage === stage && e.kind === kind && e.microbatch === microbatch);
}

for (const method of methods) {
  const trace = traces[method];
  const key = e => `${e.stage}:${e.kind}:${e.microbatch}`;
  equal(trace.events.length, 96, `${method}: all 12 forwards and backwards at all 4 stages`);
  equal(new Set(trace.events.map(key)).size, 96, `${method}: no missing or repeated operation`);
  equal(new Set(trace.events.map(e => `${e.slot}:${e.stage}`)).size, 96, `${method}: at most one operation per stage per slot`);
  equal(trace.slots, method === 'synchronous' ? 42 : 30, `${method}: complete fill, operation, and drain duration`);
  equal(trace.maxLive, expectedPeaks[method], `${method}: exact peak copy counts`);
  equal([1, 2, 3, 4].map(s => trace.events.filter(e => e.stage === s && e.update !== null).length), expectedUpdates[method], `${method}: update frequencies at matched microbatch budget`);

  for (const e of trace.events) {
    const delta = 4 - e.stage;
    const window = method === 'pipetempo' ? Math.max(1, delta) : method === 'pipedream' ? 1 : 4;
    // Independently solve the timing of the balanced schedule. Warmup forwards
    // take consecutive slots; after the first backward, operation order alternates.
    let expectedSlot;
    if (method === 'synchronous') {
      const batch = Math.floor(e.microbatch / 4);
      const index = e.microbatch % 4;
      expectedSlot = batch * 14 + (e.kind === 'B' ? 2 * index + 8 - e.stage : index <= delta ? e.stage - 1 + index : 2 * index + e.stage - 1);
    } else {
      expectedSlot = e.kind === 'B' ? 2 * e.microbatch + 8 - e.stage : e.microbatch <= delta ? e.stage - 1 + e.microbatch : 2 * e.microbatch + e.stage - 1;
    }
    equal(e.slot, expectedSlot, `${method}: physical slot of ${key(e)}`);
    const expectedRead = method === '2bw' ? Math.max(Math.floor(e.microbatch / 4) - 1, 0) : method === 'synchronous' ? Math.floor(e.microbatch / 4) : Math.floor(Math.max(e.microbatch - delta, 0) / window);
    equal(e.version, expectedRead, `${method}: manuscript read equation for ${key(e)}`);
    equal(e.update, e.kind === 'B' && (e.microbatch + 1) % window === 0 ? (e.microbatch + 1) / window : null, `${method}: only complete windows publish weights`);
    if (e.kind === 'F' && e.stage > 1) ok(event(trace, e.stage - 1, 'F', e.microbatch).slot < e.slot, `${method}: upstream activation is ready`);
    if (e.kind === 'B') {
      const forward = event(trace, e.stage, 'F', e.microbatch);
      ok(forward.slot < e.slot, `${method}: forward finishes before backward`);
      equal(e.version, forward.version, `${method}: backward reads its own stashed forward weights`);
      if (e.stage < 4) ok(event(trace, e.stage + 1, 'B', e.microbatch).slot < e.slot, `${method}: downstream gradient is ready`);
    }
  }

  for (const snapshot of trace.snapshots) {
    const boundary = snapshot.boundary;
    for (const state of snapshot.stages) {
      const stageEvents = trace.events.filter(e => e.stage === state.stage);
      const completedBackwards = stageEvents.filter(e => e.kind === 'B' && e.slot < boundary).length;
      const window = trace.windows[state.stage - 1];
      equal(state.current, Math.floor(completedBackwards / window), `${method}: current weights count completed optimizer steps`);
      equal(state.accumulation, completedBackwards % window, `${method}: incomplete gradient window persists`);
      // Reconstruct pending readers independently: a forward has finished, while
      // its matching backward has not. Group shared versions into one buffer.
      const readers = {};
      for (const f of stageEvents.filter(e => e.kind === 'F' && e.slot < boundary)) {
        if (event(trace, state.stage, 'B', f.microbatch).slot >= boundary) {
          (readers[f.version] ||= []).push(f.microbatch);
        }
      }
      equal(state.readers, readers, `${method}: precise pending microbatch reader IDs`);
      const needed = new Set([state.current, ...Object.keys(readers).map(Number)]);
      if (method === '2bw') {
        // Coordinated future reads can require an old version even in a gap
        // with no in-flight reader, notably at the output stage.
        for (const f of stageEvents.filter(e => e.kind === 'F' && e.slot >= boundary)) {
          const prescribed = Math.max(Math.floor(f.microbatch / 4) - 1, 0);
          if (prescribed <= state.current) needed.add(prescribed);
        }
      }
      equal(state.live, [...needed].sort((a, b) => a - b), `${method}: keep exactly current/pending/prescribed versions`);
      const capacity = trace.capacities[state.stage - 1];
      ok(state.live.length <= capacity, `${method}: live weight memory bound`);
      equal(new Set(state.live.map(v => v % capacity)).size, state.live.length, `${method}: physical buffer reuse cannot overwrite a live reader`);
    }
  }
  for (const state of trace.snapshots.at(-1).stages) {
    equal(state.readers, {}, `${method}: complete drain leaves no pending reader`);
    equal(state.live, [state.current], `${method}: no historical copy retained after final reader`);
  }
}

const pt = traces.pipetempo;
for (const [method, readers] of [
  ['pipedream', { 1: [4], 2: [5], 3: [6], 4: [7] }],
  ['pipetempo', { 0: [4, 5], 1: [6, 7] }]
]) {
  const trace = traces[method];
  const before = trace.snapshots[event(trace, 1, 'B', 4).slot].stages[0];
  equal(before.readers, readers, method + ': weight sharing in the article just before B4');
}
equal([1, 2, 3, 4].map(s => event(pt, s, 'F', 4).version), [0, 1, 3, 4], 'Figure 2: microbatch 4 mixed full-model read');
equal([event(pt, 1, 'F', 4).slot, event(pt, 1, 'B', 4).slot], [8, 15], 'Figure 2: physical F4 / B4 positions');
equal(pt.events.filter(e => e.stage === 1 && e.kind === 'B' && e.slot > 8 && e.slot < 15).map(e => [e.microbatch, e.slot]), [[1, 9], [2, 11], [3, 13]], 'Figure 2: exactly B1, B2, B3 intervene');
equal([1, 2, 3, 4].map(s => event(pt, s, 'B', 4).staleness), [1, 1, 1, 0], 'Figure 2: local staleness is at most one update');
const beforeB5 = [[0, 1], [1, 2], [4, 5], [5]];
const afterB5 = [[1, 2], [2, 3], [5, 6], [6]];
for (let s = 1; s <= 4; s++) {
  const b = event(pt, s, 'B', 5);
  equal(b.liveBefore, beforeB5[s - 1], 'Appendix: B5 buffers before update');
  equal(b.liveAfter, afterB5[s - 1], 'Appendix: B5 buffers after update');
  equal(b.update, Math.max(...b.liveBefore) + 1, 'Optimizer steps the latest weights, rather than overwriting the stashed read');
  equal(b.freed, [beforeB5[s - 1][0]], 'Last-reader copy is released before coincident buffer reuse');
}
for (let s = 1; s <= 4; s++) {
  const firstSelectedNew = traces['2bw'].events.find(e => e.stage === s && e.kind === 'F' && e.version === 1);
  equal([firstSelectedNew.microbatch, firstSelectedNew.slot], [8, 15 + s], '2BW: newly created version waits until prescribed window');
}
const outputB3 = event(traces['2bw'], 4, 'B', 3);
equal(traces['2bw'].snapshots[outputB3.slot + 1].stages[3].live, [0, 1], '2BW output: old copy kept for a future forward, even with no current pending readers');
equal(traces['2bw'].snapshots[outputB3.slot + 1].stages[3].readers, {}, '2BW future-read check is distinct from stashing');
for (let batch = 1; batch < 3; batch++) {
  const sync = traces.synchronous;
  const previous = sync.events.filter(e => Math.floor(e.microbatch / 4) === batch - 1);
  const following = sync.events.filter(e => Math.floor(e.microbatch / 4) === batch);
  ok(Math.max(...previous.map(e => e.slot)) < Math.min(...following.map(e => e.slot)), 'Synchronous: next batch waits until every stage drains');
}
// Multiple tutorial sections choose methods independently. Defaults preserve
// the original comparison explorer, while fixed sections expose only their own
// teaching checkpoints and start with an appropriate microbatch highlight.
equal(configuration(), { method: 'pipetempo', comparison: true, compact: false, tracked: 4, checkpoints: ['forward', 'update', 'stash', 'reuse'] }, 'Unconfigured explorer retains comparison mode');
for (const method of methods) {
  const config = configuration({ method, compact: true });
  equal(config.method, method, 'Each fixed explorer starts with its requested schedule');
  equal(config.comparison, false, 'Fixed explorer omits method switching');
  equal(config.compact, true, 'Compact explorer collapses its memory details');
  equal(config.tracked, method === 'synchronous' ? 0 : 4, 'First tutorial starts with MB0; asynchronous figures follow paper MB4');
  const other = configuration({ method: 'pipetempo' });
  config.checkpoints.push('local-only');
  ok(!other.checkpoints.includes('local-only'), 'Instance configurations have no shared mutable teaching controls');
}
assert.throws(() => configuration({ method: 'invented' }), /Unknown pipeline method/);
checks += 1;
equal(configuration({ compact: 'true' }).compact, true, 'Liquid data attributes preserve compact mode');
equal(configuration({ compact: 'false' }).compact, false, 'Liquid false string does not collapse full diagram');
const sync = traces.synchronous;
// Figure 2(a) marks each stage's own fourth backward as an update. The
// shared barrier controls admission of the next batch, not these local writes.
ok(sync.events.filter(e => e.kind === 'B').every(e => e.staleness === 0), 'Synchronous: all 48 backward passes use current weights');
for (const batch of [0, 1, 2]) {
  const boundary = 14 * (batch + 1);
  equal(sync.snapshots[boundary - 1].stages.map(s => s.current), [batch, batch + 1, batch + 1, batch + 1], 'Synchronous: downstream stages finish before stage 1');
  equal(sync.snapshots[boundary].stages.map(s => s.live), Array.from({ length: 4 }, () => [batch + 1]), 'Synchronous: every stage holds one fresh copy at the barrier');
  equal(synchronousPhase(sync, boundary).phase, batch < 2 ? 'barrier' : 'complete', 'Synchronous: the final drain finishes the 12-microbatch example');
}
equal(configuration({ method: 'synchronous' }).checkpoints, ['batch-start', 'batch-interleave', 'batch-drain', 'batch-next'], 'Synchronous lesson introduces only batch and drain checkpoints');
equal(['batch-start', 'batch-interleave', 'batch-drain', 'batch-next'].map(name => checkpointBoundary(sync, name, 0)), [1, 8, 14, 15], 'Sync checkpoints show a first forward, fully busy mixed F/B slot, completed batch barrier, and next first forward');
equal([0, 1, 4, 5, 9, 10, 13, 14, 15, 42].map(boundary => synchronousPhase(sync, boundary).phase), ['ready', 'warmup', 'warmup', 'interleaved', 'interleaved', 'drain', 'drain', 'barrier', 'warmup', 'complete'], 'Synchronous narration follows the physical fill/drain lifecycle');
// In synchronous 1F1B, downstream rows interleave before all local forwards
// finish. These explicit sequences distinguish it from the old all-F/all-B
// baseline even though both take 14 slots and update once per four gradients.
const expectedSyncOrder = [
  ['F0', 'F1', 'F2', 'F3', 'B0', 'B1', 'B2', 'B3'],
  ['F0', 'F1', 'F2', 'B0', 'F3', 'B1', 'B2', 'B3'],
  ['F0', 'F1', 'B0', 'F2', 'B1', 'F3', 'B2', 'B3'],
  ['F0', 'B0', 'F1', 'B1', 'F2', 'B2', 'F3', 'B3']
];
for (let stage = 1; stage <= 4; stage++) {
  const local = sync.events.filter(e => e.stage === stage && e.microbatch < 4);
  equal(local.map(e => `${e.kind}${e.microbatch}`), expectedSyncOrder[stage - 1], 'Synchronous: exact within-batch 1F1B sequence');
  equal(event(sync, stage, 'B', 3).slot, 14 - stage, 'Synchronous: update after own last backward');
  if (stage > 1) ok(event(sync, stage, 'B', 0).slot < event(sync, stage, 'F', 3).slot, 'Synchronous: backwards begin before all local forwards finish');
}
equal(sync.eventsBySlot[7].map(e => `${e.stage}:${e.kind}${e.microbatch}`), ['1:B0', '2:F3', '3:B1', '4:F2'], 'Synchronous interleave checkpoint shows all four stages busy in both directions');
equal(synchronousPhase(sync, 14).nextStart, 14, 'Narrated next-batch boundary matches the actual stage-1 forward');
equal(['forward', 'update', 'stash', 'reuse'].map(name => checkpointBoundary(pt, name, 4)), [9, 12, 15, 18], 'PipeTempo checkpoints retain Figure2 reads, first stage1 update, stashed read, and B5 reuse');
console.log(`PipeTempo explorer: ${checks} checks passed across all four schedules, physical dependencies, version reads, accumulation, storage lifetimes, and teaching checkpoints.`);
