/**
 * Scripted A/B comparison harness (Plan Milestone 4):
 * Runs the same multi-step debugging task with the same prompt and shell output
 * twice:
 *   A) Baseline: no context editing (verbose test log stays in context for every subsequent step)
 *   B) Freehand: model shortens the verbose test log into a concise note, continues working,
 *      and later reopens one shadowed event to double-check an exact detail.
 *
 * Reports:
 *   - Per-step request tokens
 *   - Cumulative input tokens
 *   - Simulated prefix-cache hits vs uncached input tokens (modeling exact KV-cache
 *     invalidation from the first mutated message forward!)
 *   - Total model calls (including extra calls spent on context list/replace/read)
 *
 * Run:
 *   node --import ./test/dsh-loader.mjs ./test/benchmark-demo.mjs
 */

import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQuerySqlite from '@deepseek-ai/dsh-session-query-sqlite'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import SystemPromptService from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import * as NativeToolExecutorPlugin from '@deepseek-ai/dsh-tool-executor-native'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'

import FreehandCompactionEngine from '@minttttt/dsh-freehand/compaction'
import * as FreehandContextPlugin from '@minttttt/dsh-freehand'

function makeNoisyTestRunOutput() {
  const repeated = Array.from(
    { length: 80 },
    (_, i) => [
      `FAIL tests/suite_${String(i + 1).padStart(2, '0')}.spec.ts > shared fixture test ${i + 1}`,
      `  FixtureBootstrapError: missing temp DB seed in beforeAll()`,
      `    at setupFixture (src/test-helpers/db.ts:44:11)`,
      `    at Object.<anonymous> (tests/suite_${String(i + 1).padStart(2, '0')}.spec.ts:12:5)`,
    ].join('\n'),
  )
  return [
    'Running 81 test suites...',
    ...repeated,
    'FAIL tests/resume.spec.ts > restores compacted surface',
    '  AssertionError: expected checkpoint seq 9, got 7 (missing sourceEventSeqs entry)',
    '    at tests/resume.spec.ts:184:12',
    'Summary: 81 failed, 0 passed (12.4s)',
  ].join('\n')
}

function estimateTokens(value) {
  return Math.ceil(JSON.stringify(value).length / 4)
}

/** Compute longest identical message-prefix token count between consecutive requests. */
function simulatePrefixCache(requests) {
  let prevSerialized = []
  let totalInput = 0
  let totalCacheRead = 0
  let totalUncached = 0
  const perStep = []

  for (let i = 0; i < requests.length; i += 1) {
    const req = requests[i]
    const currentSerialized = req.messages.map((m) => JSON.stringify(m))
    let commonLen = 0
    while (
      commonLen < prevSerialized.length
      && commonLen < currentSerialized.length
      && prevSerialized[commonLen] === currentSerialized[commonLen]
    ) {
      commonLen += 1
    }
    const stepTotal = estimateTokens(req.messages) + estimateTokens(req.tools ?? [])
    const cached = i === 0
      ? 0
      : req.messages.slice(0, commonLen).reduce((sum, m) => sum + estimateTokens(m), 0) + estimateTokens(req.tools ?? [])
    const boundedCached = Math.min(cached, stepTotal)
    const uncached = stepTotal - boundedCached
    totalInput += stepTotal
    totalCacheRead += boundedCached
    totalUncached += uncached
    perStep.push({ step: i + 1, total: stepTotal, cached: boundedCached, uncached, messages: req.messages.length })
    prevSerialized = currentSerialized
  }
  return { totalInput, totalCacheRead, totalUncached, perStep }
}

class BenchAdapter extends LlmAdapter {
  constructor(handlers) {
    super()
    this.handlers = handlers
    this.requests = []
    this.idx = 0
  }

  async resolveModel(provider, model) {
    return { provider, id: model, name: model, context: { contextWindow: 128_000 } }
  }

  async *stream(options) {
    this.requests.push({
      messages: structuredClone(options.messages),
      tools: structuredClone(options.tools ?? []),
    })
    const handler = this.handlers[this.idx++]
    const blocks = await handler(options)
    let index = 0
    for (const block of blocks) {
      if (block.type === 'text') {
        yield { type: 'block-start', index, blockType: 'text' }
        yield { type: 'text-delta', index, text: block.text }
        yield { type: 'block-end', index, block }
      } else {
        const call = {
          type: 'tool-call',
          id: ToolCallId(block.id),
          name: block.name,
          arguments: JSON.stringify(block.arguments),
        }
        yield { type: 'block-start', index, blockType: 'tool-call' }
        yield { type: 'tool-call-delta', index, id: call.id, name: call.name, argumentsDelta: call.arguments }
        yield { type: 'block-end', index, block: call }
      }
      index += 1
    }
    const inp = estimateTokens(options.messages)
    const out = estimateTokens(blocks)
    yield { type: 'usage', usage: { inputTokens: inp, outputTokens: out, totalTokens: inp + out } }
    yield { type: 'finish', reason: { kind: blocks.some((b) => b.type === 'tool-call') ? 'tool-calls' : 'stop' } }
  }
}

async function runScenario(mode, followUpCount) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), `dsh-freehand-bench-${mode}-`))
  const noisyLog = makeNoisyTestRunOutput()
  let shellCalls = 0
  let shadowedSeq = null

  const followUpSteps = Array.from({ length: followUpCount }, (_, i) => (
    () => [{ type: 'tool-call', id: `f${i + 1}`, name: 'shell', arguments: { command: `step_${i + 1}: inspect and patch module_${i + 1}.ts` } }]
  ))

  const handlers = mode === 'baseline'
    ? [
        () => [{ type: 'tool-call', id: 's1', name: 'shell', arguments: { command: 'npm test' } }],
        ...followUpSteps,
        () => [{ type: 'text', text: 'Fixed shared DB seed fixture and resume checkpoint seq 9 bug. All 81 tests pass.' }],
      ]
    : [
        () => [{ type: 'tool-call', id: 's1', name: 'shell', arguments: { command: 'npm test' } }],
        () => [{ type: 'tool-call', id: 'c1', name: 'context', arguments: { action: 'list' } }],
        (req) => {
          const text = req.messages.at(-1).content[0].text
          const m = text.match(/start=(\d+), end=(\d+) \(2 items.*shell/)
          const start = Number(m[1])
          const end = Number(m[2])
          shadowedSeq = end
          return [{
            type: 'tool-call',
            id: 'c2',
            name: 'context',
            arguments: {
              action: 'replace',
              start,
              end,
              note: `80 suites failed on shared FixtureBootstrapError in src/test-helpers/db.ts:44. Distinct failure: tests/resume.spec.ts:184 (checkpoint seq mismatch). Full output at seq ${end}.`,
            },
          }]
        },
        ...followUpSteps.slice(0, 2),
        // Reopen shadowed failure line mid-way before fixing resume.ts:
        () => [{ type: 'tool-call', id: 'c3', name: 'context', arguments: { action: 'read', seq: shadowedSeq, offset: noisyLog.length - 300, limit: 400 } }],
        ...followUpSteps.slice(2),
        () => [{ type: 'text', text: 'Fixed shared DB seed fixture and resume checkpoint seq 9 bug. All 81 tests pass.' }],
      ]

  const ctx = new Context()
  const basePlugins = [
    [LlmRuntime],
    [SessionStore],
    [SessionPersistenceJsonl, { root: path.join(tmpDir, 'sessions') }],
    [SessionProjectionRegistry],
    [SessionQuerySqlite, { path: ':memory:', openAt: 'never' }],
    [TokenMeter],
    [SystemPromptService, { personaPrefix: 'You are a Freehand coding agent.' }],
    [ToolsService],
    [NativeToolExecutorPlugin],
    [AgentRegistry],
    [AgentLoop, { agents: [] }],
  ]
  for (const [plugin, config] of basePlugins) {
    await ctx.plugin(plugin, config).await()
  }

  try {
    const adapter = new BenchAdapter(handlers)
    ctx.llm.registerAdapter(['bench'], adapter)
    ctx.tools.register(defineTool({
      name: 'shell',
      description: 'Run a shell command.',
      parameters: { command: { type: 'string', required: true } },
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute(args) {
        shellCalls += 1
        if (shellCalls === 1) return noisyLog
        return `ok: ${args.command}`
      },
    }))

    if (mode === 'freehand') {
      await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
      await ctx.plugin(FreehandContextPlugin, {
        presetId: 'freehand',
        restrictGlobalTools: true,
        allowedTools: ['shell', 'context'],
        statusLine: true,
      }).await()
    }

    const handle = await ctx.agents.create({
      sessionId: SessionId(`bench-${mode}`),
      agentOptions: { provider: 'bench', model: 'bench-model' },
    })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run tests, diagnose all failures, and fix them.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    await handle.dispose()

    return {
      mode,
      calls: adapter.requests.length,
      peakStepTokens: Math.max(...simulatePrefixCache(adapter.requests).perStep.map((s) => s.total)),
      ...simulatePrefixCache(adapter.requests),
    }
  } finally {
    await ctx.fiber.dispose()
    rmSync(tmpDir, { recursive: true, force: true })
  }
}

for (const [label, followUps] of [['Short run (4 follow-up steps)', 4], ['Longer run (16 follow-up steps)', 16]]) {
  const baseline = await runScenario('baseline', followUps)
  const freehand = await runScenario('freehand', followUps)

  console.log(`\n=== ${label} ===`)
  for (const run of [baseline, freehand]) {
    const effectiveBilledUnits = Math.round(run.totalUncached + run.totalCacheRead * 0.1)
    console.log(`[${run.mode.toUpperCase()}] calls=${run.calls} | peak=${run.peakStepTokens.toLocaleString('en-US')} tok | total_in=${run.totalInput.toLocaleString('en-US')} | cache_read=${run.totalCacheRead.toLocaleString('en-US')} | uncached=${run.totalUncached.toLocaleString('en-US')} | eff_cost_0.1x=${effectiveBilledUnits.toLocaleString('en-US')}`)
  }
}
