# `@minttttt/dsh-freehand` — Freehand Prototype for DeepSeek Harness

**English** | [简体中文](./README.zh-CN.md)

[![DSH compatibility](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml/badge.svg?branch=main)](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml)

An opt-in DeepSeek Harness (DSH) bundle implementing a prototype of [Microsoft FreeHand](https://github.com/microsoft/FreeHand)'s core architecture: a minimal shell-first agent preset paired with **model-driven context control**.

A session starts with its full working history in context. As work piles up, the model itself decides what to keep: it replaces noisy finished exchanges with its own concise notes and can reread any original on demand. Nothing is deleted, because the complete log stays addressable by `seq` -- compaction trades context tokens, not history.

## Install

Freehand `0.3.2` has been tested with DSH `0.2.2-rc.5`, `0.3.0-rc.5` and `0.4.0-rc.1`.

In DSH, open **Plugins → Add plugin**, enter `@minttttt/dsh-freehand`, and select **Install**, then **Enable now**. Start a new session and choose **Freehand** in the preset picker. If you already use the development bundle `@local/dsh-freehand`, disable it before enabling the new package. Both register the `freehand` preset.

To browse Freehand in **Discover**, enable **Custom plugin indexes** on the Plugins page and use **Discover → Add index source**. [Freehand index URL](https://raw.githubusercontent.com/MinTTT/dsh-freehand/main/index.json)

To add the package to an npm project, run `npm install @minttttt/dsh-freehand`. The tagged source release is also installable with `npm install github:MinTTT/dsh-freehand#v0.3.2`. Use the DSH Plugins page to enable the preset in a DSH profile. [Package on npm](https://www.npmjs.com/package/@minttttt/dsh-freehand)

## What it provides

Installing this bundle adds a new **`Freehand`** (`id: freehand`) agent preset without altering any shipped preset (`standard`, `ptc`, `minimal`, `cordis`).

Sessions on the `freehand` preset run with:

1. **Short persona prompt** (a small compatible persona-section adapter): a concise system prompt that hands control of execution and the working context to the model. It remains the complete prompt when optional features are off.
2. **One shell tool by default**: `pwsh` on Windows (`@deepseek-ai/dsh-tool-pwsh`) or `bash` on POSIX (`@deepseek-ai/dsh-tool-bash`), with background-job promotion disabled for a clean single-tool contract. Inherited global tools are restricted away unless selected through `additionalTools`.
3. **One `context` tool** (`@minttttt/dsh-freehand/context-control`):
   - `context(action="list")` — shows a compact index of the current working surface (`seq`, role/kind, estimated tokens, protection status, short preview), valid balanced replaceable spans, and the current context meter.
   - `context(action="replace", start=<seq>, end=<seq>, note="...")` — replaces a completed, tool-pairing-balanced span with the model's own concise note. Uses DSH's durable compaction event protocol (`compaction/start` -> `compaction/summary` -> `user/message` with `surfaceOp: { op: 'replace', startSeq, endSeq }` -> `compaction/end`), so the next model request drops the verbose span while keeping the full original log intact for replay, Web UI display, resume, and fork.
   - `context(action="read", seq=<seq>, offset=..., limit=...)` — retrieves a bounded verbatim excerpt of any event in the current session, including events already shadowed by an earlier replacement.
4. **Freehand compaction backend** (`@minttttt/dsh-freehand/compaction`): mounted inside the preset's isolated `compaction` realm with an official-FreeHand-style automatic policy: `auto: true`, `thresholdRatio: 0.9`, `headroomTokens: 16384`, and `retainTokens: 20000`. DSH checks pressure before model requests, summarizes older history when the pressure threshold is reached, keeps the most recent 20,000 tokens verbatim, and reserves 16,384 tokens of headroom. Provider-confirmed overflow recovery remains a fallback. Deliberate `context(replace)` edits remain available for finer-grained model control, and `/compact` remains available when explicitly invoked by the user.
5. **Compact status meter**: appends a one-line context meter (`[freehand] context ~X / Y tokens (Z%) | N surface items`) to shell tool results so the model sees context growth as it works.
The default surface stays shell plus `context`. Freehand exposes its settings page in two places: **Settings → Freehand** in the DSH Settings sidebar, and **Plugins → Freehand context preset**, where the `freehand-settings` row jumps to that page. The page discovers the tools currently provided by the DSH host and presents summarized capability checkboxes with descriptions: one **MCP server: `<name>`** item per connected MCP server and package-name items (such as `@deepseek-ai/dsh-tool-agent-team`) for tool packages. It also has an **Enable subagents** toggle. Changes are staged until you click **Save**.

```yaml
config:
  presetId: freehand
  additionalTools:
    - read
    - write
    - edit
    - apply_patch
    - glob
    - grep
```

`additionalTools` augments the platform shell and `context` allowlist. The names are model-facing tool names, so the corresponding DSH tool plugins must already be mounted by the host or by this preset. Tools exposed this way are direct DSH calls and each result remains a separate session event.

Native Freehand also has a default-deny prompt surface: it does not inherit ordinary global plugin prompt sections, including when plan mode or goals are enabled. Selected additional tools contribute their schemas and descriptions without importing provider prompts. Guidance for Freehand's own shell and enabled subagent delegation is kept; the boundary applies to native Freehand and its children, while other presets and Freehand PTC are unaffected.

Microsoft FreeHand's one-tool contract uses the shell for batching. The model writes a multi-command shell script, and one shell invocation executes that script. A DSH tool is an in-process structured capability, so a shell script cannot call it automatically. For batched structured DSH calls, use DSH's PTC `run_code` registry. That exposes one program entry and makes selected DSH tools available as `tools.<name>(args)` bindings inside a TypeScript program. It is a separate execution mode with additional DSH runtime requirements.
This repository exposes that mode as a separate experimental `Freehand PTC` preset. It is the programmatic, capability-rich counterpart to native Freehand: context control is available as `tools.context`, alongside the other `tools.*` bindings. PTC retains its generated SDK and provider guidance rather than using native Freehand's prompt-isolation boundary. When the host publishes the optional PTC registry, the preset appears automatically in the DSH preset picker. Older DSH hosts keep the regular `Freehand` preset and omit the experimental entry.

The model then sees only `run_code`. A program such as `inspect(await tools.grep({ pattern: 'TODO', path: '.' }))` can call the selected bindings in one outer tool call. Independent calls can overlap according to `maxParallelSubCalls`, while dependent calls can be sequenced with `await`. Every nested call still goes through DSH's tool pipeline and policy hooks. Freehand PTC uses the host's optional PTC registry and TypeScript runtime. DSH first shipped the registry in `0.2.3-alpha.3`.

### Plan mode and goals

Both features are **off by default** and share one settings page for **Freehand** and **Freehand PTC**. Open **Plugins → Freehand context preset → Configure Freehand context preset** (also available as **Settings → Freehand**), turn on **Enable plan mode** or **Enable goals**, and click **Save**. Both English and Chinese labels are provided.

- **Plan mode** adds DSH's `/plan` command and planning guidance. The model submits a complete Markdown plan with `exit_plan_mode`; you can approve it or request changes. In PTC the same tool is available through `run_code`. Disabling the switch removes the command, guidance and tool from this preset, but retains the session's logged mode state.
- **Goals** adds `/goal` and the model-facing `get_goal`, `create_goal` and `update_goal` tools. The Host owns durable state and automatic continuation. A goal can continue in later turns without another human message, so enable it only when that behavior is wanted. PTC exposes the tools as SDK bindings, not direct tool calls.
- Turning **Goals off** disarms automatic continuation for this preset but **does not delete or pause the durable goal**. Re-enable the switch, then use `/goal resume` when you want to continue. `/goal pause` remains a user-only durable pause.
- These switches affect only the two Freehand presets, not Standard, PTC or other Host presets. The Host must supply `ctx.goals` and its goal-round driver; the shipped Web profile supplies both. Headless hosts without those services cannot use Goals merely by enabling this setting.

Plan mode is guidance, not a sandbox. Its Freehand guidance asks for read-only exploration and a reviewed plan; the sandbox and approval policies still enforce actual tool permissions. Switching presets, agents or forks leaves mode and goal state in the session log, while goal activation deliberately resets at a new session-start boundary and requires an authorized resume.

## Enable subagents

Delegation is off by default. In **Settings → Freehand**, turn on **Enable subagents** and select **Save**. Both presets pick up the change on the next model step. When upgrading from an older bundle, start a new session to use the updated preset.

On a standard DSH Web profile, Freehand uses the host’s subagent service and its `spawn` and `fork` backends. It loads `subagent`, `subagent_fork`, `list_subagent_models`, `list_agents`, `send_message` and `wait_agent` within the Freehand presets. You can leave the host’s global delegation tools disabled. As in the Web presets, `interrupt_agent` stays off. If a custom host already supplies delegation tools, Freehand uses that selection, including `interrupt_agent` when provided.

Freehand PTC keeps `run_code` as the only direct tool. DSH includes the available `tools.*` signatures in the prompt for both the parent and its children. Changes to delegation providers and selected MCP servers update the bindings on subsequent steps.

## Workflow

Editable source: [`docs/freehand-workflow.drawio`](./docs/freehand-workflow.drawio). The first page shows the agent loop; the second shows how `context` edits the working surface while the session log keeps originals addressable by `seq`.

![Freehand agent loop](./docs/freehand-agent-loop.svg)

![Freehand context control](./docs/freehand-context-control.svg)

## Implementation

**No new file for the model to edit.** Freehand adds no notes file, scratch pad or sidecar of its own, and the agent generates none: a note is written straight into the session log DSH already keeps. This is deliberate — DSH's existing design already supplies everything model-driven context control needs, so building a parallel store would have been extra machinery with no payoff.

### Why DSH's design fits as it stands

DSH already ships every primitive Freehand's context-control model depends on, so the bundle only has to expose them as a tool:

| Freehand needs | DSH already provides |
|---|---|
| a durable place to record an edit | the append-only session log |
| a way to drop a span from the model's view without deleting it | `surfaceOp: { op: 'replace', startSeq, endSeq }`, folded from the log |
| a transaction that keeps the log consistent | the `compaction/start` → `compaction/summary` → `user/message` → `compaction/end` protocol, with its own lock |
| a way to reread an original after it was replaced | `sessionQuery.readEvent()` and `traceEvent()` over the full log |
| safe boundaries for a replaced span | `toolPairingBalancedBefore()` / `toolPairingBalancedAfter()` |
| the model seeing its own context pressure | `tokenMeter` measurement and context pressure |

The bundle is therefore three thin pieces over existing services — a `context` tool, a `FreehandCompactionEngine` extending `BasicCompactionEngine`, and a persona prompt. It defines no storage format of its own, and `lib/` imports no `fs`, `path` or `os` module at all (only `node:crypto`, for compaction ids).

Compared with a separate notes file the agent maintains, writing into the log buys:

- **Nothing to keep in sync.** A note and the events it replaces land in the same synchronous tick, so they cannot drift apart.
- **Nothing to clean up.** No sidecar files, no naming conventions, no stale notes left in the workspace, no orphans after a session ends.
- **Durability is inherited.** Notes survive resume, fork and Web UI display exactly as the rest of the session does, because they are ordinary session events.
- **A clean workspace surface.** Working context is edited through `context`, never through the shell, so context control never competes with the task for files.

### What a replacement does

Nothing is pre-filtered. A session begins with the full working surface and the model sees every step verbatim; the working context only shrinks when one of two things happens, and neither deletes anything.

`context(replace)` appends four events in one synchronous tick: `compaction/start`, `compaction/summary`, a `user/message` carrying `surfaceOp: { op: 'replace', startSeq, endSeq }`, then `compaction/end`. The note is stored twice, for two different readers:

| Event | On the surface? | Content |
|---|---|---|
| `compaction/summary` | no | the bare note plus `shadowedRange`, `shadowedSeqs`, `shadowedTokenCount`, `provider` and `model` — bookkeeping |
| `user/message` (checkpoint) | yes | the note framed as `[Context note replacing seqs X-Y ...]` and wrapped in `<context-note>` — what the model reads |

DSH folds the working surface from the log alone, so a replacement is a durable state change rather than a per-request filter: every later request carries the note and drops the original span, across resume and fork, even when the plugin is not loaded. `compaction/*` events are not surface events at all, so they stay in the log without ever reaching the model.

### The 90% guard

`FreehandCompactionEngine` extends `BasicCompactionEngine` and checks pressure on `agent/pre-step`. DSH `0.4.0-rc.1` triggers compaction at `floor(min(0.9 × contextWindow, contextWindow − 16384))`. The tested 0.2 and 0.3 versions also deduct the output cap from the second term.

Freehand keeps roughly the newest 20,000 tokens as original messages. On DSH 0.4 it enables `retainTail` and sets `minSummaryTokens` to 12,288 by default, leaving a quarter of the 16,384-token reserve for estimation error. One extra `ctx.llm.stream()` call summarizes the older history into a `<compacted-summary>` checkpoint. The originals remain in the session log.

### Reading an original back

`context(read)` resolves a `seq` against the full log rather than the surface, so shadowed events stay reachable however many replacements covered them; the header reports `surface=... | replacedBy=... | replaces=[...]`. Both kinds of checkpoint are readable by `seq`.

### Disk only grows

All of it lands in one file, `~/.dsh/sessions/<project>/<session-id>/session.v4.jsonl.zstd`, one JSON event per line. A replacement adds four events and removes none: replacing a 3,919-byte span adds about 1.3 kB to the log. Compaction saves context tokens, not storage.

## Guardrails and limitations

- Native Freehand prompt isolation covers ordinary provider sections. DSH captures a global `complete: true` section before preset assembly filters, so such a host-level complete-prompt override is incompatible with native Freehand and must be removed or scoped elsewhere.
- Only completed, tool-pairing-balanced spans can be replaced; `system/message`, `developer/message`, the current turn's active human request, and the currently executing step are protected.
- Replacements must shrink the span's estimated token count (including note framing); otherwise the call fails cleanly and leaves the surface untouched.
- Editing earlier history invalidates the provider's KV prefix cache from the first shadowed message forward. Shortening a small span on every step can cost more than leaving it alone; the tool is most useful after noisy exploration or completed stages.
- `context(action="read")` is strictly scoped to the calling session.
- The 90% pressure guard reduces context-window overflow risk, but it is not a hard provider guarantee: an oversized single message, an unsplittable active step, or a failed summary can still overflow. Output-token cutoffs are a separate limit and may still require a larger output budget or a smaller task.

## Verification

### Hard multi-defect benchmark pilot

The repository now includes a compact Harbor-compatible task under [`benchmarks/tasks/checkpoint-cache`](./benchmarks/tasks/checkpoint-cache). It contains three interacting defects in revision isolation, expiration boundaries, and concurrent loading. The visible test emits repeated noisy failures, and a hidden grader checks eight edge cases while rejecting edits to the visible test file.

The first pilot matrix used one fresh workspace per condition and tested Standard DSH, Freehand shell-only, and Freehand PTC with GPT-6.3 Astra, DeepSeek Flash, and Kimi K3.1 Pro.

| Model | Mode | Model steps | Outer calls | Uncached input | Cache read | Weighted input at 0.1x cache | Hidden checks |
|---|---|---:|---:|---:|---:|---:|---:|
| GPT-6.3 Astra `xhigh` | Standard | 19 | 24 | 28,759 | 357,211 | 64,480 | 8/8 |
| GPT-6.3 Astra `xhigh` | Freehand shell | 7 | 8 | 19,899 | 87,778 | 28,677 | 8/8 |
| GPT-6.3 Astra `xhigh` | Freehand PTC | 16 | 15 | 22,639 | 231,235 | 45,762 | 8/8 |
| DeepSeek Flash `max` | Standard | 7 | 12 | 48,067 | 52,992 | 53,366 | 8/8 |
| DeepSeek Flash `max` | Freehand shell | 10 | 12 | 15,138 | 90,368 | 24,175 | 8/8 |
| DeepSeek Flash `max` | Freehand PTC | 17 | 16 | 62,305 | 199,680 | 82,273 | 8/8 |
| Kimi K3.1 Pro `max` | Standard | 14 | 19 | 1,936 | 187,392 | 20,675 | 8/8 |
| Kimi K3.1 Pro `max` | Freehand shell | 7 | 7 | 1,222 | 46,336 | 5,856 | 8/8 |
| Kimi K3.1 Pro `max` | Freehand PTC | 13 | 12 | 1,635 | 107,008 | 12,336 | 8/8 |

The shell-only condition had the lowest weighted input for every model in this pilot. PTC completed every task and retained more model-facing program overhead. These are single pilot runs. The detailed report is [`docs/benchmark-hard-task.md`](./docs/benchmark-hard-task.md).
### Automated integration tests

[DSH compatibility](https://github.com/MinTTT/dsh-freehand/actions/workflows/compatibility.yml) runs on Windows and Ubuntu against the minimum supported DSH (`0.2.2-rc.5`) and the npm tags `latest` and `next`. Each job reports the exact version it installed. The checks run on pushes and pull requests to `main`, every Monday at 08:00 Singapore time, and on demand via **Run workflow**. Preview failures are advisory on pull requests and fail the workflow on `main` so maintainers can investigate upstream changes.

The suite uses a scripted model adapter with real DSH agents. It checks delegation in both presets, the tool declarations sent to a spawned child and changes to live tool providers. PTC tests run when the host supplies the optional registry. The suite verifies that a replacement reaches the next model request, that the original output can be read again, and that the edited history survives resume and fork. It also covers rejected and cascading edits, official-style automatic compaction defaults, compaction when pressure crosses 90%, tool visibility when switching presets, shell exit markers and token accounting, and recovery from out-of-range reads.

```pwsh
node --import ./test/dsh-loader.mjs --test ./test/freehand.test.mjs
```

## Credits

This bundle is an independent implementation of the FreeHand design for DeepSeek Harness. It builds on two projects:

- **[Microsoft FreeHand](https://github.com/microsoft/FreeHand)** — MIT, by Microsoft. The architecture being prototyped: one shell tool, a short persona prompt, working context the model edits itself, and a meter that reports context, cost and time. The compaction defaults in this bundle (`thresholdRatio: 0.9`, `headroomTokens: 16384`, `retainTokens: 20000`) follow the official policy so the two behave comparably.
- **DeepSeek Harness** (`@deepseek-ai/dsh-*`, `@deepseek-ai/cordis`, `@deepseek-ai/schemastery`) — MIT, by DeepSeek. The preset registry, session log, compaction protocol, tool services and token meter this bundle plugs into.

No FreeHand source code is vendored here; only the design is reimplemented. This project is not affiliated with, sponsored by, or endorsed by Microsoft or DeepSeek, and the name "Freehand" only describes the design it follows. The icon and the diagrams under [`docs/`](./docs) are original artwork made for this project.

## License

MIT — see [LICENSE](./LICENSE). Copyright (c) 2026 minttttt and dsh-freehand contributors.

Microsoft FreeHand and DeepSeek Harness are separately licensed under MIT by their own projects.
