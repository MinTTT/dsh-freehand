/** Host-side catalog of model-facing DSH and MCP tools for the Freehand settings card. */

import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { defaultAllowedTools, SUBAGENT_TOOL_NAMES } from './tool-surface.js'

const BASE_TOOL_NAMES = new Set([...defaultAllowedTools(), 'bash', 'pwsh', 'context', 'run_code'])
const SUBAGENT_NAMES = new Set(SUBAGENT_TOOL_NAMES)

function mcpServerOf(name) {
  if (!name.startsWith('mcp__')) return undefined
  const rest = name.slice('mcp__'.length)
  const separator = rest.indexOf('__')
  return separator > 0 ? rest.slice(0, separator) : undefined
}

function groupForTool(name) {
  const server = mcpServerOf(name)
  return server === undefined
    ? { id: 'dsh', kind: 'dsh', label: 'DSH tools' }
    : { id: `mcp:${server}`, kind: 'mcp', label: `MCP server: ${server}`, server }
}

/**
 * Project live ToolDefinition objects into the small JSON catalog the browser
 * needs. Function fields and execution metadata never cross the Remote edge.
 */
export function buildToolCatalog(definitions) {
  const groups = new Map()
  for (const definition of definitions ?? []) {
    const name = definition?.name
    if (typeof name !== 'string' || BASE_TOOL_NAMES.has(name) || SUBAGENT_NAMES.has(name)) continue
    const group = groupForTool(name)
    let entry = groups.get(group.id)
    if (entry === undefined) {
      entry = { ...group, tools: [] }
      groups.set(group.id, entry)
    }
    entry.tools.push({
      name,
      description: typeof definition.description === 'string' ? definition.description : '',
    })
  }

  return {
    groups: [...groups.values()]
      .map(group => ({
        ...group,
        tools: group.tools.toSorted((left, right) => left.name.localeCompare(right.name)),
      }))
      .sort((left, right) => left.kind === right.kind
        ? left.label.localeCompare(right.label)
        : left.kind === 'dsh' ? -1 : 1),
  }
}

/** Remote service used by the browser settings card. */
export class FreehandToolCatalogService extends TypertRemoteService {
  static inject = ['tools']

  constructor(ctx) {
    super(ctx, 'freehandTools')
  }

  catalog() {
    try {
      const definitions = typeof this.ctx.tools.getAll === 'function'
        ? this.ctx.tools.getAll()
        : this.ctx.tools.definitions()
      return buildToolCatalog(definitions)
    } catch {
      // The settings page can open while the bundle is still selecting its
      // root registry. An empty catalog lets it render and retry on reload.
      return { groups: [] }
    }
  }
}

// This package is shipped as hand-written JavaScript. Apply the standard
// Typert decorator once to the prototype so the host gateway discovers the
// same descriptor that TypeScript's @Remote syntax would produce.
const remoteInitializers = []
Remote(FreehandToolCatalogService.prototype.catalog, {
  kind: 'method',
  name: 'catalog',
  static: false,
  private: false,
  access: {
    has: object => 'catalog' in object,
    get: object => object.catalog,
  },
  metadata: undefined,
  addInitializer: initializer => remoteInitializers.push(initializer),
})
for (const initializer of remoteInitializers) {
  initializer.call(Object.create(FreehandToolCatalogService.prototype))
}
