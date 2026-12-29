// Deployment grants are pinned independently of the plugin manifests.
export const memoryGrant={id:'cage.memory',scope:'home',version:'1.0.0',
  permissions:new Set(['storage.home','turn.metadata','turn.text','context.provide','history.invalidate',
    'history.review','jobs.run','mcp.serve','provider.local'])};
export const roomsGrant={id:'cage.rooms',scope:'account',version:'1.0.0',
  permissions:new Set(['storage.account','jobs.run','rooms.execute'])};
export const redactGrant={id:'cage.redact',scope:'account',version:'1.0.0',permissions:new Set(['storage.account'])};
export const supervisorGrant={id:'cage.supervisor',scope:'account',version:'1.0.0',
  permissions:new Set(['turn.metadata','turn.text','history.review','jobs.run','turn.continue'])};
