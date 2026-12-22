/** Generated-style Client Remote contribution for the Freehand grouped tool catalog. */

import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const identityZod = { strictObject: () => ({ parse: input => input }) }

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: '@minttttt/dsh-freehand',
  methods: {
    'freehandTools/catalog': {
      service: 'freehandTools',
      description: 'List the summarized tool and MCP capability groups available to Freehand settings.',
      invocation: { kind: 'direct' },
      parameters: [],
      result: {
        mode: 'strict',
        typeSymbol: '@minttttt/dsh-freehand#freehandTools/catalog:result',
        create: () => ({ parse: input => input }),
        jsonSchema: {
          type: 'object',
          properties: {
            groups: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  kind: { type: 'string', enum: ['mcp', 'package', 'tool'] },
                  displayName: { type: 'string' },
                  description: { type: 'string' },
                  server: { type: 'string' },
                  packageName: { type: 'string' },
                  toolCount: { type: 'number' },
                  tools: { type: 'array', items: { type: 'string' } },
                },
                required: ['id', 'kind', 'displayName', 'description', 'toolCount', 'tools'],
                additionalProperties: false,
              },
            },
          },
          required: ['groups'],
          additionalProperties: false,
        },
      },
    },
  },
}, identityZod)

export default TYPERT_REMOTE
