# `@local/dsh-freehand` — Freehand Prototype for DeepSeek Harness

An opt-in DeepSeek Harness (DSH) bundle implementing a prototype of [Microsoft FreeHand](https://github.com/microsoft/FreeHand)'s core architecture: a minimal shell-first agent preset paired with **model-controlled working memory**.

## What it provides

Installing this bundle adds a new **`Freehand`** (`id: freehand`) agent preset without altering any shipped preset (`standard`, `ptc`, `minimal`, `cordis`).

Sessions on the `freehand` preset run with:

1. **Short persona prompt** (`@deepseek-ai/dsh-persona` with `complete: true`, `includeRuntimeContext: false`): a concise ~155-word system prompt that hands control of both execution and working memory to the model.
2. **One shell tool**: `pwsh` on Windows (`@deepseek-ai/dsh-tool-pwsh`) or `bash` on POSIX (`@deepseek-ai/dsh-tool-bash`), with background-job promotion disabled for a clean single-tool contract. Inherited global tools are restricted away for `freehand` agents.
3. **One `context` tool** (`@local/dsh-freehand`):
   - `context(action="list")` — shows a compact index of the current working surface (`seq`, role/kind, estimated tokens, protection status, short preview), valid balanced replaceable spans, and the current context meter.
   - `context(action="replace", start=<seq>, end=<seq>, note="...")` — replaces a completed, tool-pairing-balanced span with the model's own concise note. Uses DSH's durable compaction event protocol (`compaction/start` -> `compaction/summary` -> `user/message` with `surfaceOp: { op: 'replace', startSeq, endSeq }` -> `compaction/end`), so the next model request drops the verbose span while keeping the full original log intact for replay, Web UI display, resume, and fork.
   - `context(action="read", seq=<seq>, offset=..., limit=...)` — retrieves a bounded verbatim excerpt of any event in the current session, including events already shadowed by an earlier replacement.
4. **Freehand compaction backend** (`@local/dsh-freehand/compaction`): mounted inside the preset's isolated `compaction` realm with `auto: false` so background compaction never rewrites history behind the model's back, while keeping `/compact` available if explicitly invoked by the user.
5. **Compact status meter**: appends a one-line context meter (`[freehand] context ~X / Y tokens (Z%) | N surface items`) to shell tool results so the model sees memory growth as it works.

## Guardrails and limitations

- Only completed, tool-pairing-balanced spans can be replaced; `system/message`, `developer/message`, the current turn's active human request, and the currently executing step are protected.
- Replacements must shrink the span's estimated token count (including note framing); otherwise the call fails cleanly and leaves the surface untouched.
- Editing earlier history invalidates the provider's KV prefix cache from the first shadowed message forward. Shortening a small span on every step can cost more than leaving it alone; the tool is most useful after noisy exploration or completed stages.
- `context(action="read")` is strictly scoped to the calling session.

## Verification

Run the automated end-to-end suite against the installed DSH runtime:

```pwsh
node --import ./test/dsh-loader.mjs --test ./test/freehand.test.mjs
```

Run the scripted A/B comparison (same task with and without context replacement):

```pwsh
node --import ./test/dsh-loader.mjs ./test/benchmark-demo.mjs
```
