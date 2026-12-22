/** Generated-style Client Remote contribution for the Freehand tool catalog. */

import { createTypertRemoteInfo } from '@deepseek-ai/dsh-typert-protocol/remote-info'

const fakeZod = { strictObject: value => ({ parse: input => input }) }

export const TYPERT_REMOTE = createTypertRemoteInfo({
  package: '@minttttt/dsh-freehand',
  methods: {
    'freehandTools/catalog': {
      service: 'freehandTools',
      description: 'List the model-facing DSH and MCP tools currently available to Freehand settings.',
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
                  kind: { type: 'string', enum: ['dsh', 'mcp'] },
                  label: { type: 'string' },
                  server: { type: 'string' },
                  tools: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        name: { type: 'string' },
                        description: { type: 'string' },
                      },
                      required: ['name', 'description'],
                      additionalProperties: false,
                    },
                  },
                },
                required: ['id', 'kind', 'label', 'tools'],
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
}, fakeZod)

export default TYPERT_REMOTE
