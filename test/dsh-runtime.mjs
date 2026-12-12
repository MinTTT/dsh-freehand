/** Host services used by the scripted suite and demo across DSH 0.2 and 0.3. */
import * as Session from '@deepseek-ai/dsh-session'
import ToolsService from '@deepseek-ai/dsh-tools'

// DSH 0.3 moved session storage and persistence orchestration out of dsh-session.
export const sessionPlugins = 'default' in Session
  ? [[Session.default]]
  : [
      [(await import('@deepseek-ai/dsh-session-store')).default],
      [(await import('@deepseek-ai/dsh-session-data-persisted')).default],
    ]

// The base profile supplies the native tool provider on both release lines.
export const nativeTools = typeof ToolsService.prototype.setRoot === 'function'
  ? await import('@deepseek-ai/dsh-tool-registry-native')
  : await import('@deepseek-ai/dsh-tool-executor-native')
