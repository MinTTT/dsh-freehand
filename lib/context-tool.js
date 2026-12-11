/**
 * Model-facing `context` tool: inspect the current working surface, replace a
 * completed balanced span with a model-authored note, and reread any original
 * event from the session log (including events already shadowed by earlier edits).
 *
 * @module @minttttt/dsh-freehand/context-tool
 */

import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { SessionSeq } from '@deepseek-ai/dsh-session'
import { collectProtectedSurfaceReasons } from './compaction.js'
import { formatCount, formatStatusLine, snapshotContextMeter } from './meter.js'

const DEFAULT_READ_LIMIT = 8000
const MAX_READ_LIMIT = 20000
const PREVIEW_MAX_CHARS = 140
const READ_CONTEXT_LOOKBACK = 32

/** Collapse whitespace and truncate cleanly by Unicode code points. */
function previewText(raw, maxChars = PREVIEW_MAX_CHARS) {
  const collapsed = String(raw ?? '').replace(/\s+/g, ' ').trim()
  if (collapsed.length === 0) return '(empty)'
  const chars = Array.from(collapsed)
  if (chars.length <= maxChars) return collapsed
  return `${chars.slice(0, maxChars - 1).join('')}…`
}

/**
 * Extract the model-authored note body from a framed Freehand context-note
 * checkpoint so `context(action="list")` previews show the actual note rather
 * than the `[Context note replacing ...]` boilerplate header.
 */
function extractContextNotePreview(text) {
  const openTag = '<context-note>'
  const closeTag = '</context-note>'
  const openIdx = text.indexOf(openTag)
  if (openIdx !== -1) {
    const start = openIdx + openTag.length
    const closeIdx = text.indexOf(closeTag, start)
    const inner = closeIdx !== -1 ? text.slice(start, closeIdx) : text.slice(start)
    if (inner.trim().length > 0) return inner
  }
  const strippedHeader = text.replace(/^\[Context note[^\]]*\]\s*/i, '')
  return strippedHeader.trim().length > 0 ? strippedHeader : text
}

/** Slice a string safely by Unicode code points without splitting surrogate pairs. */
function sliceCodePoints(text, offset, limit) {
  const chars = Array.from(text)
  const totalChars = chars.length
  const safeOffset = Math.min(offset, totalChars)
  const endOffset = Math.min(safeOffset + limit, totalChars)
  return {
    slice: chars.slice(safeOffset, endOffset).join(''),
    totalChars,
    returnedChars: endOffset - safeOffset,
    truncated: endOffset < totalChars,
    nextOffset: endOffset < totalChars ? endOffset : null,
  }
}

/** Format an array of DSH ContentBlocks into readable text for inspection/reading. */
function formatContentBlocks(blocks, { verbose = false } = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) return ''
  const parts = []
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    switch (block.type) {
      case 'text':
        if (block.text) parts.push(block.text)
        break
      case 'reasoning':
      case 'thinking': {
        const text = block.text ?? block.thinking ?? block.summary ?? ''
        if (verbose && text) parts.push(`[reasoning]\n${text}`)
        break
      }
      case 'tool-call': {
        const args = typeof block.arguments === 'string'
          ? block.arguments
          : JSON.stringify(block.arguments ?? {})
        if (verbose) {
          parts.push(`[tool-call name=${block.name} id=${block.id}]\n${args}`)
        } else {
          parts.push(`call ${block.name}(${previewText(args, 70)})`)
        }
        break
      }
      case 'image':
        parts.push(`[image${block.mimeType ? ` ${block.mimeType}` : ''}${block.offloaded ? ' (offloaded)' : ''}]`)
        break
      case 'file':
        parts.push(`[file ${block.attachment?.name ?? block.attachment?.id ?? 'attachment'}]`)
        break
      case 'tool-addition':
        parts.push(`[tool-addition ${block.toolName}]`)
        break
      case 'tool-removal':
        parts.push(`[tool-removal ${block.toolName}]`)
        break
      default:
        parts.push(`[${String(block.type)}]`)
        break
    }
  }
  return parts.join(verbose ? '\n\n' : '; ')
}

/** Classify a surface event into a concise role label and preview text. */
function describeSurfaceEvent(event, callNameById) {
  switch (event.type) {
    case 'system/message':
      return {
        kind: 'system',
        preview: previewText(formatContentBlocks(event.data?.message?.content)),
      }
    case 'developer/message':
      return {
        kind: 'developer',
        preview: previewText(formatContentBlocks(event.data?.message?.content)),
      }
    case 'user/message': {
      const sourceKind = event.data?.source?.kind ?? 'user'
      const text = formatContentBlocks(event.data?.content)
      if (sourceKind === 'compact-checkpoint' && event.surfaceOp && typeof event.surfaceOp === 'object') {
        const { startSeq, endSeq } = event.surfaceOp
        const range = startSeq === endSeq ? `seq ${startSeq}` : `seqs ${startSeq}-${endSeq}`
        return {
          kind: `context-note(replaced ${range})`,
          preview: previewText(extractContextNotePreview(text)),
        }
      }
      return {
        kind: sourceKind === 'user' ? 'user' : `context(${sourceKind})`,
        preview: previewText(text),
      }
    }
    case 'assistant/message': {
      const blocks = event.data?.message?.content ?? []
      const calls = blocks.filter((b) => b?.type === 'tool-call').map((b) => b.name)
      const label = calls.length > 0 ? `assistant(calls: ${calls.join(', ')})` : 'assistant'
      return {
        kind: label,
        preview: previewText(formatContentBlocks(blocks)),
      }
    }
    case 'tool/result': {
      const msg = event.data?.message
      const callId = msg?.toolCallId ?? msg?.source?.callId
      const toolName = (callId ? callNameById?.get(callId) : undefined) ?? msg?.toolName ?? msg?.name ?? 'tool'
      const suffix = msg?.isError ? ', error' : ''
      return {
        kind: `tool-result(${toolName}${suffix})`,
        preview: previewText(formatContentBlocks(msg?.content)),
      }
    }
    default:
      return {
        kind: event.type,
        preview: previewText(JSON.stringify(event.data)),
      }
  }
}

/** Render a full session event's model-relevant content for `context(action="read")`. */
function renderEventForRead(event, resolvedToolName) {
  switch (event.type) {
    case 'user/message':
      return formatContentBlocks(event.data?.content, { verbose: true })
    case 'system/message':
    case 'developer/message':
    case 'assistant/message':
      return formatContentBlocks(event.data?.message?.content, { verbose: true })
    case 'tool/result': {
      const msg = event.data?.message
      const toolName = resolvedToolName ?? msg?.toolName ?? msg?.name
      const callId = msg?.toolCallId ?? msg?.source?.callId ?? ''
      const header = `[tool-result${toolName ? ` name=${toolName}` : ''}${callId ? ` callId=${callId}` : ''}${msg?.isError ? ' isError=true' : ''}]`
      const body = formatContentBlocks(msg?.content, { verbose: true })
      return body ? `${header}\n${body}` : header
    }
    case 'compaction/summary': {
      const range = event.data?.shadowedRange
      const seqs = Array.isArray(event.data?.shadowedSeqs) ? event.data.shadowedSeqs.join(', ') : ''
      const header = `[compaction/summary shadowedRange=${range?.start}-${range?.end} shadowedSeqs=[${seqs}] shadowedTokens=${event.data?.shadowedTokenCount ?? '?'}]`
      const body = formatContentBlocks(event.data?.summary, { verbose: true })
      return body ? `${header}\n${body}` : header
    }
    default:
      return JSON.stringify(event.data, null, 2)
  }
}

/**
 * Group replaceable items into minimal atomic balanced units so the model can
 * pick valid `start..end` boundaries without accidentally splitting tool pairs.
 */
function buildReplaceableUnits(items) {
  const units = []
  let unitStartIdx = null

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]
    if (!item.editable) {
      unitStartIdx = null
      continue
    }
    if (unitStartIdx === null) {
      if (!item.balancedBefore) continue
      unitStartIdx = i
    }
    if (item.balancedAfter) {
      const slice = items.slice(unitStartIdx, i + 1)
      if (slice.every((entry) => entry.editable)) {
        units.push({
          startPos: unitStartIdx,
          endPos: i,
          startSeq: slice[0].seq,
          endSeq: slice[slice.length - 1].seq,
          itemCount: slice.length,
          tokens: slice.reduce((sum, entry) => sum + entry.tokens, 0),
          summary: slice.map((entry) => entry.kind).join(' -> '),
        })
      }
      unitStartIdx = null
    }
  }
  return units
}

function assertNonNegativeInteger(name, value) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`parameter "${name}" must be a non-negative integer`)
  }
}

/** Create the `context` ToolDefinition bound to the preset's services. */
export function createContextTool(ctx) {
  return defineTool({
    name: 'context',
    description:
      'Inspect and edit this session\'s working memory. Use action="list" to view current surface items, token estimates, and valid replaceable spans; action="replace" to swap a completed balanced span for your own concise note; action="read" to retrieve any original event verbatim by seq, even after it was replaced.',
    parameters: {
      action: {
        type: 'string',
        enum: ['list', 'replace', 'read'],
        required: true,
        description: 'Operation to perform: "list", "replace", or "read".',
      },
      start: {
        type: 'integer',
        description: 'For action="replace": inclusive first event seq of the completed span to replace.',
      },
      end: {
        type: 'integer',
        description: 'For action="replace": inclusive last event seq of the completed span to replace.',
      },
      note: {
        type: 'string',
        description:
          'For action="replace": concise note to keep in place of the replaced span. Retain essential facts and original event seq numbers you might later reopen.',
      },
      seq: {
        type: 'integer',
        description: 'For action="read": event seq to read verbatim from this session\'s log.',
      },
      offset: {
        type: 'integer',
        description: 'For action="read": 0-based character offset into the rendered event content (default 0).',
      },
      limit: {
        type: 'integer',
        description: `For action="read": maximum characters to return (default ${DEFAULT_READ_LIMIT}, max ${MAX_READ_LIMIT}).`,
      },
    },
    isConcurrencySafe(args) {
      return args.action === 'list' || args.action === 'read'
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
      },
      render(_args, value) {
        return [{ type: 'text', text: String(value.rendered ?? JSON.stringify(value, null, 2)) }]
      },
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) {
        throw new ToolContextUnavailableError('context tool requires a live calling agent')
      }
      exec.signal.throwIfAborted()
      const session = agent.session

      if (args.action === 'list') {
        const [surfaceSnap, measurement] = await Promise.all([
          ctx.sessionQuery.readSurface(session.id),
          Promise.resolve(ctx.tokenMeter.measure(session)),
        ])
        exec.signal.throwIfAborted()

        const turnBoundary = ctx.agents.turnBoundaryOf(session)
        const protectedReasons = collectProtectedSurfaceReasons(surfaceSnap.events, turnBoundary)
        const tokensBySeq = new Map(measurement.nodes.map((node) => [node.seq, node.tokens]))
        const callNameById = new Map()
        for (const event of surfaceSnap.events) {
          if (event.type !== 'assistant/message') continue
          for (const block of event.data?.message?.content ?? []) {
            if (block?.type === 'tool-call' && block.id && block.name) {
              callNameById.set(block.id, block.name)
            }
          }
        }

        const items = surfaceSnap.events.map((event, position) => {
          const info = describeSurfaceEvent(event, callNameById)
          const protectedReason = protectedReasons.get(event.seq) ?? null
          const tokens = tokensBySeq.get(event.seq) ?? 0
          let balancedBefore = false
          let balancedAfter = false
          try {
            balancedBefore = toolPairingBalancedBefore(session, event.seq)
            balancedAfter = toolPairingBalancedAfter(session, event.seq)
          } catch {
            // Surface may have shifted concurrently; treat as non-editable.
          }
          const editable = protectedReason === null
          return {
            position,
            seq: event.seq,
            kind: info.kind,
            tokens,
            editable,
            protectedReason,
            balancedBefore,
            balancedAfter,
            preview: info.preview,
          }
        })

        const units = buildReplaceableUnits(items)
        const meter = snapshotContextMeter(ctx.tokenMeter, session)

        const lines = [formatStatusLine(meter), '', 'Working surface (oldest -> newest):']
        for (const item of items) {
          const status = item.editable ? 'replaceable' : `protected:${item.protectedReason}`
          lines.push(
            `  #${item.position} seq=${item.seq} [${item.kind}] (~${formatCount(item.tokens)} tok, ${status}) ${item.preview}`,
          )
        }
        lines.push('')
        if (units.length === 0) {
          lines.push('Replaceable balanced units: (none yet — complete at least one exchange before editing)')
        } else {
          lines.push('Replaceable balanced units (pass one unit or a contiguous run of units to action="replace"):')
          for (let i = 0; i < units.length; i += 1) {
            const unit = units[i]
            if (i > 0 && unit.startPos > units[i - 1].endPos + 1) {
              const blocking = items.slice(units[i - 1].endPos + 1, unit.startPos)
              const blockers = blocking
                .map((entry) => `seq=${entry.seq} (${entry.protectedReason ?? 'unbalanced'})`)
                .join(', ')
              lines.push(`  --- protected boundary (cannot merge across): ${blockers} ---`)
            }
            const itemLabel = unit.itemCount === 1 ? '1 item' : `${unit.itemCount} items`
            lines.push(
              `  - start=${unit.startSeq}, end=${unit.endSeq} (${itemLabel}, ~${formatCount(unit.tokens)} tok) ${unit.summary}`,
            )
          }
        }

        return {
          action: 'list',
          meter,
          items,
          replaceableUnits: units,
          rendered: lines.join('\n'),
        }
      }

      if (args.action === 'replace') {
        assertNonNegativeInteger('start', args.start)
        assertNonNegativeInteger('end', args.end)
        if (typeof args.note !== 'string' || args.note.trim().length === 0) {
          throw new Error('action="replace" requires a non-empty "note" string')
        }
        const compaction = ctx.compaction
        if (!compaction || typeof compaction.replaceRegionWithNote !== 'function') {
          throw new ToolContextUnavailableError(
            'context tool requires the Freehand compaction backend in the same isolated preset group',
          )
        }
        const turnBoundary = ctx.agents.turnBoundaryOf(session)
        const result = await compaction.replaceRegionWithNote({
          session,
          agent,
          startSeq: args.start,
          endSeq: args.end,
          note: args.note,
          sessionQuery: ctx.sessionQuery,
          turnBoundary,
        })
        const meter = snapshotContextMeter(ctx.tokenMeter, session)
        const spanText = result.replacedRange.start === result.replacedRange.end
          ? `seq ${result.replacedRange.start}`
          : `seqs ${result.replacedRange.start}-${result.replacedRange.end}`
        const itemLabel = result.shadowedItemCount === 1 ? '1 item' : `${result.shadowedItemCount} items`
        const rendered = [
          `Replaced ${spanText} (${itemLabel}: [${result.shadowedSeqs.join(', ')}]) with context note at seq ${result.checkpointSeq}.`,
          `Token impact: ~${formatCount(result.shadowedRouteTokenCount)} -> ~${formatCount(result.replacementTokens)} tokens (saved ~${formatCount(result.savedTokens)} tokens).`,
          formatStatusLine(meter),
          `Original events remain in the session log; call context(action="read", seq=<N>) to reopen any shadowed event.`,
        ].join('\n')

        return {
          action: 'replace',
          ...result,
          meter,
          rendered,
        }
      }

      if (args.action === 'read') {
        assertNonNegativeInteger('seq', args.seq)
        const offset = args.offset ?? 0
        const limit = args.limit ?? DEFAULT_READ_LIMIT
        assertNonNegativeInteger('offset', offset)
        if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > MAX_READ_LIMIT) {
          throw new Error(`parameter "limit" must be an integer between 1 and ${MAX_READ_LIMIT}`)
        }
        const targetSeq = SessionSeq(args.seq)
        let window
        let trace
        try {
          ;[window, trace] = await Promise.all([
            ctx.sessionQuery.readEvent({ sessionId: session.id, seq: targetSeq, before: READ_CONTEXT_LOOKBACK }, exec.signal),
            ctx.sessionQuery.traceEvent({ sessionId: session.id, seq: targetSeq }, exec.signal),
          ])
        } catch (error) {
          if (error && typeof error === 'object' && error.code === 'SESSION_QUERY_EVENT_NOT_FOUND') {
            const rangeHint = session.seq > 0 ? `0..${session.seq - 1}` : 'none'
            throw new Error(
              `event seq ${args.seq} does not exist in this session (valid range: ${rangeHint}); call context(action="list") to see current surface seqs`,
            )
          }
          throw error
        }
        exec.signal.throwIfAborted()

        let resolvedToolName
        if (window.target.type === 'tool/result') {
          const callId = window.target.data?.message?.toolCallId ?? window.target.data?.message?.source?.callId
          if (callId) {
            for (let i = window.events.length - 1; i >= 0; i -= 1) {
              const candidate = window.events[i]
              if (candidate.type !== 'assistant/message') continue
              const match = (candidate.data?.message?.content ?? []).find(
                (b) => b?.type === 'tool-call' && b.id === callId,
              )
              if (match?.name) {
                resolvedToolName = match.name
                break
              }
            }
          }
        }

        const fullText = renderEventForRead(window.target, resolvedToolName)
        const sliced = sliceCodePoints(fullText, offset, limit)
        const headerParts = [
          `seq=${window.target.seq}`,
          `type=${window.target.type}`,
          `surface=${trace.target.surface}`,
        ]
        if (trace.replacedBy !== undefined) {
          headerParts.push(`replacedBy=seq ${trace.replacedBy}`)
        }
        if (trace.replacedEventSeqs.length > 0) {
          headerParts.push(`replaces=[${trace.replacedEventSeqs.join(', ')}]`)
        }
        const rangeInfo = `chars ${offset}..${offset + sliced.returnedChars} of ${sliced.totalChars}${sliced.truncated ? ` (truncated; next offset=${sliced.nextOffset})` : ''}`
        const bodyText = sliced.slice.length > 0
          ? sliced.slice
          : (sliced.totalChars === 0 ? '(empty)' : `(past end of event; totalChars=${sliced.totalChars})`)
        const rendered = [
          headerParts.join(' | '),
          rangeInfo,
          '---',
          bodyText,
        ].join('\n')

        return {
          action: 'read',
          seq: window.target.seq,
          type: window.target.type,
          surface: trace.target.surface,
          replacedBy: trace.replacedBy ?? null,
          replacedEventSeqs: trace.replacedEventSeqs,
          offset,
          limit,
          totalChars: sliced.totalChars,
          returnedChars: sliced.returnedChars,
          truncated: sliced.truncated,
          nextOffset: sliced.nextOffset,
          content: sliced.slice,
          rendered,
        }
      }

      throw new Error(`unsupported context action: ${String(args.action)}`)
    },
  })
}
