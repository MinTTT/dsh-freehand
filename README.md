# `@minttttt/dsh-freehand` — Freehand Prototype for DeepSeek Harness

**English** | [简体中文](./README.zh-CN.md)

[![DSH compatibility](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml/badge.svg?branch=main)](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml)

An opt-in DeepSeek Harness (DSH) bundle implementing a prototype of [Microsoft FreeHand](https://github.com/microsoft/FreeHand)'s core architecture: a minimal shell-first agent preset paired with **model-controlled working memory**.

A session starts with its full working history in context. As work piles up, the model itself decides what to keep: it replaces noisy finished exchanges with its own concise notes and can reread any original on demand. Nothing is deleted, because the complete log stays addressable by `seq` -- compaction trades context tokens, not history.

## Install

In DSH, open **Plugins → Add plugin**, enter `@minttttt/dsh-freehand`, and select **Install**, then **Enable now**. Start a new session and choose **Freehand** in the preset picker. If you already use the development bundle `@local/dsh-freehand`, disable it before enabling the new package. Both register the `freehand` preset.

To browse Freehand in **Discover**, enable **Custom plugin indexes** on the Plugins page and use **Discover → Add index source**. [Freehand index URL](https://raw.githubusercontent.com/MinTTT/dsh-freehand/main/index.json)

To add the package to an npm project, run `npm install @minttttt/dsh-freehand`. The tagged source release is also installable with `npm install github:MinTTT/dsh-freehand#v0.1.3`. Use the DSH Plugins page to enable the preset in a DSH profile. [Package on npm](https://www.npmjs.com/package/@minttttt/dsh-freehand)

## What it provides

Installing this bundle adds a new **`Freehand`** (`id: freehand`) agent preset without altering any shipped preset (`standard`, `ptc`, `minimal`, `cordis`).

Sessions on the `freehand` preset run with:

1. **Short persona prompt** (`@deepseek-ai/dsh-persona` with `complete: true`, `includeRuntimeContext: false`): a concise ~155-word system prompt that hands control of both execution and working memory to the model.
2. **One shell tool**: `pwsh` on Windows (`@deepseek-ai/dsh-tool-pwsh`) or `bash` on POSIX (`@deepseek-ai/dsh-tool-bash`), with background-job promotion disabled for a clean single-tool contract. Inherited global tools are restricted away for `freehand` agents.
3. **One `context` tool** (`@minttttt/dsh-freehand`):
   - `context(action="list")` — shows a compact index of the current working surface (`seq`, role/kind, estimated tokens, protection status, short preview), valid balanced replaceable spans, and the current context meter.
   - `context(action="replace", start=<seq>, end=<seq>, note="...")` — replaces a completed, tool-pairing-balanced span with the model's own concise note. Uses DSH's durable compaction event protocol (`compaction/start` -> `compaction/summary` -> `user/message` with `surfaceOp: { op: 'replace', startSeq, endSeq }` -> `compaction/end`), so the next model request drops the verbose span while keeping the full original log intact for replay, Web UI display, resume, and fork.
   - `context(action="read", seq=<seq>, offset=..., limit=...)` — retrieves a bounded verbatim excerpt of any event in the current session, including events already shadowed by an earlier replacement.
4. **Freehand compaction backend** (`@minttttt/dsh-freehand/compaction`): mounted inside the preset's isolated `compaction` realm with an official-FreeHand-style automatic policy: `auto: true`, `thresholdRatio: 0.9`, `headroomTokens: 16384`, and `retainTokens: 20000`. DSH checks pressure before model requests, summarizes older history after the 90% threshold, keeps the most recent 20,000 tokens verbatim, and reserves 16,384 tokens of headroom. Provider-confirmed overflow recovery remains a fallback. Deliberate `context(replace)` edits remain available for finer-grained model control, and `/compact` remains available when explicitly invoked by the user.
5. **Compact status meter**: appends a one-line context meter (`[freehand] context ~X / Y tokens (Z%) | N surface items`) to shell tool results so the model sees memory growth as it works.

## Workflow

Editable source: [`docs/freehand-workflow.drawio`](./docs/freehand-workflow.drawio). The first page shows the agent loop; the second shows how `context` edits the working surface while the session log keeps originals addressable by `seq`.

![Freehand agent loop](./docs/freehand-agent-loop.svg)

![Freehand context control](./docs/freehand-context-control.svg)

## Implementation

**No new file for the model to edit.** Freehand adds no notes file, scratch pad or sidecar of its own, and the agent generates none: a note is written straight into the session log DSH already keeps. This is deliberate — DSH's existing design already supplies everything model-controlled memory needs, so building a parallel store would have been extra machinery with no payoff.

### Why DSH's design fits as it stands

DSH already ships every primitive Freehand's memory model depends on, so the bundle only has to expose them as a tool:

| Freehand needs | DSH already provides |
|---|---|
| a durable place to record an edit | the append-only session log |
| a way to drop a span from the model's view without deleting it | `surfaceOp: { op: 'replace', startSeq, endSeq }`, folded from the log |
| a transaction that keeps the log consistent | the `compaction/start` → `compaction/summary` → `user/message` → `compaction/end` protocol, with its own lock |
| a way to reread an original after it was replaced | `sessionQuery.readEvent()` and `traceEvent()` over the full log |
| safe boundaries for a replaced span | `toolPairingBalancedBefore()` / `toolPairingBalancedAfter()` |
| the model seeing its own memory pressure | `tokenMeter` measurement and context pressure |

The bundle is therefore three thin pieces over existing services — a `context` tool, a `FreehandCompactionEngine` extending `BasicCompactionEngine`, and a persona prompt. It defines no storage format of its own, and `lib/` imports no `fs`, `path` or `os` module at all (only `node:crypto`, for compaction ids).

Compared with a separate notes file the agent maintains, writing into the log buys:

- **Nothing to keep in sync.** A note and the events it replaces land in the same synchronous tick, so they cannot drift apart.
- **Nothing to clean up.** No sidecar files, no naming conventions, no stale notes left in the workspace, no orphans after a session ends.
- **Durability is inherited.** Notes survive resume, fork and Web UI display exactly as the rest of the session does, because they are ordinary session events.
- **A clean workspace surface.** Working memory is edited through `context`, never through the shell, so memory management never competes with the task for files.

### What a replacement does

Nothing is pre-filtered. A session begins with the full working surface and the model sees every step verbatim; memory only shrinks when one of two things happens, and neither deletes anything.

`context(replace)` appends four events in one synchronous tick: `compaction/start`, `compaction/summary`, a `user/message` carrying `surfaceOp: { op: 'replace', startSeq, endSeq }`, then `compaction/end`. The note is stored twice, for two different readers:

| Event | On the surface? | Content |
|---|---|---|
| `compaction/summary` | no | the bare note plus `shadowedRange`, `shadowedSeqs`, `shadowedTokenCount`, `provider` and `model` — bookkeeping |
| `user/message` (checkpoint) | yes | the note framed as `[Context note replacing seqs X-Y ...]` and wrapped in `<context-note>` — what the model reads |

DSH folds the working surface from the log alone, so a replacement is a durable state change rather than a per-request filter: every later request carries the note and drops the original span, across resume and fork, even when the plugin is not loaded. `compaction/*` events are not surface events at all, so they stay in the log without ever reaching the model.

### The 90% guard

The same protocol, on an automatic trigger. `FreehandCompactionEngine` extends `BasicCompactionEngine`, which prices pressure on `agent/pre-step`: once estimated tokens reach `floor(min(0.9 × contextWindow, messageBudget − 16384))` it keeps roughly the newest 20,000 tokens verbatim and condenses everything older through one extra `ctx.llm.stream()` call that replays the conversation's own system prompt, tools and prefix so the provider's KV cache survives. Its checkpoint is framed with `<compacted-summary>` instead of `<context-note>`, and its originals stay in the same log.

### Reading an original back

`context(read)` resolves a `seq` against the full log rather than the surface, so shadowed events stay reachable however many replacements covered them; the header reports `surface=... | replacedBy=... | replaces=[...]`. Both kinds of checkpoint are readable by `seq`.

### Disk only grows

All of it lands in one file, `~/.dsh/sessions/<project>/<session-id>/session.v4.jsonl.zstd`, one JSON event per line. A replacement adds four events and removes none: replacing a 3,919-byte span adds about 1.3 kB to the log. Compaction saves context tokens, not storage.

## Guardrails and limitations

- Only completed, tool-pairing-balanced spans can be replaced; `system/message`, `developer/message`, the current turn's active human request, and the currently executing step are protected.
- Replacements must shrink the span's estimated token count (including note framing); otherwise the call fails cleanly and leaves the surface untouched.
- Editing earlier history invalidates the provider's KV prefix cache from the first shadowed message forward. Shortening a small span on every step can cost more than leaving it alone; the tool is most useful after noisy exploration or completed stages.
- `context(action="read")` is strictly scoped to the calling session.
- The 90% pressure guard reduces context-window overflow risk, but it is not a hard provider guarantee: an oversized single message, an unsplittable active step, or a failed summary can still overflow. Output-token cutoffs are a separate limit and may still require a larger output budget or a smaller task.

## Verification

### Live model comparison

Freehand used **66% fewer total input tokens than Standard** on two synthetic incident logs. Most of that reduction was already present with Freehand retaining the full history. Within Freehand, letting the model edit history saved a further **3.3% of total input** and took **49% longer**. All four conditions answered all eight questions correctly. Freehand with model-chosen edits used 29.5% fewer total input tokens than the completed Minimal run (182,760 versus 259,243).

All runs used read-only DSH sessions on `magpie / group/never-stuck` on Windows. The two Minimal runs started with empty conversations and used the original 287-row fixtures, four-turn prompts, answer key, and six-minute turn limit. Each session received all 287 log rows. The earlier sessions recorded an explicit `maxTokens` of 458,752 in their request headers. Minimal used the route default. Each table row sums two sessions. Total input includes cache reads. Active time sums the recorded turn durations.

| Condition | Correct | Model calls | Tool calls | Total input tokens | Uncached input tokens | Output tokens | Active time |
|---|---:|---:|---:|---:|---:|---:|---:|
| Standard | 8/8 | 17 | 9 | 536,803 | 58,467 | 573 | 68.0 s |
| Minimal | 8/8 | 15 | 7 | 259,243 | 18,475 | 640 | 107.3 s |
| Freehand, instructed to retain history | 8/8 | 14 | 6 | 189,006 | 24,782 | 692 | 53.7 s |
| Freehand, model chooses when to edit | 8/8 | 20 | 13 | 182,760 | 28,392 | 1,378 | 79.9 s |

- **Minimal setup.** DSH `0.2.2-rc.5`'s Windows persistent PowerShell needed a scoped read-only patch to return full log output: readiness marker from `prompt`, no .NET encoding setup in constrained language, and 32,000 characters per result. [Benchmark environment patch](./test/minimal-windows-readonly.patch)
- **Preset overhead.** Before reading a log, Standard’s first request used 23,711 input tokens and advertised 97 tools. Minimal started at 10,458 tokens with 59 tools on both logs. Freehand’s editing run started at 6,665 tokens with two tools. The presets also differed in their prompts and runtime context.
- **What the model kept.** In both editing runs, the model replaced the log with a note recording the three errors and a reference to the source. The next request shrank from 14,798 to 7,546 tokens on one log and from 14,783 to 7,534 on the other.
- **What the edit cost.** Listing history and writing the note took two extra model calls per log. Both editing runs also reread the log through PowerShell for the final audit question. Across the two logs, editing saved 6,246 total input tokens but used 3,610 more uncached input tokens and 686 more output tokens. Provider pricing determines what that mix costs. The break-even point for longer coding sessions remains open.

Turn 7 of DSH session `session-57ab1187-1dca-469f-9c57-13585d28f110` records the original Standard and Freehand results. The Minimal runs were `session-f587a86a-4151-481b-ba29-b571f0331b3b` (A) and `session-e8db5903-2e92-44d4-89d4-6196fcfdf368` (B).

### Automated integration tests

[DSH compatibility](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml) runs on Windows and Ubuntu against the minimum supported DSH (`0.2.2-rc.5`) and the npm tags `latest` and `next`. Each job reports the exact version it installed. The checks run on pushes and pull requests to `main`, every Monday at 08:00 Singapore time, and on demand via **Run workflow**. Preview failures are advisory on pull requests and fail the workflow on `main` so maintainers can investigate upstream changes.

**8/8 tests passed** against DSH `0.2.2-rc.5` and `0.3.0-rc.1` with a scripted model adapter. The suite verifies that a replacement reaches the next model request, that the original output can be read again, and that the edited history survives resume and fork. It also covers rejected and cascading edits, official-style automatic compaction defaults, compaction when pressure crosses 90%, tool visibility when switching presets, shell exit markers and token accounting, and recovery from out-of-range reads.

```pwsh
node --import ./test/dsh-loader.mjs --test ./test/freehand.test.mjs
```

### Scripted A/B comparison

Both runs receive the same simulated log of 81 failing suites. The baseline keeps it in history. Freehand spends three extra calls listing history, replacing the log with a note, and reading back one detail. The script estimates tokens from request size and simulates prefix-cache reuse. Weighted input counts each uncached token at 1× and each cache-read token at 0.1×.

| Follow-up steps | History | Model calls | Total input tokens | Uncached input tokens | Weighted input |
|---:|---|---:|---:|---:|---:|
| 4 | Retained | 6 | 25,286 | 5,266 | 7,268 |
| 4 | Edited | 9 | 20,530 | 6,966 | 8,322 |
| 16 | Retained | 18 | 97,728 | 6,686 | 15,790 |
| 16 | Edited | 21 | 54,730 | 8,580 | 13,195 |

At four follow-up steps, editing lowered total input but raised weighted input by 14.5% because the edit interrupted prefix reuse and added model calls. At 16 steps, enough requests reused the shorter history to reduce total input by 44.0% and weighted input by 16.4% under the same cache assumption.

```pwsh
node --import ./test/dsh-loader.mjs ./test/benchmark-demo.mjs
```
## Credits

This bundle is an independent implementation of the FreeHand design for DeepSeek Harness. It builds on two projects:

- **[Microsoft FreeHand](https://github.com/microsoft/FreeHand)** — MIT, by Microsoft. The architecture being prototyped: one shell tool, a short persona prompt, working memory the model edits itself, and a meter that reports context, cost and time. The compaction defaults in this bundle (`thresholdRatio: 0.9`, `headroomTokens: 16384`, `retainTokens: 20000`) follow the official policy so the two behave comparably.
- **DeepSeek Harness** (`@deepseek-ai/dsh-*`, `@deepseek-ai/cordis`, `@deepseek-ai/schemastery`) — MIT, by DeepSeek. The preset registry, session log, compaction protocol, tool services and token meter this bundle plugs into.

No FreeHand source code is vendored here; only the design is reimplemented. This project is not affiliated with, sponsored by, or endorsed by Microsoft or DeepSeek, and the name "Freehand" only describes the design it follows. The icon and the diagrams under [`docs/`](./docs) are original artwork made for this project.

## License

MIT — see [LICENSE](./LICENSE). Copyright (c) 2026 minttttt and dsh-freehand contributors.

Microsoft FreeHand and DeepSeek Harness are separately licensed under MIT by their own projects.