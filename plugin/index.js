/**
 * Host half of @local/nightraid-orchestrator.
 *
 * Registers the HTTP API the canvas talks to and the agent tool that exposes
 * the same operations. Every operation lives in `lib/` and is called from both
 * entry points, so the UI and the model never diverge.
 */
import path from 'node:path'
import { createStore } from './lib/store.js'
import { createEngine } from './lib/engine.js'
import { createOperations } from './lib/ops.js'
import { registerApi } from './lib/api.js'
import { registerTools } from './lib/tools.js'
import { registerCommands } from './lib/commands.js'
import { createArmedStore, registerArmedChat } from './lib/chat.js'

export const inject = ['tools', 'webServer', 'commands']

export function apply(ctx, config) {
  const settings = normalizeConfig(config)
  const store = createStore({ dataDir: settings.dataDir })
  const engine = createEngine({ store, settings, ctx })
  const ops = createOperations({ store, engine })
  // Agent sandbox runs delete their own definitions; this clears any left by
  // a crash between create and cleanup.
  try {
    ops.sweepTransient()
  } catch {
    // best effort
  }
  const armed = createArmedStore()

  ctx.effect(() => registerApi(ctx, { ops, settings, armed }), 'nightraid-api')
  ctx.effect(() => registerTools(ctx, { ops }), 'nightraid-tools')
  ctx.effect(() => registerCommands(ctx, { ops, settings }), 'nightraid-commands')
  ctx.effect(() => registerArmedChat(ctx, { ops, armed, settings }), 'nightraid-chat')
  ctx.effect(
    () => () => {
      engine.dispose()
    },
    'nightraid-engine',
  )
}

function normalizeConfig(config) {
  const raw = config && typeof config === 'object' ? config : {}
  const home = process.env.DSH_HOME || ''
  return {
    dataDir: typeof raw.dataDir === 'string' && raw.dataDir.trim()
      ? raw.dataDir.trim()
      : home
        ? path.join(home, 'nightraid')
        : path.join(process.cwd(), '.nightraid'),
    maxParallel: clampNumber(raw.maxParallel, 1, 16, 4),
    callTimeoutMs: clampNumber(raw.callTimeoutMs, 5000, 900000, 180000),
    commandTimeoutMs: clampNumber(raw.commandTimeoutMs, 10000, 900000, 300000),
  }
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}