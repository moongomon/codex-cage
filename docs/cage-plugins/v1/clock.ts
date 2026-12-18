// Example module for clock.manifest.json. No access to threads, storage or MCP.
import type { PluginModule } from './contract'

export const clock: PluginModule = {
  activate(host) {
    if (!host.config) throw Error('Missing settings')
    const { timeZone, hour12 } = host.config.settings
    if (typeof timeZone !== 'string' || typeof hour12 !== 'boolean') throw Error('Invalid settings')
    const format = new Intl.DateTimeFormat('en-GB', {
      timeZone, hour12, hour: '2-digit', minute: '2-digit'
    })
    host.operation('now', async ({input}, call) => {
      host.signal.throwIfAborted()
      call.signal.throwIfAborted()
      if (call.generation !== host.generation || Date.now() >= call.deadlineMs) throw Error('Expired call')
      if (Object.keys(input).length) throw Error('Unexpected input')
      return {time: format.format(Date.now()), timeZone, hour12}
    })
    // The host unregisters the operation. No additional resources to release.
    return () => {}
  }
}
