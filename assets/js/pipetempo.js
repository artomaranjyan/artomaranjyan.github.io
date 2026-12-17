/* PipeTempo's teaching explorer. No dependencies; model functions also run in Node.
 * Physical operations, read rules and reclamation follow iclr27/rebuttal/scripts/
 * generate_pipeline_figure.py and generate_schedule_comparison.py. */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PipeTempoExplorer = api;
  if (typeof document !== "undefined") {
    var boot = function () {
      document.querySelectorAll("[data-pipetempo-explorer]").forEach(api.mount);
    };
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  }
})(typeof window !== "undefined" ? window : null, function () {
  "use strict";

  var METHODS = {
    pipetempo: "PipeTempo",
    pipedream: "PipeDream",
    "2bw": "PipeDream-2BW",
    synchronous: "Synchronous 1F1B"
  };
  var SCHEDULE_SUMMARIES = {
    pipetempo: "Later stages update more often. Each stage keeps at most two weight versions, and gradients are at most one local update old.",
    pipedream: "Each stage updates after every backward pass. Stage 1 stores up to four weight versions and can use gradients that are three updates old.",
    "2bw": "Each stage accumulates gradients over four microbatches. It stores at most two weight versions, and gradients are at most one local update old."
  };

  function operationOrder(delay, count) {
    var warmup = Math.min(delay + 1, count);
    var order = [];
    var t;
    for (t = 0; t < warmup; t += 1) order.push({ kind: "F", microbatch: t });
    var next = warmup;
    for (t = 0; t < count; t += 1) {
      order.push({ kind: "B", microbatch: t });
      if (next < count) order.push({ kind: "F", microbatch: next++ });
    }
    return order;
  }

  function physicalEvents(stages, count) {
    var orders = [];
    var cursors = [];
    var completed = new Map();
    var result = [];
    var remaining = 2 * stages * count;
    var slot = 0;
    for (var s = 1; s <= stages; s += 1) {
      orders.push(operationOrder(stages - s, count));
      cursors.push(0);
    }
    var key = function (kind, stage, t) { return kind + ":" + stage + ":" + t; };
    while (remaining > 0) {
      var ready = [];
      for (s = 1; s <= stages; s += 1) {
        var op = orders[s - 1][cursors[s - 1]];
        if (!op) continue;
        var dependencies = [];
        if (op.kind === "F" && s > 1) dependencies.push(key("F", s - 1, op.microbatch));
        if (op.kind === "B") {
          dependencies.push(key("F", s, op.microbatch));
          if (s < stages) dependencies.push(key("B", s + 1, op.microbatch));
        }
        if (dependencies.every(function (dep) { return completed.has(dep) && completed.get(dep) < slot; })) {
          ready.push({ slot: slot, stage: s, kind: op.kind, microbatch: op.microbatch });
        }
      }
      if (!ready.length) throw new Error("Pipeline dependency scheduler deadlocked");
      ready.forEach(function (e) {
        result.push(e);
        completed.set(key(e.kind, e.stage, e.microbatch), slot);
        cursors[e.stage - 1] += 1;
        remaining -= 1;
      });
      slot += 1;
    }
    return result;
  }

  function synchronousEvents(stages, count, windowSize) {
    var events = [];
    var offset = 0;
    for (var start = 0; start < count; start += windowSize) {
      var batchCount = Math.min(windowSize, count - start);
      // Use the same ordered 1F1B operation schedule as the asynchronous
      // methods, then drain completely before admitting the next batch.
      var batch = physicalEvents(stages, batchCount);
      batch.forEach(function (e) {
        events.push({ slot: offset + e.slot, stage: e.stage, kind: e.kind, microbatch: start + e.microbatch });
      });
      offset += batch[batch.length - 1].slot + 1;
    }
    return events;
  }

  function simulate(method, options) {
    options = options || {};
    if (!METHODS[method]) throw new Error("Unknown pipeline method: " + method);
    var stages = options.stages || 4;
    var count = options.microbatches || 12;
    var commonWindow = stages;
    var windows = [];
    var states = [];
    var stashed = new Map();
    var events = method === "synchronous" ? synchronousEvents(stages, count, commonWindow) : physicalEvents(stages, count);
    var slots = events[events.length - 1].slot + 1;
    var eventsBySlot = Array.from({ length: slots }, function () { return []; });
    events.forEach(function (e) { eventsBySlot[e.slot].push(e); });
    for (var s = 1; s <= stages; s += 1) {
      var m = method === "pipetempo" ? Math.max(1, stages - s) : method === "pipedream" ? 1 : commonWindow;
      windows.push(m);
      states.push({ stage: s, current: 0, backwardCount: 0, forwardCount: 0, pending: new Map(), live: new Set([0]), future: new Set(), maxLive: 1, lastEvent: null });
    }
    function futureReads(state) {
      var future = new Set();
      if (method === "2bw") {
        for (var t = state.forwardCount; t < count; t += 1) {
          var version = Math.max(Math.floor(t / commonWindow) - 1, 0);
          if (version <= state.current) future.add(version);
        }
      }
      return future;
    }
    function snapshot(boundary) {
      return {
        boundary: boundary,
        stages: states.map(function (state, i) {
          var readers = {};
          state.pending.forEach(function (values, version) { if (values.size) readers[version] = Array.from(values).sort(function (a, b) { return a - b; }); });
          return {
            stage: state.stage, current: state.current, backwardCount: state.backwardCount,
            live: Array.from(state.live).sort(function (a, b) { return a - b; }),
            future: Array.from(state.future), readers: readers, maxLive: state.maxLive,
            accumulation: state.backwardCount % windows[i], lastEvent: state.lastEvent
          };
        })
      };
    }
    states.forEach(function (state) { state.future = futureReads(state); });
    var snapshots = [snapshot(0)];
    eventsBySlot.forEach(function (slotEvents, slot) {
      slotEvents.forEach(function (e) {
        var state = states[e.stage - 1];
        var m = windows[e.stage - 1];
        e.currentBefore = state.current;
        e.liveBefore = Array.from(state.live).sort(function (a, b) { return a - b; });
        e.period = m;
        e.update = null;
        e.fill = null;
        if (e.kind === "F") {
          e.version = method === "2bw" ? Math.max(Math.floor(e.microbatch / commonWindow) - 1, 0) : state.current;
          if (!state.live.has(e.version)) throw new Error("A forward selected a reclaimed weight version");
          stashed.set(e.stage + ":" + e.microbatch, e.version);
          if (!state.pending.has(e.version)) state.pending.set(e.version, new Set());
          state.pending.get(e.version).add(e.microbatch);
          state.forwardCount += 1;
        } else {
          if (e.microbatch !== state.backwardCount) throw new Error("Backwards must remain ordered");
          e.version = stashed.get(e.stage + ":" + e.microbatch);
          state.pending.get(e.version).delete(e.microbatch);
          e.staleness = state.current - e.version;
          state.backwardCount += 1;
          e.fill = (state.backwardCount - 1) % m + 1;
          if (state.backwardCount % m === 0 || (method === "synchronous" && e.microbatch === count - 1)) {
            state.current += 1;
            e.update = state.current;
          }
        }
        state.future = futureReads(state);
        // Release final backward references BEFORE writing a coincident update.
        // 2BW also retains weights prescribed for a future forward window.
        var needed = new Set([state.current]);
        state.pending.forEach(function (readers, version) { if (readers.size) needed.add(version); });
        state.future.forEach(function (version) { needed.add(version); });
        e.freed = Array.from(state.live).filter(function (version) { return !needed.has(version); });
        state.live = needed;
        state.maxLive = Math.max(state.maxLive, needed.size);
        e.liveAfter = Array.from(needed).sort(function (a, b) { return a - b; });
        state.lastEvent = e;
      });
      snapshots.push(snapshot(slot + 1));
    });
    var capacities = states.map(function (state, i) {
      if (method === "synchronous") return 1;
      if (method === "2bw") return 2;
      return 1 + Math.ceil((stages - i - 1) / windows[i]);
    });
    return { method: method, stages: stages, count: count, windows: windows, capacities: capacities, events: events, eventsBySlot: eventsBySlot, slots: slots, snapshots: snapshots, maxLive: states.map(function (state) { return state.maxLive; }) };
  }

  var instances = [];
  var activePresentation = null;
  var instanceSerial = 0;

  function configuration(input) {
    input = input || {};
    var requested = input.method || "";
    if (requested && !METHODS[requested]) throw new Error("Unknown pipeline method: " + requested);
    var method = requested || "pipetempo";
    return {
      method: method,
      comparison: !requested,
      compact: input.compact === true || input.compact === "true",
      tracked: method === "synchronous" ? 0 : 4,
      checkpoints: method === "synchronous" ? ["batch-start", "batch-interleave", "batch-drain", "batch-next"] : ["forward", "update", "stash", "reuse"]
    };
  }

  function checkpointBoundary(trace, name, tracked) {
    var event;
    if (name.indexOf("batch-") === 0) {
      var batchLength = 2 * trace.windows[0] + 2 * trace.stages - 2;
      if (name === "batch-interleave") {
        var mixed = trace.eventsBySlot.findIndex(function (events, slot) {
          return slot < batchLength && events.length === trace.stages && events.some(function (e) { return e.kind === "F"; }) && events.some(function (e) { return e.kind === "B"; });
        });
        return mixed >= 0 ? mixed + 1 : 1;
      }
      return name === "batch-start" ? 1 : name === "batch-drain" ? batchLength : batchLength + 1;
    }
    if (name === "forward") event = trace.events.find(function (e) { return e.stage === 1 && e.kind === "F" && e.microbatch === tracked; });
    else if (name === "update") event = trace.events.find(function (e) { return e.stage === 1 && e.update !== null; });
    else if (name === "stash") {
      event = trace.events.find(function (e) { return e.stage === 1 && e.kind === "B" && e.microbatch === tracked; });
      return event.slot;
    } else {
      event = trace.events.find(function (e) { return e.stage === 1 && e.update !== null && e.freed.length && e.update > 1; });
      if (!event) event = trace.events.find(function (e) { return e.stage === 1 && e.update !== null; });
    }
    return event.slot + 1;
  }

  function synchronousPhase(trace, boundary) {
    var batchLength = 2 * trace.windows[0] + 2 * trace.stages - 2;
    var batch = Math.max(0, Math.floor((boundary - 1) / batchLength));
    var events = trace.events.filter(function (e) { return Math.floor(e.microbatch / trace.windows[0]) === batch; });
    var firstBackward = Math.min.apply(null, events.filter(function (e) { return e.kind === "B"; }).map(function (e) { return e.slot; }));
    var lastForward = Math.max.apply(null, events.filter(function (e) { return e.kind === "F"; }).map(function (e) { return e.slot; }));
    var phase = boundary === 0 ? "ready" : boundary === trace.slots ? "complete" : boundary % batchLength === 0 ? "barrier" : boundary <= firstBackward ? "warmup" : boundary <= lastForward ? "interleaved" : "drain";
    return { phase: phase, batch: batch, nextStart: (batch + 1) * batchLength };
  }

  function mount(element) {
    if (element.dataset.ptMounted) return;
    element.dataset.ptMounted = "true";
    var config = configuration({ method: element.dataset.ptMethod });
    var instanceId = element.id;
    if (!instanceId || document.getElementById(instanceId) !== element) {
      do { instanceId = "pipetempo-explorer-" + (++instanceSerial); } while (document.getElementById(instanceId));
      element.id = instanceId;
    }
    var find = function (selector) { return element.querySelector(selector); };
    var time = find('[data-pt-control="time"]');
    var methodSelect = find('[data-pt-control="method"]');
    var timeOutput = find('[data-pt-output="time"]');
    var narration = find('[data-pt-output="narration"]');
    var status = find('[data-pt-output="status"]');
    var timeline = find("[data-pt-timeline]");
    var timelineWrap = find(".pt-timeline-wrap");
    var panels = find("[data-pt-stages]");
    var playButton = find('[data-pt-action="play"]');
    var presentButton = find('[data-pt-action="present"]');
    var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    var method = methodSelect ? methodSelect.value : config.method;
    var trace = simulate(method, !methodSelect && method === "synchronous" ? { microbatches: 4 } : {});
    var boundary = 0;
    var playing = !reduceMotion.matches;
    var visible = false;
    var timer;
    var present = false;
    var previousFocus;
    var controller;
    var tiles;
    var bufferRows = [];
    var hoveredBackward;
    var selectedBackward;
    var exampleStart;

    find("[data-pt-title]").id = instanceId + "-title";
    element.setAttribute("aria-labelledby", instanceId + "-title");
    time.id = instanceId + "-time";
    find("[data-pt-time-label]").htmlFor = time.id;
    timeOutput.setAttribute("for", time.id);

    function updatePlayback() {
      window.clearTimeout(timer);
      playButton.textContent = playing ? "Pause" : "Play";
      if (!playing || !visible || document.hidden || (activePresentation && activePresentation.element !== element)) return;
      timer = window.setTimeout(function () {
        seek(boundary === trace.slots ? 0 : boundary + 1);
        updatePlayback();
      }, boundary === trace.slots ? 1650 : 525);
    }

    function buildTimeline() {
      timeline.style.setProperty("--pt-slots", trace.slots);
      find("[data-pt-accum-label]").textContent = method === "synchronous"
        ? "Full bar = local update · Vertical line = batch complete"
        : "Gradient accumulation (full bar = update)";
      var lookup = new Map();
      var batchEnds = new Set();
      trace.events.forEach(function (e) {
        lookup.set(e.stage + ":" + e.slot, e);
        // Stage 1 finishes the last backward of each synchronous batch.
        if (method === "synchronous" && e.stage === 1 && e.update !== null) batchEnds.add(e.slot);
      });
      function stepClass(slot) { return batchEnds.has(slot) ? " pt-sync-step" : ""; }
      var html = '<div class="pt-corner">Slot →</div>';
      for (var slot = 0; slot < trace.slots; slot += 1) html += '<div class="pt-tick' + stepClass(slot) + '" data-slot="' + slot + '">' + (slot + 1) + '</div>';
      for (var s = 1; s <= trace.stages; s += 1) {
        html += '<div class="pt-row-label"><strong>Stage ' + s + '</strong><span>' + trace.windows[s - 1] + ' per update</span></div>';
        for (slot = 0; slot < trace.slots; slot += 1) {
          var e = lookup.get(s + ":" + slot);
          if (!e) {
            html += '<div class="pt-slot' + stepClass(slot) + '" data-slot="' + slot + '" aria-hidden="true"></div>';
          } else {
            var label = 'Stage ' + s + ', slot ' + (slot + 1) + '. ' + (e.kind === "F" ? "Forward" : "Backward") + ' pass for microbatch ' + e.microbatch + ' uses weight version ' + e.version + '.';
            if (e.kind === "B") {
              label += ' Local staleness is ' + e.staleness + ' update' + (e.staleness === 1 ? '' : 's') + '. Accumulated ' + e.fill + ' of ' + e.period + ' gradients.';
            }
            if (e.update !== null) label += ' The optimizer updates the weights to version ' + e.update + '.';
            if (batchEnds.has(slot)) label += ' Batch complete.';
            html += '<button type="button" tabindex="-1" class="pt-event ' + (e.kind === "F" ? "pt-forward" : "pt-backward") + stepClass(slot) + '" data-stage="' + s + '" data-slot="' + slot + '" aria-label="' + label + '"';
            if (!panels || e.kind === "F") html += ' title="' + label + '"';
            html += '>';
            html += '<span>' + e.kind + '<sup>' + e.microbatch + '</sup></span>';
            if (e.kind === "B") {
              html += '<span class="pt-accum' + (e.update !== null ? ' pt-accum-complete' : '') + '" aria-hidden="true">';
              html += '<i class="pt-accum-segment pt-accum-filled"></i>'.repeat(e.fill);
              html += '<i class="pt-accum-segment"></i>'.repeat(e.period - e.fill);
              html += '</span>';
            }
            html += '</button>';
          }
        }
      }
      timeline.innerHTML = html;
      tiles = Array.from(timeline.querySelectorAll("[data-slot]"));
      time.max = trace.slots;
      timelineWrap.setAttribute("aria-label", METHODS[method] + " timeline. Use arrow keys to move one slot, Home to start, or End to finish.");
      if (panels) {
        panels.innerHTML = trace.capacities.map(function (capacity, i) {
          return '<div class="pt-buffer-row"><h5>Stage ' + (i + 1) + '</h5><div class="pt-buffer-cells">' + '<span class="pt-buffer-cell"></span>'.repeat(capacity) + '</div></div>';
        }).join("");
        bufferRows = Array.from(panels.querySelectorAll(".pt-buffer-row"), function (row) { return Array.from(row.querySelectorAll(".pt-buffer-cell")); });
      }
    }

    function renderMemory() {
      if (!panels) return;
      trace.snapshots[boundary].stages.forEach(function (state, index) {
        var cells = bufferRows[index];
        var event = state.lastEvent;
        cells.forEach(function (cell, i) {
          var version = state.live.find(function (v) { return v % cells.length === i; });
          var latest = version === state.current;
          var reuse = version !== undefined && event && event.slot === boundary - 1 && event.update === version && event.freed.some(function (v) { return v % cells.length === i; });
          var name = version === undefined ? "Empty buffer" : "Version " + version + (latest ? ", current weights" : ", stashed weights");
          var value = version === undefined ? "–" : "v" + version;
          if (cell.textContent !== value) cell.textContent = value;
          cell.classList.toggle("pt-filled", version !== undefined);
          cell.classList.toggle("pt-latest", latest);
          cell.classList.toggle("pt-reused", !!reuse);
          cell.title = reuse ? name + " in a reused buffer" : name;
          cell.setAttribute("aria-label", cell.title);
        });
      });
    }

    function renderNarration() {
      var backward = hoveredBackward || selectedBackward;
      if (panels && (method !== "synchronous" || backward)) {
        var text = SCHEDULE_SUMMARIES[method];
        if (backward) {
          var age = backward.staleness + (backward.staleness === 1 ? " local update" : " local updates");
          if (exampleStart !== undefined && backward === selectedBackward) {
            text = METHODS[method] + " · Stage 1 has made " + age + " since the outlined forward pass. The next backward pass needs v" + backward.version + ". The current weights are v" + backward.currentBefore + ".";
          } else {
            text = "Stage " + backward.stage + " · Slot " + (backward.slot + 1) + " · Local staleness is " + age + ". The backward pass uses v" + backward.version + ". The current weights are v" + backward.currentBefore + ".";
          }
        }
        if (narration.textContent !== text) narration.textContent = text;
        return;
      }
      var phase = synchronousPhase(trace, boundary).phase;
      narration.textContent = {
        ready: "Each batch contains four microbatches. The next batch waits until every stage has updated.",
        warmup: "The pipeline fills. Each stage uses one weight version for all four microbatches in this batch.",
        interleaved: "Stages alternate one forward and one backward pass (1F1B), accumulating four gradients per update.",
        drain: "Each stage updates as it finishes its fourth backward pass. The next batch waits for Stage 1.",
        barrier: "All four stages have updated. The next batch can now enter the pipeline.",
        complete: "The last batch has drained. Each stage updated once per batch, with zero local staleness."
      }[phase];
    }

    function backwardAt(stage, slot) {
      return trace.eventsBySlot[slot].find(function (e) { return e.stage === stage && e.kind === "B"; });
    }

    function inspectHoveredCell(event) {
      if (event.pointerType === "touch") return;
      var cell = event.target.closest(".pt-event.pt-backward");
      if (!cell || cell.contains(event.relatedTarget)) return;
      hoveredBackward = event.type === "pointerover" ? backwardAt(Number(cell.dataset.stage), Number(cell.dataset.slot)) : null;
      renderNarration();
    }

    function scrollToSlot(active) {
      if (exampleStart !== undefined) {
        var slots = selectedBackward.slot - exampleStart + 1;
        var available = timelineWrap.clientWidth - timeline.children[0].offsetWidth - 10;
        timeline.style.setProperty("--pt-example-width", Math.max(19, Math.floor(available / slots) - 3) + "px");
        var tickStart = timeline.children[exampleStart + 1].getBoundingClientRect().left;
        timelineWrap.scrollLeft += tickStart - timeline.children[0].getBoundingClientRect().right - 3;
        return;
      }
      var tick = timeline.children[active + 1];
      if (!tick || active < 0) { timelineWrap.scrollLeft = 0; return; }
      var x = tick.getBoundingClientRect().left - timelineWrap.getBoundingClientRect().left + timelineWrap.scrollLeft;
      var left = timeline.children[0].offsetWidth;
      var width = timelineWrap.clientWidth;
      if (x < timelineWrap.scrollLeft + left || x + tick.offsetWidth > timelineWrap.scrollLeft + width) {
        timelineWrap.scrollLeft = Math.max(0, x - left - Math.max(0, (width - left) / 2 - tick.offsetWidth / 2));
      }
    }

    function seek(value, manual) {
      boundary = Math.max(0, Math.min(trace.slots, Number(value)));
      var active = boundary - 1;
      time.value = boundary;
      timeOutput.textContent = boundary === 0 ? "Start" : boundary + " / " + trace.slots;
      time.setAttribute("aria-valuetext", boundary === 0 ? "Before the first slot" : "After slot " + boundary + " of " + trace.slots);
      tiles.forEach(function (tile) {
        var slot = Number(tile.dataset.slot);
        tile.classList.toggle("pt-current", slot === active);
        tile.classList.toggle("pt-future", slot >= boundary);
      });
      renderMemory();
      renderNarration();
      scrollToSlot(active);
      if (manual) status.textContent = METHODS[method] + ". " + time.getAttribute("aria-valuetext") + ". " + narration.textContent;
    }

    function clearExample() {
      exampleStart = undefined;
      timeline.classList.remove("pt-example");
    }

    function scrub(value, backward, start) {
      clearExample();
      playing = false;
      hoveredBackward = null;
      selectedBackward = backward;
      if (start !== undefined) {
        exampleStart = start;
        markExample();
      }
      seek(value, true);
      updatePlayback();
    }

    function setPresentation(value, restore) {
      if (value === present || !presentButton) return;
      if (value && activePresentation && activePresentation !== controller) activePresentation.close(false);
      present = value;
      activePresentation = present ? controller : activePresentation === controller ? null : activePresentation;
      element.classList.toggle("pt-presenting", present);
      document.body.classList.toggle("pt-presentation-open", !!activePresentation);
      presentButton.textContent = present ? "Exit presentation ×" : "Present ↗";
      presentButton.setAttribute("aria-pressed", String(present));
      if (present) {
        previousFocus = document.activeElement;
        element.setAttribute("role", "dialog");
        element.setAttribute("aria-modal", "true");
        playing = false;
        presentButton.focus();
      } else {
        element.removeAttribute("role");
        element.removeAttribute("aria-modal");
        if (restore !== false && previousFocus && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
      }
      instances.forEach(function (instance) { instance.refreshPlayback(); });
      scrollToSlot(boundary - 1);
    }

    playButton.addEventListener("click", function () {
      playing = !playing;
      if (playing) {
        clearExample();
        scrollToSlot(boundary - 1);
        selectedBackward = null;
        if (boundary === trace.slots) seek(0);
        else renderNarration();
      }
      updatePlayback();
    });
    if (presentButton) presentButton.addEventListener("click", function () { setPresentation(!present); });
    if (panels) {
      timeline.addEventListener("pointerover", inspectHoveredCell);
      timeline.addEventListener("pointerout", inspectHoveredCell);
    }
    timeline.addEventListener("click", function (event) {
      var tile = event.target.closest(".pt-event");
      if (!tile) return;
      var slot = Number(tile.dataset.slot);
      scrub(slot + 1, panels && backwardAt(Number(tile.dataset.stage), slot));
    });
    time.addEventListener("input", function () { scrub(time.value); });
    function switchSchedule(next) {
      // Only the three asynchronous methods share the same microbatch slots.
      if ((method === "synchronous") !== (next === "synchronous")) {
        clearExample();
        selectedBackward = null;
      }
      method = next;
      methodSelect.value = next;
      trace = simulate(method);
      hoveredBackward = null;
      if (selectedBackward) selectedBackward = backwardAt(selectedBackward.stage, selectedBackward.slot);
      buildTimeline();
      if (exampleStart !== undefined) markExample();
      seek(boundary, true);
      updatePlayback();
    }
    function markExample() {
      timeline.classList.add("pt-example");
      tiles.forEach(function (tile) {
        var slot = Number(tile.dataset.slot);
        var stageOne = tile.dataset.stage === "1";
        tile.classList.toggle("pt-pair", stageOne && (slot === exampleStart || slot === selectedBackward.slot));
        var between = stageOne && slot > exampleStart && slot < selectedBackward.slot;
        tile.classList.toggle("pt-between", between && tile.querySelector(".pt-accum-complete") !== null);
      });
    }
    if (methodSelect) {
      methodSelect.addEventListener("change", function () {
        switchSchedule(methodSelect.value);
      });
      document.querySelectorAll("a[data-pt-example]").forEach(function (link) {
        if (link.hash !== "#" + instanceId) return;
        link.addEventListener("click", function (event) {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
          var id = Number(link.dataset.ptMicrobatch);
          if (!Number.isInteger(id) || id < 0 || id >= trace.count || !METHODS[link.dataset.ptExample]) return;
          event.preventDefault();
          switchSchedule(link.dataset.ptExample);
          var pair = trace.events.filter(function (e) { return e.stage === 1 && e.microbatch === id; });
          var end = pair[1].slot;
          // Show the saved weights while the backward still needs them.
          scrub(end, backwardAt(1, end), pair[0].slot);
          timelineWrap.focus({ preventScroll: true });
          element.scrollIntoView({ block: "start" });
        });
      });
    }
    timelineWrap.addEventListener("keydown", function (event) {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].indexOf(event.key) === -1) return;
      event.preventDefault();
      scrub(event.key === "Home" ? 0 : event.key === "End" ? trace.slots : boundary + (event.key === "ArrowRight" ? 1 : -1));
    });
    element.addEventListener("keydown", function (event) {
      if (!present) return;
      if (event.key === "Escape") { event.preventDefault(); setPresentation(false); }
      if (event.key === "Tab") {
        var first = presentButton;
        var last = timelineWrap;
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      }
    });
    document.addEventListener("visibilitychange", updatePlayback);
    if (reduceMotion.addEventListener) reduceMotion.addEventListener("change", function (event) {
      if (event.matches) { playing = false; updatePlayback(); }
    });
    if ("IntersectionObserver" in window) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) scrollToSlot(boundary - 1);
        updatePlayback();
      }, { threshold: 0.35 }).observe(timelineWrap);
    } else visible = true;
    if (methodSelect && "ResizeObserver" in window) {
      new ResizeObserver(function () {
        if (exampleStart !== undefined) scrollToSlot(boundary - 1);
      }).observe(timelineWrap);
    }
    controller = {
      element: element,
      getTrace: function () { return trace; },
      seek: scrub,
      close: function (restore) { setPresentation(false, restore); },
      refreshPlayback: updatePlayback
    };
    instances.push(controller);
    buildTimeline();
    seek(0);
    updatePlayback();
    return controller;
  }

  return { simulate: simulate, physicalEvents: physicalEvents, operationOrder: operationOrder, configuration: configuration, checkpointBoundary: checkpointBoundary, synchronousPhase: synchronousPhase, mount: mount };
});
