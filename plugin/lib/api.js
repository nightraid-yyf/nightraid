/**
 * HTTP API used by the canvas.
 *
 * A prefix route with a Node handler is used instead of a `resource` route
 * because the editor writes (POST/PUT/DELETE); resource routes answer reads
 * only. The routing table stays thin and delegates to `lib/ops.js`.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import { executeWorkflowInChat, workflowInputs } from './commands.js'

const PREFIX = '/nightraid/api'
const MAX_BODY = 28 * 1024 * 1024
const MAX_UPLOAD = 20 * 1024 * 1024
const MEDIA_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  log: 'text/plain',
  html: 'text/html',
  xml: 'application/xml',
  yml: 'text/yaml',
  yaml: 'text/yaml',
}

export function registerApi(ctx, { ops, settings, armed }) {
  const dispose = ctx.webServer.register({ kind: 'prefix', path: PREFIX, handler })
  return () => dispose()

  async function handler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const method = (req.method || 'GET').toUpperCase()
      const sameOrigin = isSameOriginRequest(req)
      if (!sameOrigin) {
        send(res, 403, { error: '跨站请求被拒绝' })
        return
      }
      if ((method === 'GET' || method === 'HEAD') && url.pathname === `${PREFIX}/media`) {
        await serveMedia(ops, req, res, url)
        return
      }
      const body = method === 'GET' || method === 'HEAD' ? null : await readJson(req)
      const result = await route({ method, pathname: url.pathname, search: url.searchParams, body })
      send(res, result.status, result.body, method === 'HEAD')
    } catch (error) {
      if (res.headersSent) {
        try {
          res.end()
        } catch {
          // socket already gone
        }
        return
      }
      send(res, (error && error.status) || 400, {
        error: error && error.message ? error.message : String(error),
        ...(error && error.errors ? { errors: error.errors } : {}),
      })
    }
  }

  async function route({ method, pathname, search, body }) {
    const segments = pathname.slice(PREFIX.length).split('/').filter(Boolean)

    if (segments.length === 0 || segments[0] === 'health') {
      return { status: 200, body: { ok: true, version: 1 } }
    }
    if (segments[0] === 'state' && method === 'GET') {
      return { status: 200, body: await ops.state() }
    }
    if (segments[0] === 'models' && method === 'GET') {
      return { status: 200, body: await ops.catalog(search.get('provider') || '') }
    }
    if (segments[0] === 'uploads' && method === 'POST') {
      return { status: 200, body: await saveUpload(ops, body || {}) }
    }
    if (segments[0] === 'examples') {
      if (segments.length === 1 && method === 'GET') {
        return { status: 200, body: { examples: ops.examples() } }
      }
      if (segments.length === 2 && method === 'POST') {
        return { status: 200, body: await ops.createExample(segments[1]) }
      }
      throw httpError(404, '未知的 examples 路由')
    }
    if (segments[0] === 'chat' && segments[1] === 'run' && method === 'POST') {
      const { sessionId, workflowId, input } = body || {}
      const agents = ctx.get('agents')
      const agent = agents && sessionId ? agents.get(sessionId) : null
      if (!agent) throw httpError(404, '找不到活动会话')
      const workflow = ops.get('workflow', workflowId)
      const parsed = workflowInputs(workflow, input)
      if (parsed.error) throw httpError(400, parsed.error)
      const state = ops.state() || {}
      const outcome = await executeWorkflowInChat({
        ops,
        ctx,
        agent,
        workflow,
        inputs: parsed.inputs,
        defaults: state.defaults,
        timeoutMs: settings && settings.commandTimeoutMs,
      })
      if (outcome.error) throw httpError(500, outcome.error)
      return {
        status: 200,
        body: { ok: true, runId: outcome.runId, status: outcome.status, appended: outcome.appended != null },
      }
    }
    if (segments[0] === 'arm') {
      if (segments.length === 1 && method === 'GET') {
        const sessionId = search.get('sessionId') || ''
        return { status: 200, body: { workflowId: (armed && armed.get(sessionId)) || '' } }
      }
      if (segments.length === 1 && method === 'POST') {
        const { sessionId, workflowId } = body || {}
        if (!sessionId) throw httpError(400, '缺少 sessionId')
        const agents = ctx.get('agents')
        if (!agents || !agents.get(sessionId)) throw httpError(404, '找不到活动会话')
        if (workflowId) {
          const workflow = ops.get('workflow', workflowId)
          armed.set(String(sessionId), workflow.id)
        } else {
          armed.delete(String(sessionId))
        }
        return { status: 200, body: { ok: true, workflowId: workflowId ? String(workflowId) : '' } }
      }
      throw httpError(404, '未知的 arm 路由')
    }
    if (segments[0] === 'library' && segments[1] === 'folder') {
      if (method === 'POST') {
        const { kind, path: folderPath } = body || {}
        if (!['agent', 'team', 'tool'].includes(kind)) throw httpError(400, 'kind 只能是 agent / team / tool')
        return { status: 200, body: await ops.createFolder(kind, folderPath) }
      }
      if (method === 'DELETE') {
        const kind = search.get('kind')
        if (!['agent', 'team', 'tool'].includes(kind)) throw httpError(400, 'kind 只能是 agent / team / tool')
        return { status: 200, body: ops.removeFolder(kind, search.get('path') || '') }
      }
    }
    if (segments[0] === 'library' && segments[1] === 'move' && method === 'POST') {
      const { kind, id, folder } = body || {}
      if (!['agent', 'team', 'tool'].includes(kind)) throw httpError(400, 'kind 只能是 agent / team / tool')
      if (!id) throw httpError(400, '缺少 id')
      return { status: 200, body: await ops.moveItem(kind, id, folder) }
    }
    if (segments[0] === 'sandbox' && segments[1] === 'run' && method === 'POST') {
      const result = await ops.sandboxRun(body || {})
      const run = result.run || null
      return {
        status: 200,
        body: {
          ephemeral: true,
          deleted: !result.keepRun,
          status: run ? run.status : 'unknown',
          outputs: run ? run.outputs : {},
          nodes: run
            ? Object.fromEntries(Object.entries(run.nodes || {}).map(([id, node]) => [id, {
              name: node.name,
              status: node.status,
              error: node.error || null,
            }]))
            : {},
        },
      }
    }
        if (segments[0] === 'listing' && method === 'GET') {
      return { status: 200, body: await inspectDirectory(search.get('path') || '') }
    }
    if (segments[0] === 'runs') {
      if (segments.length === 1 && method === 'GET') {
        return { status: 200, body: { runs: ops.listRuns(30) } }
      }
      if (segments.length === 2 && method === 'GET') {
        return { status: 200, body: ops.runStatus(segments[1]) }
      }
      if (segments.length === 3 && segments[2] === 'cancel' && method === 'POST') {
        return { status: 200, body: ops.cancel(segments[1]) }
      }
      throw httpError(404, '未知的 runs 路由')
    }
    if (segments[0] === 'workflows' && segments.length === 3) {
      const id = segments[1]
      if (segments[2] === 'run' && method === 'POST') {
        return { status: 200, body: ops.run(id, (body && body.inputs) || {}, body && body.title) }
      }
      if (segments[2] === 'validate' && method === 'POST') {
        return { status: 200, body: ops.validate(id) }
      }
      if (segments[2] === 'duplicate' && method === 'POST') {
        return { status: 200, body: ops.duplicateWorkflow(id) }
      }
      if (segments[2] === 'team' && method === 'POST') {
        return { status: 200, body: ops.teamFromWorkflow(id, body || {}) }
      }
    }

    const kind = { agents: 'agent', teams: 'team', tools: 'tool', workflows: 'workflow' }[segments[0]]
    if (!kind) throw httpError(404, `未知路由: ${method} ${pathname}`)

    if (segments.length === 1) {
      if (method === 'GET') return { status: 200, body: { items: ops.list(kind) } }
      if (method === 'POST') return { status: 200, body: ops.save(kind, body || {}, { mode: 'create' }) }
      throw httpError(405, `不支持的方法: ${method}`)
    }
    if (segments.length === 2) {
      const id = segments[1]
      if (method === 'GET') return { status: 200, body: ops.get(kind, id) }
      if (method === 'PUT' || method === 'PATCH') {
        return { status: 200, body: ops.save(kind, { ...(body || {}), id }, { mode: 'update' }) }
      }
      if (method === 'DELETE') {
        return { status: 200, body: ops.remove(kind, id, { force: search.get('force') === '1' }) }
      }
      throw httpError(405, `不支持的方法: ${method}`)
    }
    throw httpError(404, '未知路由')
  }
}

/**
 * Reject requests a browser page from another origin initiates. A local
 * process can forge any header, so this blocks drive-by page requests rather
 * than pretending the route has authentication.
 */
function isSameOriginRequest(req) {
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') return false
  const origin = req.headers.origin
  if (!origin) return true
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

/**
 * Shallow listing used by the run dialog to confirm a directory path before a
 * run starts. Only names are returned, never file contents.
 */
async function inspectDirectory(target) {
  const dir = path.resolve(String(target || ''))
  if (!target) return { ok: false, error: '请填写目录路径' }
  let stat
  try {
    stat = await fsp.stat(dir)
  } catch {
    return { ok: false, error: '路径不存在' }
  }
  if (!stat.isDirectory()) return { ok: false, error: '这不是目录' }
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true })
    return {
      ok: true,
      path: dir,
      name: path.basename(dir),
      count: entries.length,
      truncated: entries.length > 200,
      entries: entries.slice(0, 200).map((entry) => ({ name: entry.name, dir: entry.isDirectory() })),
    }
  } catch (error) {
    return { ok: false, error: `无法读取目录: ${error.message}` }
  }
}

function guessMediaType(name) {
  const extension = String(name || '').split('.').pop().toLowerCase()
  return MEDIA_TYPES[extension] || 'application/octet-stream'
}

/**
 * Persist one browser upload under the plugin's data dir and describe it as a
 * media value the graph can carry.
 */
async function saveUpload(ops, payload) {
  const data = typeof payload.data === 'string' ? payload.data : ''
  if (!data) throw httpError(400, '缺少文件内容')
  const buffer = Buffer.from(data, 'base64')
  if (buffer.length === 0) throw httpError(400, '文件为空')
  if (buffer.length > MAX_UPLOAD) throw httpError(413, `文件超过 ${Math.round(MAX_UPLOAD / 1024 / 1024)}MB`)
  const safe = String(payload.name || 'file')
    .replace(/[^A-Za-z0-9._\u4e00-\u9fa5-]/g, '_')
    .slice(-80) || 'file'
  const dir = path.join(ops.dataDir, 'uploads')
  await fsp.mkdir(dir, { recursive: true })
  const id = crypto.randomUUID().slice(0, 8)
  const file = path.join(dir, `${id}-${safe}`)
  await fsp.writeFile(file, buffer)
  const mediaType = typeof payload.mediaType === 'string' && payload.mediaType
    ? payload.mediaType
    : guessMediaType(safe)
  return {
    kind: mediaType.startsWith('image/') ? 'image' : 'file',
    path: file,
    name: safe,
    mediaType,
    bytes: buffer.length,
  }
}

/** Stream one uploaded file back to the page, restricted to the data dir. */
async function serveMedia(ops, req, res, url) {
  const raw = url.searchParams.get('path') || ''
  const root = path.resolve(ops.dataDir)
  const target = path.resolve(raw)
  if (!target.startsWith(`${root}${path.sep}`)) {
    send(res, 403, { error: '只能读取编排器数据目录下的文件' })
    return
  }
  let stat
  try {
    stat = await fsp.stat(target)
  } catch {
    send(res, 404, { error: '文件不存在' })
    return
  }
  if (!stat.isFile()) {
    send(res, 404, { error: '不是文件' })
    return
  }
  res.writeHead(200, {
    'content-type': guessMediaType(target),
    'content-length': stat.size,
    'cache-control': 'no-store',
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  fs.createReadStream(target).pipe(res)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(httpError(413, '请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('aborted', () => reject(httpError(400, '请求被中断')))
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(httpError(400, '请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function send(res, status, body, headOnly) {
  const text = JSON.stringify(body === undefined ? null : body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  })
  res.end(headOnly ? undefined : text)
}

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

export { PREFIX }