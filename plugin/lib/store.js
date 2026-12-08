/**
 * File-backed definition store.
 *
 * One JSON file per definition keeps the orchestration graphs reviewable in a
 * repository and diffable by humans. Writes are atomic (temp file + rename),
 * and a corrupt file is isolated with a warning instead of breaking the panel.
 */
import fs from 'node:fs'
import path from 'node:path'

const KINDS = new Set(['agents', 'teams', 'workflows', 'tools', 'runs', 'folders'])
const WRITE_THROTTLE_MS = 200

export function createStore({ dataDir }) {
  const root = path.resolve(dataDir)
  const warnings = []
  const runTimers = new Map()
  ensureLayout(root)

  function dirOf(kind) {
    assertKind(kind)
    return path.join(root, kind)
  }

  function fileOf(kind, id) {
    const safe = String(id || '').replace(/[^A-Za-z0-9._\u4e00-\u9fa5-]/g, '_').slice(0, 120)
    if (!safe) throw new Error('非法 id')
    return path.join(dirOf(kind), `${safe}.json`)
  }

  function list(kind) {
    const dir = dirOf(kind)
    const out = []
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      warnings.push(`读取 ${kind} 目录失败: ${error.message}`)
      return out
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue
      const file = path.join(dir, entry.name)
      try {
        out.push(JSON.parse(fs.readFileSync(file, 'utf8')))
      } catch (error) {
        warnings.push(`跳过损坏的文件 ${entry.name}: ${error.message}`)
      }
    }
    out.sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
    return out
  }

  function get(kind, id) {
    if (!id) return null
    const file = fileOf(kind, id)
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      if (error && error.code === 'ENOENT') return null
      throw new Error(`读取 ${kind}/${id} 失败: ${error.message}`)
    }
  }

  function save(kind, value) {
    const file = fileOf(kind, value.id)
    writeAtomic(file, value)
    return value
  }

  /** Remove one run without leaving a throttled writer behind. */
  function dropRun(id) {
    const timer = runTimers.get(id)
    if (timer) clearTimeout(timer)
    runTimers.delete(id)
    return remove('runs', id)
  }

  function remove(kind, id) {
    const file = fileOf(kind, id)
    try {
      fs.unlinkSync(file)
      return true
    } catch (error) {
      if (error && error.code === 'ENOENT') return false
      throw new Error(`删除 ${kind}/${id} 失败: ${error.message}`)
    }
  }

  /** Throttled run persistence: a running graph writes on every node event. */
  function saveRun(run) {
    const pending = runTimers.get(run.id)
    if (pending) return
    const timer = setTimeout(() => {
      runTimers.delete(run.id)
      try {
        save('runs', run)
      } catch (error) {
        warnings.push(`写入运行记录失败: ${error.message}`)
      }
    }, WRITE_THROTTLE_MS)
    if (typeof timer.unref === 'function') timer.unref()
    runTimers.set(run.id, timer)
  }

  function flushRun(run) {
    const timer = runTimers.get(run.id)
    if (timer) {
      clearTimeout(timer)
      runTimers.delete(run.id)
    }
    save('runs', run)
  }

  function listRuns(limit = 30) {
    const runs = list('runs')
    runs.sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0))
    return runs.slice(0, Math.max(1, Math.min(200, limit)))
  }

  function pruneRuns(keep = 200) {
    const runs = list('runs')
    runs.sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0))
    for (const run of runs.slice(keep)) {
      try {
        remove('runs', run.id)
      } catch {
        // best effort
      }
    }
  }

  function dispose() {
    for (const timer of runTimers.values()) clearTimeout(timer)
    runTimers.clear()
  }

  return {
    root,
    warnings,
    list,
    get,
    save,
    remove,
    dropRun,
    saveRun,
    flushRun,
    listRuns,
    pruneRuns,
    dispose,
  }
}

function assertKind(kind) {
  if (!KINDS.has(kind)) throw new Error(`未知的数据类型: ${kind}`)
}

function ensureLayout(root) {
  for (const kind of KINDS) {
    fs.mkdirSync(path.join(root, kind), { recursive: true })
  }
  const readme = path.join(root, 'README.md')
  if (!fs.existsSync(readme)) {
    fs.writeFileSync(
      readme,
      [
        '# Nightraid orchestration data',
        '',
        '- `agents/` — reusable agent definitions (prompt, goal, ports, model).',
        '- `teams/` — teams composed from agents, with a collaboration pattern.',
        '- `workflows/` — graphs of agents, teams, inputs, conditions, and outputs.',
        '- `runs/` — one record per execution, kept for audit and replay.',
        '',
        'These files are plain JSON: commit the ones you want to share.',
        '',
      ].join('\n'),
      'utf8',
    )
  }
}

function writeAtomic(file, value) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  const text = `${JSON.stringify(value, null, 2)}\n`
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}