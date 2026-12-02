/**
 * HTTP API used by the canvas.
 *
 * A prefix route with a Node handler is used instead of a `resource` route
 * because the editor writes (POST/PUT/DELETE); resource routes answer reads
 * only. The routing table stays thin and delegates to `lib/ops.js`.
 */
const PREFIX = '/nightriad/api'
const MAX_BODY = 4 * 1024 * 1024

export function registerApi(ctx, { ops }) {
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
    }

    const kind = { agents: 'agent', teams: 'team', workflows: 'workflow' }[segments[0]]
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