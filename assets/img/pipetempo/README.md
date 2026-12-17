# PipeTempo article assets

The article at `/pipetempo/` follows `pipetempo/arxiv/version-2/` and
links to the [ICLR 2027 paper](https://openreview.net/forum?id=xbvCochW6y).
The figures below came from `pipetempo/iclr27/rebuttal/`:

| Website asset | Rebuttal source |
| --- | --- |
| `figure-1.png` | `experiments/figures/first_page_batch.png` |
| `synchronous-1f1b.png` | `figures/schedule_synchronous.png` |
| `figure-2.png` | `figures/pipeline_schedule_delay.png` |

The introduction redraws the first-page matched-token loss plot, using
`_data/pipetempo_figure_1.json` (selected losses only, transcribed from
`experiments/data/first_page_points.json` in the rebuttal). The selection
and horizontal loss guides match Figure 1 in v2. The right-hand scale
highlights the three visible losses at 4,096 in their series colors.
The same omissions apply:
2BW at 4,096 is shown in the readout but
off scale, and no numerical loss is available for 2,880. The original
image is the fallback and social preview.

The schedule explorer starts with PipeDream. Its last option, Synchronous
1F1B, follows Figure 2(a) of v2. Full bars mark local updates. Vertical
lines mark the end of each four-microbatch batch, after all stages finish.
The two links in the text pause immediately before the backward pass for
microbatch 4 on stage 1. At that instant the saved weights still include
the version needed by B⁴. In the PipeTempo example, the stage 1 buffers
hold v0 for B⁴ and B⁵ and the current version v1 for B⁶ and B⁷.

The three-way asynchronous comparison follows the operation order
and version selection rules from Section 3 and the rebuttal's schedule
scripts. The clock uses equal-duration operations, one-based display slots,
zero-based microbatch IDs, and snapshots after slot completion. The PipeTempo explorer models
unsplit microbatches, without error feedback or weight prediction.
Parameter-copy counts exclude activation and optimizer memory.

Validate the dependency-free schedule model with:

```sh
node bin/check_pipetempo.cjs
```
