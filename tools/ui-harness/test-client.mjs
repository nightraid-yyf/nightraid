/**
 * Smoke test for the client half of @local/nightriad-orchestrator.
 *
 * It mounts the exact bundle the Web page loads into a real React tree inside
 * jsdom, stubs `fetch`, and asserts:
 *   1. the bundle registers both slots through the plugin's apply(),
 *   2. the launcher renders and opens the editor,
 *   3. the editor renders a workflow graph (nodes, ports, edges) from the API,
 *   4. opening the agent editor renders its fields.
 *
 * This is a local harness, not shipped with the plugin.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { JSDOM } from 'jsdom'

const here = path.dirname(fileURLToPath(import.meta.url))
const bundlePath = path.resolve(here, '../../plugin/client.js')
const code = fs.readFileSync(bundlePath, 'utf8')

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://127.0.0.1:60652/',
  pretendToBeVisual: true,
})
global.window = dom.window
global.document = dom.window.document
for (const name of ['HTMLElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  global[name] = dom.window[name]
}
try {
  Object.defineProperty(global, 'navigator', { value: dom.window.navigator, configurable: true })
} catch {
  // newer Node exposes a read-only navigator; jsdom's is reachable from window
}
global.confirm = () => true

const state = {
  agents: [
    {
      id: 'recon',
      name: '侦察员',
      goal: '产出攻击面清单',
      systemPrompt: '你是侦察专家',
      instructions: '',
      inputs: [{ name: 'target', type: 'text', required: true, description: '' }],
      outputs: [{ name: 'text', type: 'text', description: '' }],
      outputFormat: 'text',
      model: { provider: null, model: null, reasoningEffort: null, temperature: null, maxTokens: null },
    },
  ],
  teams: [],
  workflows: [
    {
      id: 'flow-1',
      name: '示例流程',
      description: '输入 → 侦察 → 输出',
      version: 1,
      nodes: [
        { id: 'n1', type: 'input', name: '范围', position: { x: 20, y: 40 }, fields: [{ name: 'target', type: 'text', required: true }] },
        { id: 'n2', type: 'agent', name: '侦察员', position: { x: 320, y: 40 }, ref: 'recon', overrides: { goal: '', systemPrompt: '', outputFormat: '' } },
        { id: 'n3', type: 'output', name: '报告', position: { x: 640, y: 40 }, fields: [{ name: 'text', type: 'text' }] },
      ],
      edges: [
        { id: 'e1', from: { node: 'n1', port: 'target' }, to: { node: 'n2', port: 'target' }, condition: null },
        { id: 'e2', from: { node: 'n2', port: 'text' }, to: { node: 'n3', port: 'text' }, condition: null },
      ],
      viewport: { x: 0, y: 0, zoom: 1 },
    },
  ],
  runs: [],
  defaults: { provider: 'bailian', model: 'deepseek-v4.1-flash-1017', reasoningEffort: '' },
  dataDir: 'C:/tmp/nightriad',
  warnings: [],
}

const calls = []
global.fetch = async (url, options = {}) => {
  calls.push({ url: String(url), method: options.method || 'GET' })
  const target = String(url)
  let body = { ok: true }
  if (target.includes('/state')) body = state
  else if (target.includes('/models')) body = { providers: [{ id: 'bailian', name: 'Bailian' }], models: [{ id: 'm1', name: 'M1' }], defaults: state.defaults }
  else if (target.includes('/runs')) body = { runs: [] }
  else if (target.includes('/workflows/')) body = state.workflows[0]
  return { ok: true, status: 200, statusText: 'OK', text: async () => JSON.stringify(body) }
}
global.window.fetch = global.fetch

let factory = null
global.window.__ModuleLoader__ = {
  load: (entry) => {
    factory = entry.factory
  },
}

new Function('window', 'document', 'fetch', code)(global.window, global.document, global.fetch)
if (!factory) throw new Error('bundle did not register a factory')

const requireFromHere = createRequire(import.meta.url)
const React = requireFromHere('react')
const { createRoot } = requireFromHere('react-dom/client')
const { act } = requireFromHere('react-dom/test-utils')

const plugin = factory((name) => {
  if (name === 'react') return React
  throw new Error(`unexpected require: ${name}`)
})

const registrations = new Map()
const ctx = {
  slots: {
    inject(key, callback) {
      callback()
      return () => {}
    },
    register(spec, component) {
      registrations.set(spec.id, { spec, component })
      return () => registrations.delete(spec.id)
    },
  },
}
plugin.apply(ctx)

const results = []
const check = (name, condition, detail = '') => {
  results.push({ name, ok: Boolean(condition) })
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

check('registers launcher', registrations.has('nightriad.launcher'))
check('registers editor overlay', registrations.has('nightriad.editor'))

const Launcher = registrations.get('nightriad.launcher').component
const Panel = registrations.get('nightriad.editor').component

const container = document.getElementById('root')
const root = createRoot(container)
await act(async () => {
  root.render(React.createElement(Launcher, { wide: true }))
})
check('launcher renders a button', Boolean(container.querySelector('button')), container.innerHTML.slice(0, 80))

await act(async () => {
  container.querySelector('button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
})

const overlayHost = document.createElement('div')
document.body.appendChild(overlayHost)
const overlayRoot = createRoot(overlayHost)
await act(async () => {
  overlayRoot.render(React.createElement(Panel, {}))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 80))
})

const html = overlayHost.innerHTML
check('editor root rendered', html.includes('Nightriad 编排器'), html.slice(0, 120))
check('workflow loaded from API', html.includes('示例流程'))
check('canvas nodes rendered', html.includes('nr-node') && html.includes('侦察员'))
check('edges rendered', (html.match(/nr-edge/g) || []).length >= 2)
check('palette lists agent definition', html.includes('定义库'))

const editButtons = Array.from(overlayHost.querySelectorAll('button')).filter((button) => button.textContent === '✎')
if (editButtons.length > 0) {
  await act(async () => {
    editButtons[0].dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
  })
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 30))
  })
  const modalHtml = overlayHost.innerHTML
  check('agent editor modal opens', modalHtml.includes('编辑 Agent') || modalHtml.includes('新建 Agent'))
  check('agent editor shows prompt field', modalHtml.includes('systemPrompt'))
} else {
  check('agent editor modal opens', false, 'no edit button found')
}

// ---- exit affordances: the editor must always offer a way back to DSH
check('exit button is rendered', Boolean(overlayHost.querySelector('.nr-exit')), overlayHost.querySelector('.nr-exit')?.textContent || '')

// Close the dialog first so Esc reaches the panel.
const dialogBackdrop = overlayHost.querySelector('.nr-modal-back')
if (dialogBackdrop) {
  const closeButton = Array.from(dialogBackdrop.querySelectorAll('button')).find((button) => button.textContent === '取消')
  if (closeButton) {
    await act(async () => {
      closeButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
    })
  }
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
}
check('dialog closed before exit tests', !overlayHost.querySelector('.nr-modal-back'))

const exitButton = overlayHost.querySelector('.nr-exit')
await act(async () => {
  exitButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20))
})
check('exit button returns to DSH (panel unmounts)', overlayHost.innerHTML === '')

// Reopen through the launcher, then leave with Escape.
await act(async () => {
  container.querySelector('button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 40))
})
check('launcher reopens the editor', overlayHost.innerHTML.includes('Nightriad 编排器'))
await act(async () => {
  dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20))
})
check('Escape returns to DSH', overlayHost.innerHTML === '')

// Reopen once more and leave by clicking the dimmed backdrop.
await act(async () => {
  container.querySelector('button').dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true }))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 40))
})
const backdrop = overlayHost.querySelector('.nr-backdrop')
await act(async () => {
  backdrop.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true }))
})
await act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 20))
})
check('backdrop click returns to DSH', overlayHost.innerHTML === '')

const failed = results.filter((result) => !result.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
console.log(`fetch calls: ${calls.length}`)
process.exit(failed.length === 0 ? 0 : 1)