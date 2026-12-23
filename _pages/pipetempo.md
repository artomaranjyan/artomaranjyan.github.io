---
layout: post
title: "PipeTempo: Stagewise Accumulation for Asynchronous Pipeline-Parallel Training"
title_mark: pipetempo-mark.liquid
post_stylesheet: /assets/css/pipetempo.css
mathjax_output: svg
permalink: /pipetempo/
description: PipeTempo lets each stage choose its own gradient accumulation window. We show how to limit local staleness to one update and store at most two weight versions per stage.
date: 2026-12-18
author: Artavazd Maranjyan, Philip Zmushko, Dan Alistarh, and Volkan Cevher
equal_first_authors: 2
simple_byline: true
paper:
  title: ICLR 2027
  url: https://openreview.net/forum?id=xbvCochW6y
tags: [machine-learning, distributed-training]
categories: [research]
nav: true
nav_title: PipeTempo
nav_featured: true
nav_order: 3
particle_js: false
related_posts: false
og_image: /assets/img/pipetempo/figure-1.png
og_image_alt: At matched token budgets, PipeTempo has lower validation loss at the largest concurrent batch sizes in this experiment.
---

<script defer src="{{ '/assets/js/pipetempo.js' | relative_url | bust_file_cache }}"></script>
<script defer src="{{ '/assets/js/pipetempo-loss-chart.js' | relative_url | bust_file_cache }}"></script>

<div class="pt-article" markdown="1">

<div class="pt-intro" markdown="1">

<p class="pt-headline">At large batch sizes, the benefit of more frequent updates can outweigh the cost of stale gradients.</p>

In GPU-rich settings, the batch size needed for high throughput can exceed the **critical batch size** <cite>([McCandlish et al., 2018](https://arxiv.org/abs/1812.06162))</cite>. Under a fixed token budget, the reduction in gradient noise may no longer compensate for fewer optimizer steps, and validation loss can increase <cite>([Bergsma et al., 2025](https://arxiv.org/abs/2505.13738))</cite>.

For a pipeline with $$S$$ stages and $$b$$ sequences per microbatch, we compare schedules at the same **concurrent batch size** $$B = S b$$. Our synchronous baseline uses all $$B$$ sequences per optimizer step. Asynchronous 1F1B lets us reduce the batch size per update without changing the pipeline depth or microbatch size.

**PipeTempo** lets each stage use its own gradient accumulation window. We use this flexibility to update later stages more frequently while limiting **local staleness to one update** and storing **at most two weight versions per stage**.

</div>

{% include pipetempo-loss-chart.liquid %}

<h2 id="schedule-comparison">Pipeline delay and gradient staleness</h2>

In steady-state 1F1B, stage $$s$$ runs $$S-s$$ other backward passes between a microbatch’s forward and backward passes. For a four-stage pipeline, the delays from input to output are **3, 2, 1 and 0**.

PipeDream, PipeDream-2BW and PipeTempo all preserve this operation order. The difference is how often each stage updates its weights and which version it uses for each forward pass.

{% include pipetempo-explorer.liquid id="pt-tempo" title="Compare the schedules" %}

<h2 id="asynchronous-pipeline-training">PipeDream and PipeDream-2BW</h2>

[**PipeDream**](https://doi.org/10.1145/3341301.3359646) updates after every backward pass. <a href="#pt-tempo" data-pt-example="pipedream" data-pt-microbatch="4" aria-label="Pause PipeDream just before the backward pass for microbatch 4 on stage 1">Pause PipeDream just before $$B^4$$ on stage 1</a>. Between $$F^4$$ and $$B^4$$, stage 1 updates at $$B^1$$, $$B^2$$ and $$B^3$$. $$F^4$$ used v1, and the current weights are v4. The **local staleness** is three updates.

With weight stashing, $$B^4$$ still uses v1. The four outstanding microbatches each need a different version, so stage 1 holds four copies of its weights. At depth $$S$$, peak local staleness on the first stage is $$S-1$$ updates, and peak storage is $$S$$ weight versions.

[**PipeDream-2BW**](https://proceedings.mlr.press/v139/narayanan21a.html) limits staleness to one update and keeps two versions per stage. It coordinates version selection across stages and uses a common accumulation window of at least $$S$$ microbatches. Even the output stage, where the delay is zero, now uses at least $$B$$ sequences per update.

<h2 id="pipetempo">How short can each stage’s accumulation window be?</h2>

In PipeTempo, each forward pass reads the latest local weights. A microbatch can therefore use different version indices across stages. Weight stashing ensures that the backward pass uses exactly the same combination of weights as the forward pass.

At each stage $$s$$, the fixed accumulation window $$m_s$$ can be any positive integer. Every $$m_s$$ backward passes, the stage averages the accumulated gradients and takes one optimizer step on its current weights.

At most $$\lceil (S-s)/m_s \rceil$$ updates fit between a forward pass and its matching backward pass. The same bound applies to the number of **old weight versions** in memory. Each update replaces one version, and a replaced version is needed for at most $$S-s$$ more backward passes.

Both bounds are tight under ordered 1F1B with weight stashing. Any window $$m_s \ge S-s$$ limits local staleness to one update and requires at most one extra weight version. The shortest window that satisfies both bounds gives the most frequent updates.

<div class="pt-window-rule" markdown="1">

$$
m_s = \max\,\{1,\, S - s\}
$$

</div>

For four stages, this gives **(3, 2, 1, 1)**. <a href="#pt-tempo" data-pt-example="pipetempo" data-pt-microbatch="4" aria-label="Pause PipeTempo just before the backward pass for microbatch 4 on stage 1">Pause PipeTempo just before $$B^4$$ on stage 1</a>. The same three backward passes ($$B^1$$, $$B^2$$ and $$B^3$$) still occur between $$F^4$$ and $$B^4$$, but only $$B^2$$ triggers an update. Stage 1 keeps v0 for $$B^4$$ and $$B^5$$ alongside the current weights, v1.

$$B^5$$ is the last backward pass that needs v0. It also completes the next accumulation window, so the optimizer can reuse v0’s buffer for v2. With this choice of windows, two weight buffers per stage suffice at any pipeline depth. The output stage needs only one. This bound excludes activations, optimizer state and temporary workspace.

<h2 id="cite">Citation</h2>

<div class="pt-citation" role="region" aria-label="BibTeX citation">
{% highlight bibtex %}{% raw %}
@inproceedings{maranjyan2027pipetempo,
  title={{PipeTempo}: Stagewise Accumulation for Asynchronous Pipeline-Parallel Training},
  author={Maranjyan, Artavazd and Zmushko, Philip and Alistarh, Dan and Cevher, Volkan},
  booktitle={The Fifteenth International Conference on Learning Representations},
  year={2027},
  url={https://openreview.net/forum?id=xbvCochW6y}
}
{% endraw %}{% endhighlight %}
</div>

</div>
