# Hard benchmark task pilot

The `benchmarks/tasks/checkpoint-cache` task is a compact Harbor-compatible debugging task.

It contains three interacting defects.

- Revision is omitted from the cache key.
- Expiration at the exact TTL boundary is accepted.
- Concurrent cache misses start duplicate loads.

The visible test emits repeated fixture failures around each root cause. The hidden grader checks revision isolation, cloning, expiry boundaries, concurrent deduplication, and recovery after a failed load. It also hashes the visible test file so changing tests cannot produce a passing reward.

## Pilot

A corrected GPT-6.3 Astra shell-only pilot completed the visible tests and passed all 8 hidden checks.

| Metric | Value |
| --- | ---: |
| Model steps | 8 |
| Outer `pwsh` calls | 11 |
| Uncached input | 26,521 |
| Cache read | 111,635 |
| Weighted input at 0.1x cache | 37,684 |
| Hidden checks | 8 passed |

Two earlier pilot traces were discarded. The temporary command copied the workspace directory itself into the run directory, so the model worked in a nested folder while the grader checked the parent. The benchmark command now copies the workspace contents into the run root. The corrected GPT run used the repaired layout and passed the hidden evaluator.

The first four-cell matrix is complete. Three repetitions per condition remain as the next validation stage.
## Four-cell pilot matrix

Each cell below used a fresh workspace copy and the hidden grader. Each cell passed all 8 hidden checks.

| Model | Mode | Result | Model steps | Outer calls | Uncached input | Cache read | Weighted input at 0.1x cache | Hidden reward |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| GPT-6.3 Astra `xhigh` | Standard | completed | 19 | 24 | 28,759 | 357,211 | 64,480 | 1 |
| GPT-6.3 Astra `xhigh` | Freehand shell | completed | 7 | 8 | 19,899 | 87,778 | 28,677 | 1 |
| GPT-6.3 Astra `xhigh` | Freehand PTC | completed | 16 | 15 | 22,639 | 231,235 | 45,762 | 1 |
| DeepSeek Flash `max` | Standard | completed | 7 | 12 | 48,067 | 52,992 | 53,366 | 1 |
| DeepSeek Flash `max` | Freehand shell | completed | 10 | 12 | 15,138 | 90,368 | 24,175 | 1 |
| DeepSeek Flash `max` | Freehand PTC | completed | 17 | 16 | 62,305 | 199,680 | 82,273 | 1 |
| Kimi K3.1 Pro `max` | Standard | completed | 14 | 19 | 1,936 | 187,392 | 20,675 | 1 |
| Kimi K3.1 Pro `max` | Freehand shell | completed | 7 | 7 | 1,222 | 46,336 | 5,856 | 1 |
| Kimi K3.1 Pro `max` | Freehand PTC | completed | 13 | 12 | 1,635 | 107,008 | 12,336 | 1 |

This is one pilot per cell. The shell-only condition had the lowest weighted input for all three models. PTC remained below Standard for GPT-6.3 Astra and Kimi K3.1 Pro, and above Standard for DeepSeek Flash on this task. The Kimi route was `magpie / auto/kimi-k3.1-pro` with reasoning effort `max`.




