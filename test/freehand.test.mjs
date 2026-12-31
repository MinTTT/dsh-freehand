/**
 * End-to-end test suite for `@minttttt/dsh-freehand` running directly on the
 * selected DeepSeek Harness runtime.
 *
 * Run:
 *   node --import ./test/dsh-loader.mjs --test ./test/freehand.test.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runInNewContext } from 'node:vm'

import { Context } from '@deepseek-ai/cordis'
import { updateVolatile } from '@deepseek-ai/cosmokit'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Group from '@deepseek-ai/cordis-plugin-group'
import * as Include from '@deepseek-ai/cordis-plugin-include'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'
import CommandsService from '@deepseek-ai/dsh-commands'
import GoalService from '@deepseek-ai/dsh-goal'
import * as GoalRoundDriver from '@deepseek-ai/dsh-goal-round-driver'
import LlmRuntime, { LlmAdapter, ToolCallId, createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionPersistenceJsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SessionQuerySqlite from '@deepseek-ai/dsh-session-query-sqlite'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import SystemPromptService from '@deepseek-ai/dsh-system-prompt'
import ToolsService, { defineTool } from '@deepseek-ai/dsh-tools'
import { forkAgent, nativeTools, sessionPlugins } from './dsh-runtime.mjs'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import * as SubagentTool from '@deepseek-ai/dsh-tool-subagent'
import * as SpawnInProcess from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as ForkInProcess from '@deepseek-ai/dsh-subagent-fork-in-process'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import AgentPresetRegistry from '@deepseek-ai/dsh-agent-preset-registry'
import AgentPresetPlugin from '@deepseek-ai/dsh-agent-preset'
import SubprocessLocal from '@deepseek-ai/dsh-subprocess-local'
import SandboxLocal from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicy from '@deepseek-ai/dsh-sandbox-policy'
import * as ShellEnv from '@deepseek-ai/dsh-shell-env'
import { parseExitStatus } from '@deepseek-ai/dsh-shell'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import FsSandbox from '@deepseek-ai/dsh-fs-sandbox'
import PwshSandbox from '@deepseek-ai/dsh-pwsh-sandbox'
import BashSandbox from '@deepseek-ai/dsh-bash-sandbox'
import PtcRuntimeNode from '@deepseek-ai/dsh-ptc-runtime-node'
import UserApproval from '@deepseek-ai/dsh-user-approval'

import FreehandCompactionEngine, { collectProtectedSurfaceReasons } from '@minttttt/dsh-freehand/compaction'
import * as FreehandContextPlugin from '@minttttt/dsh-freehand/context-control'
import { appendStatusLine } from '@minttttt/dsh-freehand'
import { registerFreehandPtcPreset } from '@minttttt/dsh-freehand/preset-ptc'
import { applyGroupSelection, buildToolCatalog, isGroupSelected } from '@minttttt/dsh-freehand/tool-catalog'
import { TYPERT_REMOTE } from '@minttttt/dsh-freehand/tool-catalog.remote'
import * as FreehandSettingsPlugin from '@minttttt/dsh-freehand/settings'

const PKG_ROOT = path.resolve(import.meta.dirname, '..')

let FreehandPtcPlugin
try {
  FreehandPtcPlugin = await import('@minttttt/dsh-freehand/ptc')
} catch (error) {
  // Only skip on hosts that lack the optional PTC registry.
  if (error.code !== 'ERR_MODULE_NOT_FOUND' || !error.message.includes('@deepseek-ai/dsh-tool-registry-ptc')) throw error
}

/** Scripted deterministic LLM adapter that records every exact wire request. */
class ScriptedLlmAdapter extends LlmAdapter {
  constructor(handlers, { contextWindow = 100_000 } = {}) {
    super()
    this.handlers = handlers
    this.contextWindow = contextWindow
    this.requests = []
    this.callIndex = 0
  }

  async resolveModel(provider, model) {
    return {
      provider,
      id: model,
      name: model,
      context: { contextWindow: this.contextWindow },
    }
  }

  async *stream(options) {
    // Capture a deep detached snapshot of the exact messages and tools sent to the model.
    this.requests.push({
      provider: options.provider,
      model: options.model,
      messages: structuredClone(options.messages),
      tools: structuredClone(options.tools ?? []),
      purpose: options.purpose,
    })
    const handler = this.handlers[this.callIndex++]
    assert.ok(handler, `unexpected model call #${this.callIndex}`)
    let scripted
    try {
      scripted = await handler(options, this.requests.length - 1)
    } catch (error) {
      this.handlerError = error
      throw error
    }

    let index = 0
    for (const block of scripted.blocks) {
      if (block.type === 'text') {
        yield { type: 'block-start', index, blockType: 'text' }
        yield { type: 'text-delta', index, text: block.text }
        yield { type: 'block-end', index, block }
      } else if (block.type === 'tool-call') {
        const callBlock = {
          type: 'tool-call',
          id: ToolCallId(block.id),
          name: block.name,
          arguments: typeof block.arguments === 'string'
            ? block.arguments
            : JSON.stringify(block.arguments),
        }
        yield { type: 'block-start', index, blockType: 'tool-call' }
        yield {
          type: 'tool-call-delta',
          index,
          id: callBlock.id,
          name: callBlock.name,
          argumentsDelta: callBlock.arguments,
        }
        yield { type: 'block-end', index, block: callBlock }
      }
      index += 1
    }

    const approxInput = Math.max(
      50,
      Math.ceil(JSON.stringify(options.messages).length / 4),
    )
    const approxOutput = Math.max(
      10,
      Math.ceil(JSON.stringify(scripted.blocks).length / 4),
    )
    yield {
      type: 'usage',
      usage: scripted.usage ?? {
        inputTokens: approxInput,
        outputTokens: approxOutput,
        totalTokens: approxInput + approxOutput,
      },
    }
    const hasToolCalls = scripted.blocks.some((b) => b.type === 'tool-call')
    yield {
      type: 'finish',
      reason: { kind: hasToolCalls ? 'tool-calls' : 'stop' },
    }
  }
}

function textOfMessages(messages) {
  return messages
    .map((m) => (m.content ?? [])
      .map((b) => (b.type === 'text' ? b.text : b.type === 'tool-call' ? `${b.name}:${b.arguments}` : ''))
      .join('\n'))
    .join('\n---\n')
}

function makeVerboseTestLog() {
  const repeated = Array.from(
    { length: 29 },
    (_, i) => `FAIL test_fixture_case_${String(i + 1).padStart(2, '0')} (tests/fixture.spec.ts:${20 + i}) — FixtureBootstrapError: missing temp DB seed in shared setup hook`,
  )
  return [
    'Running 30 tests...',
    ...repeated,
    'FAIL test_resume (tests/resume.spec.ts:184) — AssertionError: expected checkpoint seq 9, got 7 [UNIQUE_MARKER_XYZ_184]',
    'Summary: 30 failed, 0 passed (4.21s)',
  ].join('\n')
}

/** Boot a minimal real DSH runtime backed by a temp JSONL sessions directory. */
async function bootRuntime(handlers, { mountPresetRegistry = false, mountPtcRuntime = false, contextWindow = 100_000 } = {}) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dsh-freehand-test-'))
  const sessionsDir = path.join(tmpDir, 'sessions')

  const ctx = new Context()
  const basePlugins = [
    [LlmRuntime],
    ...sessionPlugins,
    [SessionPersistenceJsonl, { root: sessionsDir }],
    [SessionProjectionRegistry],
    [SessionQuerySqlite, { path: ':memory:', openAt: 'never' }],
    [TokenMeter],
    [SystemPromptService, { personaPrefix: 'You are a Freehand test agent.' }],
    [ToolsService],
    [nativeTools],
    [AgentRegistry],
    [AgentLoop],
    [UserQuestions],
  ]
  for (const [plugin, config] of basePlugins) {
    await ctx.plugin(plugin, config).await()
  }

  if (mountPresetRegistry) {
    await ctx.plugin(Loader).await()
    ctx.loader.builtins.group = Group
    const presetPlugins = [
      [CommandsService],
      [SubprocessLocal],
      [SandboxLocal],
      [SandboxPolicy, { mode: 'danger-full-access', workspaceRoot: tmpDir }],
      [UserApproval, { policy: 'never' }],
      [ShellEnv],
      [FsSandbox, { cwd: tmpDir }],
      [WorkingDirectory],
      process.platform === 'win32' ? [PwshSandbox] : [BashSandbox, { timeoutMs: 30_000 }],
      ...(mountPtcRuntime ? [[PtcRuntimeNode]] : []),
      [AgentPresetRegistry, { default: 'standard' }],
    ]
    for (const [plugin, config] of presetPlugins) {
      await ctx.plugin(plugin, config).await()
    }
  }

  const adapter = new ScriptedLlmAdapter(handlers, { contextWindow })
  ctx.llm.registerAdapter(['scripted'], adapter)

  const cleanup = async () => {
    await ctx.fiber.dispose()
    rmSync(tmpDir, { recursive: true, force: true })
  }

  return { ctx, adapter, tmpDir, sessionsDir, cleanup }
}

/** Register a fast deterministic mock shell tool + a global distraction tool. */
function registerMockTools(ctx, shellOutput) {
  ctx.tools.register(defineTool({
    name: 'mock_shell',
    description: 'Run a scripted test shell command.',
    parameters: {
      command: { type: 'string', required: true, description: 'Command to run.' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      return shellOutput
    },
  }))

  ctx.tools.register(defineTool({
    name: 'global_distraction',
    description: 'An unrelated global host tool that Freehand should hide.',
    parameters: {},
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute() {
      return 'should not be visible'
    },
  }))
}

test('core Freehand flow: replace noisy span in next request, keep meter accurate, reread shadowed original, resume and fork', async () => {
  const verboseLog = makeVerboseTestLog()
  let listedUnits = []
  let shadowedToolResultSeq = null
  let checkpointSeq = null

  const handlers = [
    // Step 1: call mock_shell to produce verbose 30-failure output.
    async () => ({
      blocks: [{ type: 'tool-call', id: 'c1', name: 'mock_shell', arguments: { command: 'npm test' } }],
    }),
    // Step 2: inspect working surface with context(action="list").
    async (req) => {
      // Verify tool restriction hid `global_distraction` and kept only `mock_shell` + `context`.
      const toolNames = (req.tools ?? []).map((t) => t.name).sort()
      assert.deepEqual(toolNames, ['context', 'mock_shell'])

      // Verify Freehand status meter line was appended to mock_shell output.
      const lastToolResult = req.messages.at(-1)
      assert.equal(lastToolResult.role, 'tool')
      assert.match(lastToolResult.content[0].text, /\[freehand\] context ~[\d,]+ \/ 100,000 tokens/)

      return {
        blocks: [{ type: 'tool-call', id: 'c2', name: 'context', arguments: { action: 'list' } }],
      }
    },
    // Step 3: parse list output and replace the noisy mock_shell exchange with a concise model note.
    async (req) => {
      const listOutput = req.messages.at(-1).content[0].text
      assert.match(listOutput, /Working surface/)
      assert.match(listOutput, /protected:system-head/)
      assert.match(listOutput, /protected:current-user-request/)
      assert.match(listOutput, /protected:active-step/)

      // Extract the first replaceable balanced unit (the mock_shell call + result).
      const match = listOutput.match(/start=(\d+), end=(\d+) \(2 items, ~[\d,]+ tok\) assistant\(calls: mock_shell\) -> tool-result\(mock_shell\)/)
      assert.ok(match, `expected balanced mock_shell unit in list output:\n${listOutput}`)
      const start = Number(match[1])
      const end = Number(match[2])
      listedUnits.push({ start, end })
      shadowedToolResultSeq = end

      return {
        blocks: [{
          type: 'tool-call',
          id: 'c3',
          name: 'context',
          arguments: {
            action: 'replace',
            start,
            end,
            note: `29 tests failed with shared FixtureBootstrapError. Distinct failure: test_resume at tests/resume.spec.ts:184. Full output archived at seq ${end}.`,
          },
        }],
      }
    },
    // Step 4: verify the NEXT model request received the edited surface (note present, verbose log gone)
    // and then reopen the shadowed tool result via context(action="read").
    async (req) => {
      const replaceReply = req.messages.at(-1).content[0].text
      const cpMatch = replaceReply.match(/context note at seq (\d+)/)
      assert.ok(cpMatch, `expected checkpoint seq in replace output:\n${replaceReply}`)
      checkpointSeq = Number(cpMatch[1])

      const wireText = textOfMessages(req.messages)
      // Model's own note IS in the next request:
      assert.match(wireText, /<context-note>/)
      assert.match(wireText, /29 tests failed with shared FixtureBootstrapError/)
      assert.match(wireText, /test_resume at tests\/resume\.spec\.ts:184/)
      // Original user prompt IS preserved:
      assert.match(wireText, /Debug the test suite failures/)
      // Step 3's context(replace) call and result ARE paired and preserved:
      assert.ok(req.messages.some((m) => m.role === 'assistant' && m.content.some((b) => b.type === 'tool-call' && b.id === 'c3')))
      assert.ok(req.messages.some((m) => m.role === 'tool' && m.toolCallId === 'c3'))
      // Original verbose log IS ABSENT from the next model request (only the 1-line preview in c2's list remains):
      assert.ok(!req.messages.some((m) => m.role === 'tool' && m.toolCallId === 'c1'))
      assert.doesNotMatch(wireText, /test_fixture_case_02/)
      assert.doesNotMatch(wireText, /test_fixture_case_29/)
      assert.doesNotMatch(wireText, /UNIQUE_MARKER_XYZ_184/)

      // Now reopen ONLY a bounded tail excerpt of the shadowed tool result (without pulling the 29 noisy failures back!):
      const tailOffset = Math.max(0, verboseLog.length - 220)
      return {
        blocks: [{
          type: 'tool-call',
          id: 'c4',
          name: 'context',
          arguments: { action: 'read', seq: shadowedToolResultSeq, offset: tailOffset, limit: 400 },
        }],
      }
    },
    // Step 5: confirm verbatim original content returned with surface=shadowed and finish.
    async (req) => {
      const readReply = req.messages.at(-1).content[0].text
      assert.match(readReply, new RegExp(`seq=${shadowedToolResultSeq} \\| type=tool/result \\| surface=shadowed \\| replacedBy=seq ${checkpointSeq}`))
      assert.match(readReply, /UNIQUE_MARKER_XYZ_184/)
      assert.match(readReply, /expected checkpoint seq 9, got 7/)
      assert.doesNotMatch(readReply, /test_fixture_case_02/)

      return {
        blocks: [{ type: 'text', text: 'Found root cause: test_resume expected checkpoint seq 9, got 7 (verified via reopened seq).' }],
      }
    },
    // Step 6 (after resume!): verify resumed session keeps the edited surface and can still reread shadowed seq.
    async (req) => {
      const wireText = textOfMessages(req.messages)
      assert.match(wireText, /<context-note>/)
      assert.ok(!req.messages.some((m) => m.role === 'tool' && m.toolCallId === 'c1'))
      assert.doesNotMatch(wireText, /test_fixture_case_02/)
      return {
        blocks: [{
          type: 'tool-call',
          id: 'c5',
          name: 'context',
          arguments: { action: 'read', seq: shadowedToolResultSeq, offset: 0, limit: 4000 },
        }],
      }
    },
    // Step 7 (after resume read): complete resumed turn.
    async (req) => {
      const readReply = req.messages.at(-1).content[0].text
      assert.match(readReply, /surface=shadowed/)
      assert.match(readReply, /\[tool-result name=mock_shell callId=c1\]/)
      assert.match(readReply, /UNIQUE_MARKER_XYZ_184/)
      return {
        blocks: [{ type: 'text', text: 'Resumed verification passed.' }],
      }
    },
  ]

  const { ctx, adapter, cleanup } = await bootRuntime(handlers)
  try {
    registerMockTools(ctx, verboseLog)
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      statusLine: true,
    }).await()

    const sessionId = SessionId('freehand-core-test-1')
    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Debug the test suite failures and find the unique failure.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError

    // Request #3 (post-replace) must be strictly smaller in serialized size than request #2 (pre-replace).
    const preReplaceChars = JSON.stringify(adapter.requests[2].messages).length
    const postReplaceChars = JSON.stringify(adapter.requests[3].messages).length
    assert.ok(
      postReplaceChars < preReplaceChars,
      `expected post-replace request (${postReplaceChars} chars) < pre-replace request (${preReplaceChars} chars)`,
    )

    // Verify tokenMeter shadow-price accounting stayed consistent.
    const measured = ctx.tokenMeter.measure(handle.agent.session)
    const pressure = ctx.tokenMeter.contextPressure(handle.agent.session)
    assert.ok(measured.surfaceTokens > 0)
    assert.equal(pressure.contextWindow, 100_000)

    // Verify persistence flush, dispose, and RESUME from JSONL on disk!
    await ctx.sessions.flush(handle.agent.session)

    // Also verify FORK preserves both the edited surface and shadowed original!
    const forkHandle = await forkAgent(ctx, handle.agent.session, SessionId('freehand-fork-child-1'), {
      provider: 'scripted', model: 'mock-model',
    })
    const forkedDerivedText = textOfMessages(forkHandle.agent.session.deriveMessages())
    assert.match(forkedDerivedText, /<context-note>/)
    assert.doesNotMatch(forkedDerivedText, /test_fixture_case_02/)
    const forkedRead = await ctx.sessionQuery.readEvent({
      sessionId: forkHandle.agent.session.id,
      seq: shadowedToolResultSeq,
    })
    assert.equal(forkedRead.target.type, 'tool/result')
    assert.match(forkedRead.target.data.message.content[0].text, /UNIQUE_MARKER_XYZ_184/)
    await forkHandle.dispose()

    // Dispose original agent and resume from persisted JSONL log.
    await handle.dispose()
    assert.equal(ctx.agents.get(sessionId), undefined)

    const resumed = await ctx.agents.resume({
      resumeSessionId: sessionId,
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    resumed.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Re-check the shadowed failure marker after resume.' }],
      source: { kind: 'user' },
    }))
    await resumed.agent.whenIdle()
    await resumed.dispose()
    if (adapter.handlerError) throw adapter.handlerError

    assert.equal(adapter.requests.length, 7)
  } finally {
    await cleanup()
  }
})

test('guardrails: rejects unbalanced cuts, protected items, non-shrinking notes, and stale seqs without corrupting surface', async () => {
  const verboseLog = makeVerboseTestLog()
  let assistantSeq = null
  let toolResultSeq = null
  let userSeq = null

  const handlers = [
    // Step 1: produce verbose shell output.
    async () => ({
      blocks: [{ type: 'tool-call', id: 'g1', name: 'mock_shell', arguments: { command: 'noisy' } }],
    }),
    // Step 2: list surface to get exact seqs.
    async () => ({
      blocks: [{ type: 'tool-call', id: 'g2', name: 'context', arguments: { action: 'list' } }],
    }),
    // Step 3: try FOUR invalid replaces sequentially, then one valid replace!
    async (req) => {
      const listText = req.messages.at(-1).content[0].text
      const userMatch = listText.match(/seq=(\d+) \[user\]/)
      const unitMatch = listText.match(/start=(\d+), end=(\d+) \(2 items.*mock_shell/)
      assert.ok(userMatch && unitMatch)
      userSeq = Number(userMatch[1])
      assistantSeq = Number(unitMatch[1])
      toolResultSeq = Number(unitMatch[2])

      return {
        blocks: [
          // 1. Unbalanced: only assistant call without its tool result.
          { type: 'tool-call', id: 'bad1', name: 'context', arguments: { action: 'replace', start: assistantSeq, end: assistantSeq, note: 'partial' } },
          // 2. Protected: trying to replace system head (seq 0) or current user request.
          { type: 'tool-call', id: 'bad2', name: 'context', arguments: { action: 'replace', start: userSeq, end: toolResultSeq, note: 'too wide' } },
          // 3. Non-shrinking: note much longer than the span!
          { type: 'tool-call', id: 'bad3', name: 'context', arguments: { action: 'replace', start: assistantSeq, end: toolResultSeq, note: 'X'.repeat(verboseLog.length + 5000) } },
          // 4. Valid replace (proves failed attempts released/never held lock and left surface intact!).
          { type: 'tool-call', id: 'ok1', name: 'context', arguments: { action: 'replace', start: assistantSeq, end: toolResultSeq, note: `Condensed noisy log (orig seq ${toolResultSeq}).` } },
          // 5. Stale seq: trying to replace the ALREADY-shadowed span again!
          { type: 'tool-call', id: 'bad4', name: 'context', arguments: { action: 'replace', start: assistantSeq, end: toolResultSeq, note: 'stale retry' } },
        ],
      }
    },
    // Step 4: verify each individual tool result error/success and finish.
    async (req) => {
      const resultsById = new Map(
        req.messages
          .filter((m) => m.role === 'tool')
          .map((m) => [m.toolCallId, m]),
      )

      assert.equal(resultsById.get('bad1').isError, true)
      assert.match(resultsById.get('bad1').content[0].text, /not a balanced boundary/)

      assert.equal(resultsById.get('bad2').isError, true)
      assert.match(resultsById.get('bad2').content[0].text, /protected \(current-user-request\)/)

      assert.equal(resultsById.get('bad3').isError, true)
      assert.match(resultsById.get('bad3').content[0].text, /not smaller than the selected span/)

      assert.equal(resultsById.get('ok1').isError, false)
      assert.match(resultsById.get('ok1').content[0].text, /Replaced seqs/)

      assert.equal(resultsById.get('bad4').isError, true)
      assert.match(resultsById.get('bad4').content[0].text, /not on the current working surface/)

      return { blocks: [{ type: 'text', text: 'All guardrails verified.' }] }
    },
  ]

  const { ctx, adapter, cleanup } = await bootRuntime(handlers)
  try {
    registerMockTools(ctx, verboseLog)
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      statusLine: false,
    }).await()

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-guardrails-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Test guardrails.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    await handle.dispose()
    if (adapter.handlerError) throw adapter.handlerError
    assert.equal(adapter.requests.length, handlers.length)
  } finally {
    await cleanup()
  }
})

test('grouped tool catalog summarizes MCP servers and package families with real names', () => {
  const catalog = buildToolCatalog([
    { name: 'pwsh', description: 'Run PowerShell.' },
    { name: 'bash', description: 'Run bash.' },
    { name: 'context', description: 'Inspect working memory.' },
    { name: 'run_code', description: 'PTC entry.' },
    { name: 'subagent', description: 'Delegate work.' },
    ...['exit_plan_mode', 'get_goal', 'create_goal', 'update_goal'].map(name => ({ name })),
    { name: 'team_task_create', description: 'Create a task.' },
    { name: 'team_task_list', description: 'List tasks.' },
    { name: 'mcp__browser-harness__click', description: 'Click a page element.' },
    { name: 'mcp__browser-harness__goto', description: 'Navigate to a URL.' },
    { name: 'mcp__cua-driver__screenshot', description: 'Capture screen.' },
    { name: 'ask_custom_tool', description: 'A custom capability.' },
  ], packageName => packageName === '@deepseek-ai/dsh-tool-agent-team' ? 'Team tools package.' : undefined)

  const names = catalog.groups.map(group => group.displayName)
  assert.deepEqual(names, [
    'MCP server: browser-harness',
    'MCP server: cua-driver',
    '@deepseek-ai/dsh-tool-agent-team',
    'ask_custom_tool',
  ])
  assert.deepEqual(catalog.groups.map(group => group.toolCount), [2, 1, 2, 1])
  assert.equal(catalog.groups[0].description, 'Tools provided by the browser-harness MCP server.')
  assert.equal(catalog.groups[2].description, 'Team tools package.')
  assert.equal(catalog.groups[3].description, 'A custom capability.')
  assert.deepEqual(catalog.groups[2].tools, ['team_task_create', 'team_task_list'])
})

test('group selection helpers toggle MCP prefixes and package tool names cleanly', () => {
  const { groups } = buildToolCatalog([
    { name: 'mcp__browser-harness__click', description: 'Click.' },
    { name: 'mcp__cua-driver__screenshot', description: 'Shot.' },
    { name: 'team_task_create', description: 'Create.' },
    { name: 'team_task_list', description: 'List.' },
  ])
  const mcpBrowser = groups.find(g => g.id === 'mcp:browser-harness')
  const mcpCua = groups.find(g => g.id === 'mcp:cua-driver')
  const team = groups.find(g => g.kind === 'package')

  assert.equal(isGroupSelected(mcpBrowser, []), false)
  let rules = applyGroupSelection([], groups, mcpBrowser.id, true)
  assert.deepEqual(rules, ['mcp__browser-harness__*'])
  assert.equal(isGroupSelected(mcpBrowser, rules), true)

  rules = applyGroupSelection(rules, groups, team.id, true)
  assert.deepEqual(rules, ['mcp__browser-harness__*', 'team_task_create', 'team_task_list'])
  assert.equal(isGroupSelected(team, rules), true)
  rules = applyGroupSelection(rules, groups, team.id, false)
  assert.deepEqual(rules, ['mcp__browser-harness__*'])

  // Legacy wildcard only expands when a single server is unchecked.
  assert.equal(isGroupSelected(mcpCua, ['mcp__*']), true)
  rules = applyGroupSelection(['mcp__*'], groups, mcpBrowser.id, false)
  assert.deepEqual(rules, ['mcp__cua-driver__*'])
  assert.equal(isGroupSelected(mcpBrowser, rules), false)
  assert.equal(isGroupSelected(mcpCua, rules), true)
})

test('settings client accesses freehandTools only inside its declared injection', () => {
  let definition
  runInNewContext(readFileSync(path.join(PKG_ROOT, 'lib/client.js'), 'utf8'), {
    window: { __ModuleLoader__: { load: value => { definition = value } } },
  })
  const react = {
    createElement: () => null,
    useEffect: () => {},
    useMemo: factory => factory(),
    useState: initial => [initial, () => {}],
    useSyncExternalStore: () => {},
  }
  const { apply, inject } = definition.factory(specifier => specifier === 'react'
    ? react
    : { SettingsForm: () => null, Switch: () => null })
  assert.deepEqual([...inject], ['slots', 'locale', 'configForms', 'remote'])

  let setup
  const ctx = {
    locale: { bind: () => key => key, register: () => {} },
    configForms: { get: () => ({}) },
    remote: new Proxy({}, {
      get() { throw new Error('cannot get property "remote.freehandTools" without inject') },
    }),
    effect: () => {},
    plugin: () => ({ dispose: async () => {} }),
    inject: (dependencies, callback) => {
      assert.deepEqual([...dependencies], ['slots', 'remote.freehandTools'])
      setup = callback
      return { dispose: async () => {} }
    },
  }
  assert.doesNotThrow(() => apply(ctx))
  assert.equal(typeof setup, 'function')

  const catalog = { catalog: async () => ({ groups: [] }) }
  const registrations = []
  const scope = {
    remote: { freehandTools: catalog },
    slots: {
      inject: (name, register) => register(),
      register: (descriptor, component) => registrations.push({ descriptor, component }),
    },
  }
  assert.doesNotThrow(() => setup(scope))
  assert.deepEqual(registrations.map(row => row.descriptor.name), ['settings.section', 'plugins.row.config'])
  assert.ok(registrations.every(row => row.descriptor.inject().catalog === catalog))
})

test('the installed DSH accepts the package manifest without a version exemption', () => {
  const manifest = JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'))
  assert.equal(evaluatePluginCompatibility(manifest), undefined)
})

test('cordis.patch.yml contains only package module names and one settings row', async () => {
  const patchRaw = readFileSync(path.join(PKG_ROOT, 'cordis.patch.yml'), 'utf8')
  assert.doesNotMatch(patchRaw, /browser\.js|freehand-client/)
  assert.doesNotMatch(patchRaw, /name:\s*['"]\.{1,2}\//)
  const rows = Include.parseEntryYaml
    ? Include.parseEntryYaml(patchRaw)
    : Include.entryListSchema
      ? null
      : null
  if (rows) {
    const settingsRows = rows.flatMap(r => r.insert ?? []).filter(r => r.id === 'freehand-settings')
    assert.equal(settingsRows.length, 1)
    assert.equal(settingsRows[0].name, '@minttttt/dsh-freehand')
  }
})
test('additionalTools exposes selected inherited tools while preserving the default Freehand surface', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    registerMockTools(ctx, 'probe output')
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      additionalTools: ['mock_shell'],
      statusLine: false,
    }).await()

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-additional-tools-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    try {
      const definitions = ctx.tools.getAll ? ctx.tools.getAll(handle.agent) : ctx.tools.definitions(handle.agent)
      const names = definitions.map((tool) => tool.name).sort()
      assert.deepEqual(names, ['context', 'mock_shell'])
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})
test('MCP wildcard exposes dynamic server tools while keeping unrelated tools hidden', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    registerMockTools(ctx, 'probe output')
    ctx.tools.register(defineTool({
      name: 'mcp__demo__search',
      description: 'A mock MCP server tool.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return 'mcp result' },
    }))
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      additionalTools: ['mcp__*'],
      statusLine: false,
    }).await()
    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-mcp-wildcard-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    try {
      const definitions = ctx.tools.getAll ? ctx.tools.getAll(handle.agent) : ctx.tools.definitions(handle.agent)
      assert.deepEqual(definitions.map(tool => tool.name).sort(), ['context', 'mcp__demo__search', 'mock_shell'])
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})
test('per-server MCP prefix rules expose only the selected MCP server on Freehand', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    const registerNamed = (name) => ctx.tools.register(defineTool({
      name,
      description: `Mock ${name}`,
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return 'ok' },
    }))
    for (const name of [
      'mcp__browser-harness__navigate',
      'mcp__browser-harness__click',
      'mcp__cua-driver__click',
    ]) registerNamed(name)

    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['context'],
      additionalTools: ['mcp__browser-harness__*'],
      statusLine: false,
    }).await()
    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-mcp-server-group-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    try {
      const definitions = ctx.tools.getAll ? ctx.tools.getAll(handle.agent) : ctx.tools.definitions(handle.agent)
      assert.deepEqual(definitions.map(tool => tool.name).sort(), [
        'context',
        'mcp__browser-harness__click',
        'mcp__browser-harness__navigate',
      ])
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})
test('optional PTC Freehand mode registers as a selectable preset and batches selected DSH tools through run_code', { skip: !FreehandPtcPlugin }, async () => {
  const { ctx, cleanup } = await bootRuntime([], { mountPresetRegistry: true, mountPtcRuntime: true })
  try {
    registerMockTools(ctx, 'probe output')
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    assert.equal(await registerFreehandPtcPreset(ctx), true)
    const roster = await ctx.agentPresets.list()
    const ptcPreset = roster.find((row) => row.id === 'freehand-ptc')
    assert.ok(ptcPreset, 'Freehand PTC preset should be registered')
    assert.equal(ptcPreset.broken, undefined, `Freehand PTC preset should be healthy: ${ptcPreset.broken}`)

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-ptc-integration-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
      setup: async (agentCtx) => { await ctx.agentPresets.mount(agentCtx, 'freehand-ptc') },
    })
    try {
      const visibleDefinitions = ctx.tools.getAll ? ctx.tools.getAll(handle.agent) : ctx.tools.definitions(handle.agent)
      assert.deepEqual(visibleDefinitions.map((tool) => tool.name), ['run_code'])
      const shellName = process.platform === 'win32' ? 'pwsh' : 'bash'
      const shellCommand = process.platform === 'win32' ? 'Write-Output probe' : 'printf probe'
      const code = `inspect(await tools.context({ action: "list" })); inspect(await tools["${shellName}"]({ command: ${JSON.stringify(shellCommand)}, description: "Run a probe command" }))`
      const result = await ctx.tools.execute({
        calls: [{
          type: 'tool-call',
          id: ToolCallId('ptc-integration-call'),
          name: 'run_code',
          arguments: JSON.stringify({
            code,
            description: 'List context and run probe',
          }),
        }],
        signal: new AbortController().signal,
        agent: handle.agent,
      })
      const output = result.results[0].result.content.map((block) => block.text ?? '').join('')
      assert.equal(result.results[0].result.isError, false, JSON.stringify(result.results[0].result.content))
      assert.match(output, /Working surface/)
      assert.match(output, /probe/)
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})

function toolDefinitions(ctx, agent) {
  return ctx.tools.getAll ? ctx.tools.getAll(agent) : ctx.tools.definitions(agent)
}

async function mountFreehandAgent(ctx, preset, sessionId) {
  return ctx.agents.create({
    sessionId: SessionId(sessionId),
    agentOptions: { provider: 'scripted', model: 'mock-model' },
    setup: async agentCtx => { await ctx.agentPresets.mount(agentCtx, preset) },
  })
}

async function ptcToolNames(ctx, agent) {
  const batch = await ctx.tools.execute({
    agent,
    signal: AbortSignal.timeout(15_000),
    calls: [{
      type: 'tool-call', id: ToolCallId('binding-probe'), name: 'run_code',
      arguments: JSON.stringify({ code: 'inspect(Object.keys(tools).sort().join(","))', description: 'List available bindings' }),
    }],
  })
  const { result } = batch.results[0]
  assert.equal(result.isError, false, JSON.stringify(result.content))
  return result.content[0].text.split('\n', 1)[0].trim().split(',')
}

const shell = process.platform === 'win32' ? 'pwsh' : 'bash'
const baseTools = ['context', shell].sort()
const webTools = [...baseTools, 'subagent', 'subagent_fork', 'list_subagent_models', 'list_agents', 'send_message', 'wait_agent'].sort()

async function saveSwitches(settings, changes) {
  for (const [key, value] of Object.entries(changes)) {
    updateVolatile(settings.effectiveConfig[key], { get: () => value })
  }
  const source = { [Context.filter]: owner => owner.fiber === settings }
  settings.ctx.emit(source, 'loader/volatile-update', Object.keys(changes).map(key => [key]))
  await new Promise(resolve => setImmediate(resolve))
}

function runCommand(ctx, agent, line) {
  return ctx.commands.execute(agent, line, [], AbortSignal.timeout(10_000))
}

const goalTools = ['create_goal', 'get_goal', 'update_goal']

test('native Freehand excludes global plugin prompts without restricting PTC provider guidance', async () => {
  const { ctx, adapter, cleanup, tmpDir } = await bootRuntime([
    async req => {
      const wire = textOfMessages(req.messages)
      assert.doesNotMatch(wire, /FOREIGN_PLUGIN_PROMPT/)
      assert.doesNotMatch(wire, /LATE_PLUGIN_PROMPT/)
      assert.doesNotMatch(wire, /SELECTED_PROVIDER_PROMPT/)
      assert.doesNotMatch(wire, /GLOBAL_PLAN_PROMPT/)
      const names = req.tools.map(tool => tool.name)
      assert.ok(names.includes('mcp__demo__search'))
      assert.ok(!names.includes('global_distraction'))
      return { blocks: [{ type: 'text', text: 'Done.' }] }
    },
    async req => {
      const wire = textOfMessages(req.messages)
      assert.doesNotMatch(wire, /FOREIGN_PLUGIN_PROMPT/)
      assert.doesNotMatch(wire, /LATE_PLUGIN_PROMPT/)
      assert.doesNotMatch(wire, /SELECTED_PROVIDER_PROMPT/)
      assert.doesNotMatch(wire, /GLOBAL_PLAN_PROMPT/)
      return { blocks: [{ type: 'text', text: 'Child ready.' }] }
    },
  ], { mountPresetRegistry: true, mountPtcRuntime: !!FreehandPtcPlugin })
  try {
    await ctx.plugin(GoalService).await()
    await ctx.plugin(SubagentRuntime).await()
    await ctx.plugin(SpawnInProcess).await()
    registerMockTools(ctx, 'probe output')
    ctx.tools.register(defineTool({
      name: 'mcp__demo__search',
      description: 'A selected provider tool.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      async execute() { return 'selected result' },
    }))
    ctx.systemPrompt.section({
      name: 'test:foreign-policy',
      order: 2950,
      text: 'FOREIGN_PLUGIN_PROMPT',
      replacement: 'CUSTOM_FOREIGN_REPLACEMENT',
    })
    for (const [name, text] of [
      ['mcp:demo', 'SELECTED_PROVIDER_PROMPT'],
      ['plan:policy', 'GLOBAL_PLAN_PROMPT'],
    ]) {
      ctx.systemPrompt.section({ name, order: 2950, text })
    }
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    const settings = await ctx.plugin(FreehandSettingsPlugin, {
      id: 'freehand',
      plugins: [],
      additionalTools: ['mcp__demo__*'],
      enablePlan: true,
      enableGoal: true,
      enableSubagents: true,
    }).await()
    if (FreehandPtcPlugin) await registerFreehandPtcPreset(ctx)
    const native = await mountFreehandAgent(ctx, 'freehand', 'native-prompt-isolation')
    const ptc = FreehandPtcPlugin && await mountFreehandAgent(ctx, 'freehand-ptc', 'ptc-prompt-isolation')
    const other = await mountFreehandAgent(ctx, 'standard', 'standard-prompt-isolation')
    try {
      ctx.systemPrompt.section({ name: 'test:late-policy', order: 2951, text: 'LATE_PLUGIN_PROMPT' })
      const sectionNames = async agent => (await ctx.systemPrompt.assemble({ scope: agent, agent })).sections.map(section => section.name)
      const promptText = async agent => (await ctx.systemPrompt.assemble({ scope: agent, agent })).sections.map(section => section.text).join('\n')
      const nativeNames = await sectionNames(native.agent)
      assert.doesNotMatch(await promptText(native.agent), /FOREIGN_PLUGIN_PROMPT|LATE_PLUGIN_PROMPT|SELECTED_PROVIDER_PROMPT/)
      assert.ok(nativeNames.includes('plan:policy'))
      // DSH 0.2 exposes no plan:status section; newer runtimes do.
      if ((await sectionNames(other.agent)).includes('plan:status')) assert.ok(nativeNames.includes('plan:status'))
      assert.ok(nativeNames.includes('tool:goal'))
      // Enabled core capabilities keep their own guidance: the persona, the
      // platform shell, and delegation. Only foreign providers are filtered.
      assert.match(await promptText(native.agent), /Freehand agent/)
      const shellSection = process.platform === 'win32' ? 'tool:pwsh' : 'tool:bash'
      assert.ok(nativeNames.includes(shellSection))
      assert.match(await promptText(native.agent), /exit code/)
      assert.ok(nativeNames.includes('tool:subagent'))
      const nativePrompt = await promptText(native.agent)
      assert.match(nativePrompt, /delegations/)
      if (ptc) {
        const ptcNames = await sectionNames(ptc.agent)
        assert.ok(ptcNames.includes('test:foreign-policy'))
        assert.ok(ptcNames.includes('test:late-policy'))
        assert.ok(ptcNames.includes('mcp:demo'))
      }
      const otherNames = await sectionNames(other.agent)
      assert.ok(otherNames.includes('test:foreign-policy'))
      assert.ok(otherNames.includes('test:late-policy'))
      assert.ok(otherNames.includes('mcp:demo'))

      // Admit the foreign text in Standard without starting a turn, then
      // verify the native transition cannot leak its custom replacement.
      const admitted = await ctx.systemPrompt.assemble({
        scope: other.agent, agent: other.agent, session: other.agent.session,
      })
      // DSH 0.2 renders each prompt per request and exposes no durable admission.
      const hasAdmission = typeof admitted.systemUpdates === 'function'
      if (hasAdmission) {
        for (const { message, intent } of admitted.systemUpdates(false)) {
          other.agent.session.append('system/message', { turn: 1, step: 1, message }, intent)
        }
      }
      await ctx.agentPresets.select(other.agent, 'freehand')
      assert.doesNotMatch(await promptText(other.agent), /FOREIGN_PLUGIN_PROMPT|LATE_PLUGIN_PROMPT|SELECTED_PROVIDER_PROMPT/)
      if (hasAdmission) {
        const transitioned = await ctx.systemPrompt.assemble({
          scope: other.agent, agent: other.agent, session: other.agent.session,
        })
        const updates = transitioned.systemUpdates(false)
        const updateText = updates.map(write => textOfMessages([write.message])).join('\n')
        assert.doesNotMatch(updateText, /FOREIGN_PLUGIN_PROMPT|CUSTOM_FOREIGN_REPLACEMENT/)
        const foreignUpdate = updates.flatMap(write => write.message.source.sections ?? [])
          .find(section => section.name === 'test:foreign-policy')
        assert.ok(foreignUpdate)
        assert.match(updateText, /An earlier inherited instruction no longer applies\./)
        assert.ok(Array.isArray(foreignUpdate.noticeIndex))
      }
      await ctx.agentPresets.select(other.agent, 'standard')
      const restoredNames = await sectionNames(other.agent)
      assert.ok(restoredNames.includes('test:foreign-policy'))
      assert.ok(restoredNames.includes('test:late-policy'))
      assert.ok(restoredNames.includes('mcp:demo'))

      // A global core-named section must not leak when the corresponding
      // native feature is disabled but another feature keeps complete=false.
      await saveSwitches(settings, { enablePlan: false })
      assert.doesNotMatch(await promptText(native.agent), /GLOBAL_PLAN_PROMPT/)
      if (ptc) assert.match(await promptText(ptc.agent), /GLOBAL_PLAN_PROMPT/)

      native.agent.followup(createUserMessage({
        content: [{ type: 'text', text: 'Check the native prompt surface.' }],
        source: { kind: 'user' },
      }))
      await native.agent.whenIdle()
      if (adapter.handlerError) throw adapter.handlerError
      assert.equal(adapter.requests.length, 1)

      const child = await ctx.subagents.startActivation({
        parent: native.agent, provider: 'spawn', cwd: tmpDir, delivery: 'caller',
        prompt: [{ type: 'text', text: 'Check the delegated prompt surface.' }],
        label: 'Check child prompt isolation', signal: AbortSignal.timeout(15_000),
      })
      try {
        const result = await child.result
        assert.equal(result.stopReason, 'completed', result.diagnostic)
        assert.equal(adapter.requests.length, 2)
      } finally {
        await child.dispose()
      }
    } finally {
      await other.dispose()
      await ptc?.dispose()
      await native.dispose()
    }
  } finally {
    await cleanup()
  }
})
test('plan and goal switches independently update live native and PTC sessions, leaving other presets alone', async () => {
  const { ctx, cleanup } = await bootRuntime([], { mountPresetRegistry: true, mountPtcRuntime: !!FreehandPtcPlugin })
  try {
    await ctx.plugin(GoalService).await()
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    const settings = await ctx.plugin(FreehandSettingsPlugin, { id: 'freehand', plugins: [] }).await()
    if (FreehandPtcPlugin) await registerFreehandPtcPreset(ctx)
    const native = await mountFreehandAgent(ctx, 'freehand', 'native-switches')
    const ptc = FreehandPtcPlugin && await mountFreehandAgent(ctx, 'freehand-ptc', 'ptc-switches')
    const other = await mountFreehandAgent(ctx, 'standard', 'standard-switches')
    try {
      const agents = [native.agent, ...(ptc ? [ptc.agent] : [])]
      const names = agent => agent === ptc?.agent ? ptcToolNames(ctx, agent) : toolDefinitions(ctx, agent).map(t => t.name).sort()
      const commands = agent => ctx.commands.list(agent).map(c => c.name).filter(name => ['plan', 'goal'].includes(name)).sort()
      const sections = async agent => (await ctx.systemPrompt.assemble({ scope: agent, agent })).sections
      for (const agent of agents) {
        assert.deepEqual(commands(agent), [])
        assert.deepEqual(await names(agent), baseTools)
      }
      assert.equal((await sections(native.agent)).length, 1)
      await saveSwitches(settings, { enablePlan: true })
      for (const agent of agents) {
        assert.deepEqual(commands(agent), ['plan'])
        assert.equal((await runCommand(ctx, agent, '/plan')).result.kind, 'success')
        assert.deepEqual(await names(agent), [...baseTools, 'exit_plan_mode'].sort())
        assert.match((await sections(agent)).find(s => s.name === 'plan:policy').text, /exit_plan_mode/)
      }
      await saveSwitches(settings, { enableGoal: true })
      for (const agent of agents) {
        assert.deepEqual(commands(agent), ['goal', 'plan'])
        assert.deepEqual(await names(agent), [...baseTools, ...goalTools, 'exit_plan_mode'].sort())
        assert.equal((await runCommand(ctx, agent, '/plan off')).result.kind, 'success')
        assert.equal((await runCommand(ctx, agent, '/goal Verify all tests')).result.kind, 'success')
        assert.equal(ctx.goals.get(agent).activation, 'armed')
        assert.ok((await sections(agent)).some(s => s.name === 'tool:goal'))
      }
      assert.deepEqual(commands(other.agent), [])
      assert.deepEqual(await names(other.agent), [])
      assert.equal(ctx.get('planMode'), undefined)
      for (const entry of ctx.agentPresets.inspectCompositions()) assert.deepEqual(entry.leakedServices, [])
      ctx.goals.create(other.agent, { objective: 'Different preset' })
      await saveSwitches(settings, { enablePlan: false })
      for (const agent of agents) {
        assert.deepEqual(commands(agent), ['goal'])
        assert.deepEqual(await names(agent), [...baseTools, ...goalTools].sort())
        assert.equal((await sections(agent)).some(s => s.name === 'plan:policy'), false)
        assert.equal(ctx.goals.get(agent).activation, 'armed')
      }
      await saveSwitches(settings, { enableGoal: false })
      for (const agent of agents) {
        assert.deepEqual(commands(agent), [])
        assert.deepEqual(await names(agent), baseTools)
        assert.equal(ctx.goals.get(agent).activation, 'disarmed')
        assert.equal(ctx.goals.get(agent).objective, 'Verify all tests')
        assert.equal((await sections(agent)).some(s => s.name === 'tool:goal'), false)
      }
      assert.equal(ctx.goals.get(other.agent).activation, 'armed')
      assert.equal((await sections(native.agent)).length, 1)
      // The host can still change an existing goal even though its command and
      // model tools are hidden. That must not bypass the disabled continuation.
      for (const agent of agents) {
        const ref = ctx.goals.get(agent)
        ctx.goals.resume(agent, ref)
        assert.equal(ctx.goals.get(agent).activation, 'disarmed')
      }
      await saveSwitches(settings, { enableGoal: true, enablePlan: true })
      for (const agent of agents) {
        assert.deepEqual(commands(agent), ['goal', 'plan'])
        assert.equal(ctx.goals.get(agent).activation, 'disarmed')
        assert.equal((await runCommand(ctx, agent, '/goal resume')).result.kind, 'success')
      }
      await saveSwitches(settings, { enableGoal: false })
      await ctx.agentPresets.select(other.agent, 'freehand')
      assert.equal(ctx.goals.get(other.agent).activation, 'disarmed')
      assert.equal(ctx.goals.get(other.agent).objective, 'Different preset')
    } finally {
      await other.dispose()
      await ptc?.dispose()
      await native.dispose()
    }
  } finally {
    await cleanup()
  }
})

async function waitForGoal(ctx, agent, phase) {
  const deadline = Date.now() + 15_000
  while (ctx.goals.get(agent)?.phase !== phase) {
    assert.ok(Date.now() < deadline, `Timed out waiting for goal phase ${phase}`)
    await new Promise(resolve => setImmediate(resolve))
  }
  await agent.whenIdle()
}
test('goal driver resumes safely', async () => {
  const created = []
  const completed = []
  const handlers = [
    () => ({ blocks: [{ type: 'tool-call', id: 'goal-create', name: 'create_goal', arguments: { objective: 'Complete the integration check', max_goal_rounds: 2 } }] }),
    () => ({ blocks: [{ type: 'tool-call', id: 'plan-exit', name: 'exit_plan_mode', arguments: { plan: '# Integration plan\\n1. Verify the behavior.' } }] }),
    (_request, index) => ({ blocks: [{ type: 'text', text: `Initial work ${index}` }] }),
    () => ({ blocks: [{ type: 'tool-call', id: 'goal-read', name: 'get_goal', arguments: {} }] }),
    () => ({ blocks: [{ type: 'tool-call', id: 'goal-finish', name: 'update_goal', arguments: { goal_id: created[0].id, revision: created[0].revision, action: 'complete' } }] }),
    () => ({ blocks: [{ type: 'text', text: 'Goal complete.' }] }),
  ]
  const { ctx, adapter, cleanup } = await bootRuntime(handlers, { mountPresetRegistry: true })
  ctx.on('user-questions/request', async request => ({ answers: request.questions.map(q => ({ id: q.id, selected: [q.options[0].label] })) }))
  try {
    await ctx.plugin(GoalService).await()
    await ctx.plugin(GoalRoundDriver).await()
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    const settings = await ctx.plugin(FreehandSettingsPlugin, { id: 'freehand', plugins: [], enablePlan: true, enableGoal: true }).await()
    ctx.on('goal/changed', ({ change }) => {
      if (change.operation === 'create') created.push(change.goal)
      if (change.operation === 'complete') completed.push(change.goal)
    })
    const handle = await mountFreehandAgent(ctx, 'freehand', 'real-goal-plan-flow')
    const { agent } = handle
    try {
      await runCommand(ctx, agent, '/plan')
      // This model turn submits and approves exit_plan_mode.
      agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Perform the integration check.' }], source: { kind: 'user' } }))
      await waitForGoal(ctx, agent, 'complete')
assert.equal(adapter.requests.length, 6, JSON.stringify(adapter.requests.map(r => r.messages.at(-1))))
      const toolResults = adapter.requests.flatMap(r => r.messages.filter(m => m.role === 'tool')).map(m => m.content.map(b => b.text).join(''))
      assert.ok(toolResults.some(text => text.includes('Plan approved')), JSON.stringify(toolResults))
      assert.equal(created.length, 1)
      assert.equal(completed.length, 1)
      assert.equal(ctx.goals.get(agent).phase, 'complete')
      assert.equal(adapter.requests[0].tools.map(t => t.name).includes('create_goal'), true)
      const goalRound = adapter.requests.find(request => textOfMessages(request.messages).includes('<goal_round>')).messages.find(m => m.content?.some(b => b.type === 'text' && b.text.includes('<goal_round>')))
      assert.ok(goalRound, 'A persisted goal must schedule a model-visible continuation')
      assert.equal(adapter.requests[4].tools.map(t => t.name).includes('update_goal'), true)
      assert.match(adapter.requests[5].messages.at(-1).content.map(b => b.text).join(''), /<goal_complete>/)
      await saveSwitches(settings, { enableGoal: false, enablePlan: false })
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})

test('PTC creates and completes a goal through run_code and an automatic round', { skip: !FreehandPtcPlugin }, async () => {
  const { ctx, adapter, cleanup } = await bootRuntime([
    () => ({ blocks: [{ type: 'tool-call', id: 'ptc-create', name: 'run_code', arguments: { code: 'inspect(await tools.create_goal({ objective: "PTC goal", max_goal_rounds: 1 }))', description: 'Create a goal' } }] }),
    () => ({ blocks: [{ type: 'text', text: 'Created.' }] }),
    () => ({ blocks: [{ type: 'tool-call', id: 'ptc-read', name: 'run_code', arguments: { code: 'inspect(await tools.get_goal({}))', description: 'Read the goal' } }] }),
    () => ({ blocks: [{ type: 'tool-call', id: 'ptc-complete', name: 'run_code', arguments: { code: 'const goal = (await tools.get_goal({})).goal; inspect(await tools.update_goal({ goal_id: goal.id, revision: goal.revision, action: "complete" }))', description: 'Complete the goal' } }] }),
    () => ({ blocks: [{ type: 'text', text: 'Complete.' }] }),
  ], { mountPresetRegistry: true, mountPtcRuntime: true })
  try {
    await ctx.plugin(GoalService).await()
    await ctx.plugin(GoalRoundDriver).await()
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    await ctx.plugin(FreehandSettingsPlugin, { id: 'freehand', plugins: [], enableGoal: true }).await()
    await registerFreehandPtcPreset(ctx)
    const handle = await mountFreehandAgent(ctx, 'freehand-ptc', 'ptc-goal-execution')
    try {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text: 'Create and finish a PTC goal.' }], source: { kind: 'user' } }))
      await waitForGoal(ctx, handle.agent, 'complete')
      assert.equal(adapter.requests.length, 5)
      assert.equal(adapter.requests[0].tools.map(t => t.name).join(','), 'run_code')
      const events = handle.agent.session.snapshotEvents()
      for (const name of ['create_goal', 'get_goal', 'update_goal']) {
        const event = events.find(event => event.type === 'tool/ptc-dispatch' && event.data.name === name)
        assert.equal(event?.data.isError, false, `PTC ${name} failed: ${JSON.stringify(event)}`)
      }
      for (const request of adapter.requests) {
        const prompt = textOfMessages(request.messages)
        assert.match(prompt, /create_goal/)
        assert.match(prompt, /update_goal/)
      }
      assert.match(adapter.requests[2].messages.find(m => m.content?.some(b => b.text?.includes('<goal_round>'))).content[0].text, /Round: 1\/1/)
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})

for (const preset of ['freehand', 'freehand-ptc']) {
  const ptc = preset === 'freehand-ptc'
  test(`${preset} offers Web delegation to parent and spawned child only when enabled`, { skip: ptc && !FreehandPtcPlugin }, async () => {
    const { ctx, adapter, cleanup, tmpDir } = await bootRuntime([
      () => ({ blocks: [{ type: 'text', text: 'Child ready.' }] }),
    ], { mountPresetRegistry: true, mountPtcRuntime: ptc })
    try {
      // The Web host supplies backends. Its delegation tools belong to individual presets.
      await ctx.plugin(SubagentRuntime).await()
      await ctx.plugin(SpawnInProcess).await()
      const fork = await ctx.plugin(ForkInProcess).await()
      registerMockTools(ctx, 'unselected')
      await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
      const settings = await ctx.plugin(FreehandSettingsPlugin, { id: 'freehand', plugins: [] }).await()
      if (ptc) await registerFreehandPtcPreset(ctx)
      const parent = await mountFreehandAgent(ctx, preset, `${preset}-parent`)
      try {
        const names = () => ptc
          ? ptcToolNames(ctx, parent.agent)
          : toolDefinitions(ctx, parent.agent).map(tool => tool.name).sort()
        assert.deepEqual(await names(), baseTools)
        const update = enabled => saveSwitches(settings, { enableSubagents: enabled })
        await update(true)
        assert.deepEqual(await names(), webTools)
        assert.equal(toolDefinitions(ctx).some(tool => tool.name === 'subagent'), false)
        const child = await ctx.subagents.startActivation({
          parent: parent.agent, provider: 'spawn', cwd: tmpDir, delivery: 'caller',
          prompt: [{ type: 'text', text: 'Report readiness.' }], label: 'Check child tools', signal: AbortSignal.timeout(15_000),
        })
        try {
          const result = await child.result
          assert.equal(result.stopReason, 'completed', result.diagnostic)
          const [request] = adapter.requests
          assert.deepEqual(request.tools.map(tool => tool.name).sort(), ptc ? ['run_code'] : webTools)
          if (ptc) {
            const prompt = textOfMessages(request.messages)
            if (prompt.includes('declare const tools')) {
              for (const name of webTools) assert.ok(prompt.includes(`${name}:`), `Missing SDK declaration for ${name}`)
            } else {
              // DSH 0.4 gives each binding its own TypeScript signature.
              const bindings = Array.from(prompt.matchAll(/^tools\.(\w+): \(args:/gm), match => match[1])
              assert.deepEqual(bindings.sort(), webTools)
            }
            assert.doesNotMatch(prompt, /global_distraction|interrupt_agent/)
          }
        } finally {
          await child.dispose()
        }
        await fork.dispose()
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(await names(), webTools.filter(name => name !== 'subagent_fork'))
        await ctx.plugin(ForkInProcess).await()
        await new Promise(resolve => setImmediate(resolve))
        assert.deepEqual(await names(), webTools)
        await update(false)
        assert.deepEqual(await names(), baseTools)
      } finally {
        await parent.dispose()
      }
    } finally {
      await cleanup()
    }
  })
}

test('Freehand preserves a host that deliberately offers only the spawn tool', async () => {
  const { ctx, cleanup } = await bootRuntime([], { mountPresetRegistry: true })
  try {
    await ctx.plugin(SubagentRuntime).await()
    await ctx.plugin(SpawnInProcess).await()
    await ctx.plugin(SubagentTool, { provider: 'spawn', toolName: 'subagent' }).await()
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    await ctx.plugin(FreehandSettingsPlugin, { id: 'freehand', plugins: [], enableSubagents: true }).await()
    const parent = await mountFreehandAgent(ctx, 'freehand', 'host-delegation')
    try {
      const tools = toolDefinitions(ctx, parent.agent)
      assert.deepEqual(tools.map(tool => tool.name).sort(), [...baseTools, 'subagent'].sort())
      assert.equal(tools.find(tool => tool.name === 'subagent'), toolDefinitions(ctx).find(tool => tool.name === 'subagent'))
    } finally {
      await parent.dispose()
    }
  } finally {
    await cleanup()
  }
})

test('PTC refreshes late host delegation and selected MCP bindings on registration and removal', { skip: !FreehandPtcPlugin }, async () => {
  const { ctx, cleanup } = await bootRuntime([], { mountPresetRegistry: true, mountPtcRuntime: true })
  try {
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()
    await ctx.plugin(FreehandSettingsPlugin, {
      id: 'freehand', plugins: [], enableSubagents: true, additionalTools: ['mcp__demo__*'],
    }).await()
    await registerFreehandPtcPreset(ctx)
    const parent = await mountFreehandAgent(ctx, 'freehand-ptc', 'late-ptc-parent')
    try {
      const names = () => ptcToolNames(ctx, parent.agent)
      assert.deepEqual(await names(), baseTools)
      const remove = ['subagent', 'mcp__demo__read', 'mcp__other__read'].map(name => ctx.tools.register(defineTool({
        name, description: `Late ${name}`, parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() { return 'ok' },
      })))
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(await names(), [...baseTools, 'subagent', 'mcp__demo__read'].sort())
      for (const dispose of remove) dispose()
      await new Promise(resolve => setImmediate(resolve))
      assert.deepEqual(await names(), baseTools)
    } finally {
      await parent.dispose()
    }
  } finally {
    await cleanup()
  }
})

test('enableSubagents admits the complete delegation tool family as one capability', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    registerMockTools(ctx, 'probe output')
    for (const name of ['subagent', 'subagent_fork', 'list_subagent_models', 'list_agents', 'send_message', 'interrupt_agent', 'wait_agent']) {
      ctx.tools.register(defineTool({
        name,
        description: `Mock ${name} delegation capability.`,
        parameters: {},
        output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
        async execute() { return 'ok' },
      }))
    }
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      enableSubagents: true,
      statusLine: false,
    }).await()

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-subagent-toggle-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    try {
      const definitions = ctx.tools.getAll ? ctx.tools.getAll(handle.agent) : ctx.tools.definitions(handle.agent)
      const names = definitions.map((tool) => tool.name).sort()
      assert.deepEqual(names, [
        'context',
        'interrupt_agent',
        'list_agents',
        'list_subagent_models',
        'mock_shell',
        'send_message',
        'subagent',
        'subagent_fork',
        'wait_agent',
      ])
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})
test('enableSubagents admits delegation tools that register after the Freehand agent starts', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    registerMockTools(ctx, 'probe output')
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      enableSubagents: true,
      statusLine: false,
    }).await()
    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-late-subagent-tools-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    try {
      const names = [
        'subagent', 'subagent_fork', 'list_subagent_models', 'list_agents',
        'send_message', 'interrupt_agent', 'wait_agent',
      ]
      for (const name of names) {
        ctx.tools.register(defineTool({
          name,
          description: `Late mock ${name}.`,
          parameters: {},
          output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
          async execute() { return 'ok' },
        }))
      }
      await new Promise(resolve => setTimeout(resolve, 25))
      const definitions = ctx.tools.getAll ? ctx.tools.getAll(handle.agent) : ctx.tools.definitions(handle.agent)
      const visible = new Set(definitions.map(tool => tool.name))
      for (const name of names) assert.equal(visible.has(name), true, `${name} should become visible after late registration`)
    } finally {
      await handle.dispose()
    }
  } finally {
    await cleanup()
  }
})
test('preset composition: cordis.patch.yml loads cleanly into AgentPresetRegistry with zero leaks and scopes tools across create + switch', async () => {
  const { ctx, cleanup } = await bootRuntime([], { mountPresetRegistry: true })
  try {
    // Register a global tool that `standard` inherits and `freehand` must hide.
    ctx.tools.register(defineTool({
      name: 'global_host_tool',
      description: 'A global host tool.',
      parameters: {},
      output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
      async execute() { return 'ok' },
    }))

    // Register a minimal `standard` preset plus our REAL `cordis.patch.yml` Freehand preset!
    await ctx.plugin(AgentPresetPlugin, { id: 'standard', name: 'Standard', plugins: [] }).await()

    const patchRaw = readFileSync(path.join(PKG_ROOT, 'cordis.patch.yml'), 'utf8')
    const parsedPatch = Include.parseEntryYaml
      ? Include.parseEntryYaml(patchRaw)
      : (await import('js-yaml')).load(patchRaw, { schema: Include.entryListSchema })
    const presetRow = parsedPatch.flatMap(row => row.insert ?? []).find(row => row.id === 'freehand-settings')
    assert.equal(presetRow.id, 'freehand-settings')
    assert.equal(presetRow.name, '@minttttt/dsh-freehand')

    await ctx.plugin(FreehandSettingsPlugin, presetRow.config).await()

    // Verify preset roster & zero leaked services / zero broken diagnostics.
    const roster = await ctx.agentPresets.list()
    const freehandEntry = roster.find((row) => row.id === 'freehand')
    assert.ok(freehandEntry, 'freehand preset should be registered')
    assert.equal(freehandEntry.broken, undefined, `freehand preset should have zero activation errors: ${freehandEntry.broken}`)

    const inspections = ctx.agentPresets.inspectCompositions()
    const freehandInspection = inspections.find((item) => item.id === 'freehand')
    assert.ok(freehandInspection)
    assert.deepEqual(freehandInspection.leakedServices, [], 'freehand preset must leak zero services globally')

    const expectedTools = ['context', process.platform === 'win32' ? 'pwsh' : 'bash'].sort()

    // 1. Agent created directly on `freehand` sees ONLY platform shell + `context`.
    const freehandHandle = await ctx.agents.create({
      sessionId: SessionId('preset-direct-freehand'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, 'freehand')
      },
    })
    const toolsFor = (agent) => ctx.tools.getAll ? ctx.tools.getAll(agent) : ctx.tools.definitions(agent)
    const toolNames = (agent) => toolsFor(agent).map((tool) => tool.name).sort()
    assert.deepEqual(toolNames(freehandHandle.agent), expectedTools)
    // The backend is isolated inside the preset. A stale edit must reach its span validation.
    const context = toolsFor(freehandHandle.agent).find((tool) => tool.name === 'context')
    const missing = freehandHandle.agent.session.seq + 100
    await assert.rejects(context.execute(
      { action: 'replace', start: missing, end: missing, note: 'unreachable' },
      { agent: freehandHandle.agent, signal: new AbortController().signal },
    ), /not on the current working surface/)
    await freehandHandle.dispose()

    // 2. Blank agent starts on `standard` (sees global_host_tool), switches to `freehand`
    //    (hides global_host_tool, exposes shell + context), then switches back to `standard`!
    const switchHandle = await ctx.agents.create({
      sessionId: SessionId('preset-switch-blank'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
      setup: async (agentCtx) => {
        await ctx.agentPresets.mount(agentCtx, 'standard')
      },
    })
    assert.deepEqual(
      toolNames(switchHandle.agent),
      ['global_host_tool'],
    )

    await ctx.agentPresets.select(switchHandle.agent, 'freehand')
    assert.deepEqual(
      toolNames(switchHandle.agent),
      expectedTools,
    )

    await ctx.agentPresets.select(switchHandle.agent, 'standard')
    assert.deepEqual(
      toolNames(switchHandle.agent),
      ['global_host_tool'],
    )
    await switchHandle.dispose()
  } finally {
    await cleanup()
  }
})

test('default compaction policy matches the official-style automatic guard', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    await ctx.plugin(FreehandCompactionEngine).await()
    const config = ctx.compaction.config
    assert.equal(config.auto, true)
    assert.equal(config.thresholdRatio, 0.9)
    assert.equal(config.headroomTokens, 16_384)
    assert.equal(config.retainTokens, 20_000)
    if ('retainTail' in config) assert.equal(config.retainTail, true)
    // DSH 0.4 reserves a quarter of the available headroom for estimation error.
    if ('minSummaryTokens' in config) assert.ok(config.minSummaryTokens <= config.headroomTokens * 0.75)
  } finally {
    await cleanup()
  }
})

test('compaction respects per-model summary budgets and explicit retention settings', async () => {
  const { ctx, cleanup } = await bootRuntime([])
  try {
    const fields = FreehandCompactionEngine.Config.dict
    await ctx.plugin(FreehandCompactionEngine, {
      retainRatio: 0.1,
      ...(fields?.retainTail && { retainTail: false }),
      modelPolicies: [
        { provider: 'scripted', model: 'limited', maxTokens: 512 },
        { provider: 'scripted', model: 'small', headroomTokens: 4096 },
        { provider: 'scripted', model: 'custom', ...(fields?.minSummaryTokens && { minSummaryTokens: 2000 }) },
      ],
    }).await()
    const config = ctx.compaction.config
    assert.equal(config.retainRatio, 0.1)
    assert.equal(config.retainTokens, undefined)
    if (fields?.retainTail) assert.equal(config.retainTail, false)
    if (fields?.minSummaryTokens) {
      assert.deepEqual(config.modelPolicies.map(model => model.minSummaryTokens), [512, 3072, 2000])
    }
  } finally {
    await cleanup()
  }
})

test('default pressure guard summarizes older turns and keeps the latest turn verbatim', async () => {
  const older = 'old evidence '.repeat(20_000)
  const recent = 'recent evidence '.repeat(7_000)
  const reply = text => ({ blocks: [{ type: 'text', text }] })
  const { ctx, adapter, cleanup } = await bootRuntime([
    () => reply('First pass complete.'),
    () => reply('Second pass complete.'),
    req => {
      assert.equal(req.purpose, 'compaction')
      assert.ok(textOfMessages(req.messages).includes(older))
      return reply('First pass summarized.')
    },
    req => {
      const text = textOfMessages(req.messages)
      assert.ok(text.includes('First pass summarized.'))
      assert.ok(!text.includes('old evidence'))
      assert.ok(req.messages.some(message => message.role === 'user' && message.content[0]?.text === recent))
      assert.ok(text.includes('Second pass complete.'))
      return reply('Done.')
    },
  ])
  try {
    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-default-guard'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    const turn = async text => {
      handle.agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))
      await handle.agent.whenIdle()
      if (adapter.handlerError) throw adapter.handlerError
    }
    await turn(older)
    await turn(recent)
    await ctx.plugin(FreehandCompactionEngine).await()
    await turn('Finish the investigation.')
    assert.equal(adapter.requests.length, 4)
    await handle.dispose()
  } finally {
    await cleanup()
  }
})

test('automatic pressure guard compacts at 90% before the next model request', async () => {
  const verboseLog = makeVerboseTestLog().repeat(5)
  let compactionCalls = 0

  const handlers = [
    // Build a completed noisy exchange before enabling the pressure listener.
    async () => ({
      blocks: [{ type: 'tool-call', id: 'p1', name: 'mock_shell', arguments: { command: 'npm test' } }],
    }),
    async () => ({ blocks: [{ type: 'text', text: 'Stage one complete.' }] }),
    // With pressure already above 90%, the next pre-step must summarize first.
    async (req) => {
      assert.equal(req.purpose, 'compaction')
      compactionCalls += 1
      return {
        blocks: [{ type: 'text', text: 'Condensed completed test investigation; preserved failure paths and root cause.' }],
      }
    },
    // The next ordinary request must contain the compacted checkpoint, not the noisy log.
    async (req) => {
      const wireText = textOfMessages(req.messages)
      assert.match(wireText, /Condensed completed test investigation/)
      assert.doesNotMatch(wireText, /test_fixture_case_02/)
      assert.doesNotMatch(wireText, /UNIQUE_MARKER_XYZ_184/)
      assert.ok(
        JSON.stringify(req.messages).length < JSON.stringify(adapter.requests[2].messages).length,
        'compacted request should be smaller than the pre-compaction request',
      )
      return { blocks: [{ type: 'text', text: 'Pressure guard passed.' }] }
    },
  ]

  const { ctx, adapter, cleanup } = await bootRuntime(handlers, { contextWindow: 5_000 })
  try {
    registerMockTools(ctx, verboseLog)
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      statusLine: true,
    }).await()

    const sessionId = SessionId('freehand-pressure-guard-1')
    const handle = await ctx.agents.create({
      sessionId,
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Analyze the noisy test failures.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError

    // Enable the guard with completed history already above 90%. No auto/threshold
    // overrides: the Freehand defaults must enable automatic pressure compaction.
    await ctx.plugin(FreehandCompactionEngine, { headroomTokens: 100, retainTokens: 0 }).await()
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Continue.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError

    assert.equal(compactionCalls, 1)
    assert.equal(adapter.requests.length, 4)
    const records = await ctx.sessionQuery.listEvents(sessionId)
    assert.ok(records.some((event) => event.type === 'compaction/start'))
    assert.ok(records.some((event) => event.type === 'compaction/summary'))
    assert.ok(records.some((event) => event.type === 'compaction/end'))
    const measurement = ctx.tokenMeter.measure(handle.agent.session)
    assert.ok(
      measurement.totalTokens < 4_500,
      `expected compacted context below 90% threshold, got ${measurement.totalTokens}`,
    )
    await handle.dispose()
  } finally {
    await cleanup()
  }
})

test('cascading replacement: a second replace can consolidate an earlier context-note (higher seq) together with later exchanges', async () => {
  const verboseLog = makeVerboseTestLog()
  let firstCheckpointSeq = null

  const handlers = [
    // Stage 1: noisy shell command #1
    async () => ({ blocks: [{ type: 'tool-call', id: 's1', name: 'mock_shell', arguments: { command: 'stage 1' } }] }),
    // List -> replace stage 1
    async () => ({ blocks: [{ type: 'tool-call', id: 'l1', name: 'context', arguments: { action: 'list' } }] }),
    async (req) => {
      const m = req.messages.at(-1).content[0].text.match(/start=(\d+), end=(\d+) \(2 items.*mock_shell/)
      assert.ok(m)
      return {
        blocks: [{
          type: 'tool-call',
          id: 'r1',
          name: 'context',
          arguments: { action: 'replace', start: Number(m[1]), end: Number(m[2]), note: 'Stage 1 complete: fixture failure isolated.' },
        }],
      }
    },
    // Stage 2: noisy shell command #2
    async (req) => {
      const m = req.messages.at(-1).content[0].text.match(/context note at seq (\d+)/)
      assert.ok(m)
      firstCheckpointSeq = Number(m[1])
      return { blocks: [{ type: 'tool-call', id: 's2', name: 'mock_shell', arguments: { command: 'stage 2' } }] }
    },
    // List again: notice firstCheckpointSeq is numerically GREATER than the earlier `l1` seq, yet appears BEFORE it on the surface!
    async () => ({ blocks: [{ type: 'tool-call', id: 'l2', name: 'context', arguments: { action: 'list' } }] }),
    async (req) => {
      const listText = req.messages.at(-1).content[0].text
      const s2Match = listText.match(/start=(\d+), end=(\d+) \(2 items.*mock_shell/)
      assert.ok(s2Match, `expected stage 2 mock_shell unit:\n${listText}`)
      const stage2End = Number(s2Match[2])
      // Consolidate from firstCheckpointSeq through stage2End in one cascading replace!
      return {
        blocks: [{
          type: 'tool-call',
          id: 'r2',
          name: 'context',
          arguments: {
            action: 'replace',
            start: firstCheckpointSeq,
            end: stage2End,
            note: 'Stages 1 & 2 complete: all issues diagnosed.',
          },
        }],
      }
    },
    async (req) => {
      const wireText = textOfMessages(req.messages)
      assert.match(wireText, /Stages 1 & 2 complete: all issues diagnosed\./)
      // Stage 1's context-note checkpoint message itself is gone (replaced by the Stage 2 checkpoint);
      // only `l2`'s list output (which occurred after `stage2End`) still echoes the old preview line.
      const userText = textOfMessages(req.messages.filter((m) => m.role === 'user'))
      assert.match(userText, /Stages 1 & 2 complete: all issues diagnosed\./)
      assert.doesNotMatch(userText, /Stage 1 complete: fixture failure isolated\./)
      assert.ok(!req.messages.some((m) => m.role === 'tool' && (m.toolCallId === 's1' || m.toolCallId === 's2')))
      return { blocks: [{ type: 'text', text: 'Cascading consolidation verified.' }] }
    },
  ]

  const { ctx, adapter, cleanup } = await bootRuntime(handlers)
  try {
    registerMockTools(ctx, verboseLog)
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      statusLine: false,
    }).await()

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-cascade-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run two stages and consolidate memory.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError
    assert.equal(adapter.requests.length, 7)
    await handle.dispose()
  } finally {
    await cleanup()
  }
})

test('status meter preserves shell exit/signal markers and counts the pending shell output', async () => {
  const statusLine = '[freehand] context ~1,200 / 100,000 tokens (1.2%) | 4 surface items'

  // 1. Unit checks against DSH's canonical `parseExitStatus`:
  const failed = appendStatusLine([{ type: 'text', text: 'FAIL tests/app.test.ts\n[exit code: 1]' }], statusLine)
  assert.deepEqual(parseExitStatus(failed[0].text), {
    body: `FAIL tests/app.test.ts\n\n${statusLine}`,
    exitCode: 1,
  })

  const signaled = appendStatusLine([{ type: 'text', text: '(no output)\n[killed by signal: SIGTERM]' }], statusLine)
  assert.deepEqual(parseExitStatus(signaled[0].text), {
    body: `(no output)\n\n${statusLine}`,
    signal: 'SIGTERM',
  })

  const timedOut = appendStatusLine(
    [{ type: 'text', text: 'partial output\n[timed out after 5000ms]\n[exit code: 124]' }],
    statusLine,
  )
  assert.deepEqual(parseExitStatus(timedOut[0].text), {
    body: `partial output\n[timed out after 5000ms]\n\n${statusLine}`,
    exitCode: 124,
  })

  const emptyFailure = appendStatusLine([{ type: 'text', text: '\n[exit code: 2]' }], statusLine)
  assert.deepEqual(parseExitStatus(emptyFailure[0].text), {
    body: statusLine,
    exitCode: 2,
  })

  const cleanSuccess = appendStatusLine([{ type: 'text', text: 'all green\n' }], statusLine)
  assert.deepEqual(parseExitStatus(cleanSuccess[0].text), {
    body: `all green\n\n${statusLine}`,
    exitCode: 0,
  })

  // 2. End-to-end runtime check: a large failing shell output keeps its trailing
  //    `[exit code: 1]` marker AND immediately reports post-output tokens & surface count.
  const failingVerboseLog = `${makeVerboseTestLog()}\n[exit code: 1]`
  let preCommandTokens = null
  let preCommandItems = null
  let observedMeterTokens = null
  let observedMeterItems = null
  let observedToolText = null

  let sessionRef = null
  const handlers = [
    async () => {
      const m = ctx.tokenMeter.measure(sessionRef)
      preCommandTokens = m.totalTokens
      preCommandItems = m.nodes.length
      return {
        blocks: [{ type: 'tool-call', id: 'f1', name: 'mock_shell', arguments: { command: 'npm test' } }],
      }
    },
    async (req) => {
      const toolMsg = req.messages.at(-1)
      assert.equal(toolMsg.role, 'tool')
      observedToolText = toolMsg.content[0].text
      const parsed = parseExitStatus(observedToolText)
      assert.equal(parsed.exitCode, 1)
      assert.match(parsed.body, /\[freehand\] context ~([\d,]+) \/ 100,000 tokens \([\d.]+%\) \| (\d+) surface items/)
      const match = parsed.body.match(/\[freehand\] context ~([\d,]+) \/ 100,000 tokens \([\d.]+%\) \| (\d+) surface items/)
      observedMeterTokens = Number(match[1].replace(/,/g, ''))
      observedMeterItems = Number(match[2])
      return { blocks: [{ type: 'text', text: 'Investigated failed test output.' }] }
    },
  ]

  const { ctx, adapter, cleanup } = await bootRuntime(handlers)
  try {
    registerMockTools(ctx, failingVerboseLog)
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      statusLine: true,
    }).await()

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-meter-regression-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })
    sessionRef = handle.agent.session
    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Run the failing test command.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError

    assert.ok(observedToolText.endsWith('\n[exit code: 1]'))
    // Pre-command had [system, user]; after assistant call + pending tool result it is +2 items
    // (assistant was already committed before post-execute, tool result adds +1 pending item).
    assert.equal(observedMeterItems, preCommandItems + 2)
    // Verify the status line immediately included the pending shell output's token cost
    // (compared against the committed post-command surface, which differs only by the status line itself).
    const postCommandMeasure = ctx.tokenMeter.measure(handle.agent.session)
    const shellToolNode = postCommandMeasure.nodes.find((n) => {
      const ev = handle.agent.session.eventAt(n.seq)
      return ev?.type === 'tool/result'
    })
    assert.ok(shellToolNode && shellToolNode.tokens > 500)
    assert.ok(
      observedMeterTokens >= preCommandTokens + shellToolNode.tokens - 40,
      `expected status meter (${observedMeterTokens}) to include pending shell output (~${shellToolNode.tokens} tok) over pre-command (${preCommandTokens})`,
    )
    await handle.dispose()
  } finally {
    await cleanup()
  }
})

test('list ergonomics, protected-boundary dividers, multi-message turn protection, and read error recovery', async () => {
  // 1. Direct check of multi-message open-turn protection: steering/follow-up
  //    human messages in an open turn must NOT unprotect the turn's initial prompt.
  const syntheticSurface = [
    { seq: 0, type: 'system/message', surfaceOp: 'append', data: {} },
    { seq: 2, type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' } } },
    { seq: 4, type: 'assistant/message', surfaceOp: 'append', data: {} },
    { seq: 5, type: 'tool/result', surfaceOp: 'append', data: {} },
    { seq: 6, type: 'user/message', surfaceOp: 'append', data: { source: { kind: 'user' } } },
    { seq: 8, type: 'assistant/message', surfaceOp: 'append', data: {} },
  ]
  const protectedMap = collectProtectedSurfaceReasons(syntheticSurface, {
    openTurnStartSeq: 1,
    lastStepStartSeq: 7,
    lastStepBoundary: { kind: 'start' },
  })
  assert.equal(protectedMap.get(0), 'system-head')
  assert.equal(protectedMap.get(2), 'current-user-request')
  assert.equal(protectedMap.get(6), 'current-user-request')
  assert.equal(protectedMap.get(8), 'active-step')
  assert.equal(protectedMap.has(4), false)
  assert.equal(protectedMap.has(5), false)

  // 2. End-to-end 2-turn session checking:
  //    - context-note preview shows the actual model note (not framing boilerplate)
  //    - protected boundary divider appears between Turn 1 and Turn 2 replaceable units
  //    - singular "1 item" formatting on single-item units
  //    - read error recovery for missing seq and past-EOF offset
  const verboseLog = makeVerboseTestLog()
  let noteCheckpointSeq = null

  const handlers = [
    // Turn 1, Step 1: noisy shell call
    async () => ({
      blocks: [{ type: 'tool-call', id: 'e1', name: 'mock_shell', arguments: { command: 'turn1' } }],
    }),
    // Turn 1, Step 2: list
    async () => ({
      blocks: [{ type: 'tool-call', id: 'e2', name: 'context', arguments: { action: 'list' } }],
    }),
    // Turn 1, Step 3: replace noisy shell span with distinct note text
    async (req) => {
      const m = req.messages.at(-1).content[0].text.match(/start=(\d+), end=(\d+) \(2 items.*mock_shell/)
      assert.ok(m)
      return {
        blocks: [{
          type: 'tool-call',
          id: 'e3',
          name: 'context',
          arguments: {
            action: 'replace',
            start: Number(m[1]),
            end: Number(m[2]),
            note: 'UNIQUE_NOTE_BODY: Turn 1 isolated fixture timeout on port 8080.',
          },
        }],
      }
    },
    // Turn 1, Step 4: finish Turn 1
    async (req) => {
      const cp = req.messages.at(-1).content[0].text.match(/context note at seq (\d+)/)
      assert.ok(cp)
      noteCheckpointSeq = Number(cp[1])
      return { blocks: [{ type: 'text', text: 'Turn 1 complete.' }] }
    },
    // Turn 2, Step 1: do a shell call in Turn 2 so Turn 2 has a replaceable unit AFTER Turn 2's protected user prompt
    async () => ({
      blocks: [{ type: 'tool-call', id: 'e4', name: 'mock_shell', arguments: { command: 'turn2' } }],
    }),
    // Turn 2, Step 2: call list + missing-seq read + past-EOF read
    async () => ({
      blocks: [
        { type: 'tool-call', id: 'e5', name: 'context', arguments: { action: 'list' } },
        { type: 'tool-call', id: 'e6', name: 'context', arguments: { action: 'read', seq: 99999 } },
        { type: 'tool-call', id: 'e7', name: 'context', arguments: { action: 'read', seq: noteCheckpointSeq, offset: 50000, limit: 100 } },
      ],
    }),
    // Turn 2, Step 3: verify all three tool responses
    async (req) => {
      const resultsById = new Map(
        req.messages.filter((m) => m.role === 'tool').map((m) => [m.toolCallId, m]),
      )
      const listText = resultsById.get('e5').content[0].text
      // Preview for context-note must show the actual note body, NOT `[Context note replacing...]`
      const noteLine = listText.split('\n').find((line) => line.includes(`seq=${noteCheckpointSeq} [context-note`))
      assert.ok(noteLine, `expected context-note line in list:\n${listText}`)
      assert.match(noteLine, /UNIQUE_NOTE_BODY: Turn 1 isolated fixture timeout on port 8080\./)
      assert.doesNotMatch(noteLine, /\[Context note replacing/)
      // Singular "1 item" formatting on 1-item units (e.g. Turn 1 user/context-note/assistant)
      assert.match(listText, /\(1 item, ~/)
      assert.doesNotMatch(listText, /\(1 items, ~/)
      // Protected boundary divider separating Turn 1 replaceable units from Turn 2's replaceable mock_shell unit
      assert.match(listText, /--- protected boundary \(cannot merge across\): seq=\d+ \(current-user-request\) ---/)

      // Missing-seq read returns actionable valid-range error
      const missingRes = resultsById.get('e6')
      assert.equal(missingRes.isError, true)
      assert.match(missingRes.content[0].text, /does not exist in this session \(valid range: 0\.\.\d+\)/)
      assert.match(missingRes.content[0].text, /context\(action="list"\)/)

      // Past-EOF read clearly distinguishes past end of event from empty
      const pastEofRes = resultsById.get('e7')
      assert.equal(pastEofRes.isError, false)
      assert.match(pastEofRes.content[0].text, /\(past end of event; totalChars=\d+\)/)

      return { blocks: [{ type: 'text', text: 'Ergonomics and read recovery verified.' }] }
    },
  ]

  const { ctx, adapter, cleanup } = await bootRuntime(handlers)
  try {
    registerMockTools(ctx, verboseLog)
    await ctx.plugin(FreehandCompactionEngine, { auto: false }).await()
    await ctx.plugin(FreehandContextPlugin, {
      presetId: 'freehand',
      restrictGlobalTools: true,
      allowedTools: ['mock_shell', 'context'],
      statusLine: false,
    }).await()

    const handle = await ctx.agents.create({
      sessionId: SessionId('freehand-ergonomics-1'),
      agentOptions: { provider: 'scripted', model: 'mock-model' },
    })

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Turn 1: run diagnostics and summarize.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError

    handle.agent.followup(createUserMessage({
      content: [{ type: 'text', text: 'Turn 2: inspect follow-up output and working surface.' }],
      source: { kind: 'user' },
    }))
    await handle.agent.whenIdle()
    if (adapter.handlerError) throw adapter.handlerError

    assert.equal(adapter.requests.length, 7)
    await handle.dispose()
  } finally {
    await cleanup()
  }
})
