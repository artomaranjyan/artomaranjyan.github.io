/* Interactive redrawing of PipeTempo Figure 1, using the paper's selected runs. */
(function () {
  "use strict";

  const ns = "http://www.w3.org/2000/svg";
  const batchLabel = new Intl.NumberFormat("en-US");
  const lossLabel = new Intl.NumberFormat("en-US", { minimumFractionDigits: 3, maximumFractionDigits: 3 });
  const symbols = {
    tempo: "0,-5.5 5.5,0 0,5.5 -5.5,0",
    dream: "-4,-4 4,-4 4,4 -4,4",
    twobw: "0,-5 5,4 -5,4",
  };

  function svg(tag, attrs, text) {
    const node = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function mount(figure) {
    const { batches, series, loss_guides } = JSON.parse(figure.querySelector("[data-pt-loss-points]").textContent);
    const entries = Object.entries(series);
    const lastBatch = batches[batches.length - 1];
    const lossGuides = loss_guides.map(([key, batch]) => ({
      loss: Number(series[key].points[batches.indexOf(batch)].loss),
      endpoint: batch === lastBatch ? key : null,
    }));
    const inner = figure.querySelector(".pt-loss-inner");
    const plot = figure.querySelector(".pt-loss-plot");
    const values = figure.querySelector("[data-pt-loss-values]");
    const batch = figure.querySelector("[data-pt-loss-batch]");
    let pinned = batches.length - 1;
    let selected = pinned;
    let dots = [];
    let buttons = [];

    function select(index) {
      selected = index;
      batch.textContent = batchLabel.format(batches[index]);
      for (const dot of dots) dot.classList.toggle("pt-loss-active-dot", Number(dot.dataset.batch) === index);
      buttons.forEach((button, i) => {
        button.setAttribute("aria-pressed", String(i === pinned));
        button.classList.toggle("pt-loss-active", i === index);
      });
      values.replaceChildren(
        ...entries.map(([key, item]) => {
          const point = item.points[index];
          const cell = document.createElement("div");
          cell.className = "pt-loss-key-" + key;
          const label = document.createElement("dt");
          const icon = svg("svg", { viewBox: "-7 -7 14 14", class: "pt-loss-legend-icon", "aria-hidden": "true" });
          icon.append(marker(key));
          label.append(icon, item.name);
          const value = document.createElement("dd");
          value.textContent = point ? point.loss : "—";
          if (!point || point.off_scale) {
            const note = document.createElement("small");
            note.textContent = point ? "Off scale" : "Not reported";
            value.append(" ", note);
          }
          cell.append(label, value);
          return cell;
        })
      );
    }

    function marker(key) {
      return key === "sync" ? svg("circle", { r: 4.2, class: "pt-loss-dot" }) : svg("polygon", { points: symbols[key], class: "pt-loss-dot" });
    }

    function draw() {
      const width = Math.round(plot.clientWidth);
      if (!width) return;
      const focusedIndex = buttons.indexOf(document.activeElement);
      const tight = width < 430;
      const height = tight ? 239 : 267;
      const left = 0;
      const right = width - (tight ? 47 : 53);
      const top = 6;
      const bottom = height - 32;
      // Inset the outer markers so the first batch label and last halo fit.
      const firstX = 21;
      const lastX = right - (tight ? 16 : 22);
      const x = (b) => firstX + (Math.log2(b / batches[0]) / Math.log2(lastBatch / batches[0])) * (lastX - firstX);
      const y = (v) => bottom - ((Number(v) - 2.838) / (2.986 - 2.838)) * (bottom - top);

      const chart = svg("svg", {
        viewBox: `0 0 ${width} ${height}`,
        role: "img",
        "aria-label":
          "Line chart; validation loss is lower for PipeTempo than the other plotted methods at the largest batch. Use the batch controls to read values.",
      });
      chart.append(svg("line", { x1: right, x2: right, y1: top, y2: bottom, class: "pt-loss-baseline" }));
      chart.append(svg("line", { x1: left, x2: right, y1: bottom, y2: bottom, class: "pt-loss-baseline" }));
      // The scale stays fixed while the readout follows the selected batch.
      for (const { loss, endpoint } of lossGuides) {
        const ty = y(loss);
        chart.append(svg("line", { x1: left, x2: right, y1: ty, y2: ty, class: "pt-loss-grid" }));
        const tick = svg("g", { class: endpoint ? "pt-loss-endpoint pt-loss-key-" + endpoint : "pt-loss-tick" });
        tick.append(svg("line", { x1: endpoint ? lastX : right, x2: right + 5, y1: ty, y2: ty }));
        tick.append(svg("text", { x: right + 9, y: ty + 4, class: "pt-loss-axis-text" }, lossLabel.format(loss)));
        chart.append(tick);
      }
      chart.append(
        svg(
          "text",
          { x: (left + right) / 2, y: height - 1, "text-anchor": "middle", class: "pt-loss-axis-title" },
          "Concurrent batch size (sequences)"
        )
      );
      dots = [];

      // Draw PipeTempo last so its markers stay visible when runs are close.
      for (const [key, item] of entries.slice().reverse()) {
        const group = svg("g", { class: "pt-loss-key-" + key });
        const points = item.points.map((point, i) => (point && !point.off_scale ? [x(batches[i]), y(point.loss)] : null));
        let path = "";
        points.forEach((point, i) => {
          if (!point) return;
          path += (points[i - 1] ? " L" : " M") + point.join(",");
        });
        group.append(svg("path", { d: path, class: "pt-loss-line" }));
        points.forEach((point, i) => {
          if (!point) return;
          const dot = svg("g", { transform: "translate(" + point.join(" ") + ")", "data-batch": i });
          dot.append(svg("circle", { r: 8, class: "pt-loss-dot-halo" }), marker(key));
          group.append(dot);
          dots.push(dot);
        });
        chart.append(group);
      }

      // Larger targets span each batch column so close markers can all be read.
      const hitLayer = document.createElement("div");
      hitLayer.className = "pt-loss-hits";
      hitLayer.setAttribute("role", "group");
      hitLayer.setAttribute("aria-label", "Inspect validation loss by batch size");
      const xs = batches.map(x);
      buttons = batches.map((value, i) => {
        const lo = i > 0 ? (xs[i - 1] + xs[i]) / 2 : left;
        const hi = i < xs.length - 1 ? (xs[i] + xs[i + 1]) / 2 : right;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "pt-loss-hit";
        button.style.left = lo + "px";
        button.style.top = top + "px";
        button.style.width = hi - lo + "px";
        button.style.height = bottom - top + 25 + "px";
        const tick = document.createElement("span");
        tick.textContent = batchLabel.format(value);
        tick.style.left = xs[i] - lo + "px";
        button.append(tick);
        const results = entries.map(([, item]) => {
          const point = item.points[i];
          return item.name + " " + (point ? point.loss + (point.off_scale ? ", off scale" : "") : "not reported");
        });
        button.setAttribute("aria-label", "Batch " + tick.textContent + " sequences: " + results.join("; "));
        button.addEventListener("pointerenter", () => select(i));
        button.addEventListener("pointerleave", () => {
          if (document.activeElement !== button) select(pinned);
        });
        button.addEventListener("focus", () => select(i));
        button.addEventListener("blur", () => select(pinned));
        button.addEventListener("click", () => {
          pinned = i;
          select(i);
        });
        hitLayer.append(button);
        return button;
      });
      plot.replaceChildren(chart, hitLayer);
      select(selected);
      if (focusedIndex >= 0) buttons[focusedIndex].focus({ preventScroll: true });
    }

    inner.hidden = false;
    draw();
    figure.querySelector(".pt-loss-fallback").hidden = true;
    if ("ResizeObserver" in window) {
      let lastWidth = plot.clientWidth;
      new ResizeObserver(() => {
        if (plot.clientWidth === lastWidth) return;
        lastWidth = plot.clientWidth;
        draw();
      }).observe(plot);
    } else window.addEventListener("resize", draw);
  }

  for (const figure of document.querySelectorAll("[data-pt-loss-chart]")) mount(figure);
})();
