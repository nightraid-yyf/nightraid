/**
 * Browser half of @local/nightraid-orchestrator.
 *
 * A ComfyUI-style graph editor that occupies its own main panel, like
 * Automation tasks: one icon in the sidebar panel list selects it, and the
 * panel itself holds the canvas, inspector, and run panel. Everything the page
 * changes goes through the plugin's own HTTP route, so the agent tool and the
 * canvas share one implementation.
 */
window.__ModuleLoader__.load({
  id: '@local/nightraid-orchestrator',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useMemo, useCallback } = React
    // Same shared primitives PermissionSelect uses for its dropdown.
    const { Menu, IconChevronDownOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives')

    const PANEL_ID = 'nightraid'
    const PANEL_LABEL = '编排器'

    /** The sidebar label follows the page language when that is observable. */
    function panelLabel(ctx) {
      try {
        const locale = ctx.get('locale')
        const snapshot = locale && typeof locale.getLocale === 'function' ? locale.getLocale() : null
        const id = snapshot && (snapshot.id || snapshot.locale) ? String(snapshot.id || snapshot.locale) : ''
        if (id.toLowerCase().startsWith('en')) return 'Orchestrator'
      } catch {
        // fall back to the Chinese label
      }
      return PANEL_LABEL
    }

    // ---------------------------------------------------------------- api

    const API = '/nightraid/api'
    async function api(method, path, body) {
      const response = await fetch(API + path, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      })
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        data = { error: text }
      }
      if (!response.ok) {
        const error = new Error((data && data.error) || response.statusText)
        error.errors = (data && data.errors) || []
        throw error
      }
      return data
    }

    // ---------------------------------------------------------------- constants

    const TYPE_LABEL = { text: '文本', json: 'JSON', number: '数值', list: '数组', context: '上下文', image: '图片', file: '文件', dir: '目录', any: '任意' }
    const OUTPUT_TYPE_LABEL = { text: '文本', json: 'JSON', number: '数值', list: '数组', any: '任意' }
    const NODE_META = {
      agent: { label: 'Agent', color: 'var(--dsw-alias-brand-primary)' },
      team: { label: 'Team', color: '#8b5cf6' },
      input: { label: '输入', color: '#0f9d58' },
      output: { label: '输出', color: '#d97706' },
      tool: { label: '工具', color: '#0ea5e9' },
      condition: { label: '条件', color: '#64748b' },
    }
    const PATTERN_LABEL = {
      sequential: '顺序接力',
      parallel: '并行分头',
      supervisor: '主管调度',
      debate: '多轮辩论',
    }
    const CONDITION_LABEL = {
      always: '总是触发',
      contains: '包含',
      'not-contains': '不包含',
      equals: '等于',
      'not-equals': '不等于',
      regex: '正则匹配',
      'json-path': 'JSON 字段',
      number: '数值比较',
    }
    const STATUS_LABEL = {
      pending: '等待',
      running: '运行中',
      done: '完成',
      succeeded: '成功',
      failed: '失败',
      skipped: '已跳过',
      blocked: '被阻断',
      cancelled: '已取消',
    }
    const ROLE_LABEL = {
      agent: 'Agent',
      member: '成员',
      parallel: '并行成员',
      plan: '拆解',
      synthesis: '汇总',
      debate: '辩论',
    }

    const NODE_W = 228
    const HEADER_H = 36
    const ROW_H = 24
    const FOOTER_H = 12

    function statusLabel(status) {
      return STATUS_LABEL[status] || status || ''
    }

    function nodePortsClient(node, defs) {
      const agent = (id) => defs.agents.find((a) => a.id === id)
      const team = (id) => defs.teams.find((t) => t.id === id)
      switch (node.type) {
        case 'input':
          return { inputs: [], outputs: (node.fields || []).map((f) => ({ name: f.name, type: f.type })) }
        case 'output':
          return { inputs: (node.fields || []).map((f) => ({ name: f.name, type: f.type })), outputs: [] }
        case 'agent': {
          const a = agent(node.ref)
          return {
            inputs: (a ? a.inputs : []).map((p) => ({ name: p.name, type: p.type })),
            outputs: (a ? a.outputs : []).map((p) => ({ name: p.name, type: p.type })),
          }
        }
        case 'team': {
          const t = team(node.ref)
          return {
            inputs: (t ? t.inputs : []).map((p) => ({ name: p.name, type: p.type })),
            outputs: (t ? t.outputs : []).map((p) => ({ name: p.name, type: p.type })),
          }
        }
        case 'tool': {
          const t = (defs.tools || []).find((item) => item.id === node.ref)
          return {
            inputs: (t ? t.inputs : []).map((p) => ({ name: p.name, type: p.type })),
            outputs: (t ? t.outputs : []).map((p) => ({ name: p.name, type: p.type })),
          }
        }
        case 'condition':
          return {
            inputs: [{ name: 'in', type: 'any' }],
            outputs: [{ name: 'pass', type: 'any' }, { name: 'fail', type: 'any' }],
          }
        default:
          return { inputs: [], outputs: [] }
      }
    }

    function nodeGeometry(node, defs) {
      const ports = nodePortsClient(node, defs)
      const rows = Math.max(ports.inputs.length, ports.outputs.length, 1)
      return { width: NODE_W, height: HEADER_H + rows * ROW_H + FOOTER_H, ports }
    }

    function portPoint(node, geo, role, index) {
      return {
        x: role === 'in' ? node.position.x : node.position.x + geo.width,
        y: node.position.y + HEADER_H + index * ROW_H + ROW_H / 2,
      }
    }

    function edgePath(from, to) {
      const dx = Math.max(40, Math.abs(to.x - from.x) * 0.5)
      return `M ${from.x} ${from.y} C ${from.x + dx} ${from.y}, ${to.x - dx} ${to.y}, ${to.x} ${to.y}`
    }

    function compatibleTypes(from, to) {
      if (!from || !to) return true
      if (from === 'any' || to === 'any') return true
      if (from === to) return true
      // A directory can be split into files or a list; a list can feed a
      // scalar port when the edge forks per element.
      if (from === 'dir' && (to === 'file' || to === 'list')) return true
      if (from === 'list' && ['text', 'json', 'number', 'file'].includes(to)) return true
      return false
    }

    /** Agent nodes linked to `nodeId` through interaction edges (a council). */
    function councilMembers(workflow, nodeId) {
      const parent = new Map()
      for (const node of workflow.nodes) parent.set(node.id, node.id)
      const find = (id) => {
        let current = id
        while (parent.get(current) !== current) current = parent.get(current)
        return current
      }
      for (const edge of workflow.edges) {
        if (edge.kind !== 'interaction') continue
        if (!parent.has(edge.from.node) || !parent.has(edge.to.node)) continue
        const a = find(edge.from.node)
        const b = find(edge.to.node)
        if (a !== b) parent.set(a, b)
      }
      const root = find(nodeId)
      return workflow.nodes
        .filter((node) => node.type === 'agent' && find(node.id) === root)
        .map((node) => ({ id: node.id, name: node.name || node.id }))
    }

    function createsCycle(edges, fromNode, toNode) {
      if (fromNode === toNode) return true
      const adjacency = new Map()
      for (const edge of edges) {
        if (!adjacency.has(edge.from.node)) adjacency.set(edge.from.node, [])
        adjacency.get(edge.from.node).push(edge.to.node)
      }
      const seen = new Set()
      const stack = [toNode]
      while (stack.length) {
        const id = stack.pop()
        if (id === fromNode) return true
        if (seen.has(id)) continue
        seen.add(id)
        for (const next of adjacency.get(id) || []) stack.push(next)
      }
      return false
    }

    function uid(prefix) {
      return `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}`
    }

    /** Pointer capture is best-effort: some environments do not implement it. */
    function capturePointer(element, pointerId) {
      try {
        if (element && typeof element.setPointerCapture === 'function') element.setPointerCapture(pointerId)
      } catch {
        // dragging still works without capture while the pointer stays inside
      }
    }

    function emptyNode(type, patch) {
      const base = { id: uid(type), type, name: '', position: { x: 0, y: 0 } }
      let node
      if (type === 'input') node = { ...base, name: '输入', fields: [{ name: 'text', type: 'text', required: false }] }
      else if (type === 'output') node = { ...base, name: '输出', fields: [{ name: 'text', type: 'text' }], targetDir: '', naming: 'run' }
      else if (type === 'agent') node = { ...base, name: 'Agent', ref: '', overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      else if (type === 'team') node = { ...base, name: 'Team', ref: '', overrides: { goal: '' } }
      else node = { ...base, name: '条件', test: { kind: 'contains', value: '' } }
      return Object.assign(node, patch || {})
    }

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function fmtTime(ms) {
      if (!ms) return '—'
      const d = new Date(ms)
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    }

    function describeCondition(condition) {
      if (!condition || condition.kind === 'always') return '总是'
      const label = CONDITION_LABEL[condition.kind] || condition.kind
      if (condition.kind === 'json-path') return `${label} ${condition.path || '?'} ${condition.op} ${condition.value}`
      if (condition.kind === 'number') {
        const upper = condition.op === 'between' ? ` ~ ${condition.value2}` : ''
        return `${label} ${condition.op} ${condition.value}${upper}`
      }
      if (condition.kind === 'regex') return `${label} /${condition.value}/`
      return `${label}「${condition.value}」`
    }

    // ---------------------------------------------------------------- styles

    const CSS = `
      .nr-root{--nr-agent:var(--dsw-alias-brand-primary);--nr-team:#8b5cf6;--nr-input:#0f9d58;--nr-output:#d97706;--nr-cond:#64748b;
        position:relative;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);
        color:var(--dsw-alias-label-primary);font-size:13px;pointer-events:auto;
        flex:1 1 auto;width:100%;height:100%;min-height:0;overflow:hidden}
      .nr-top{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;
        border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
      .nr-title{font-weight:600;font-size:13px;margin-right:4px;white-space:nowrap}
      .nr-spacer{flex:1}
      .nr-btn{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 10px;border-radius:6px;
        border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);
        cursor:pointer;font-size:12px;white-space:nowrap}
      .nr-btn:hover:not(:disabled){border-color:var(--dsw-alias-border-l2)}
      .nr-btn:disabled{opacity:.4;cursor:not-allowed}
      .nr-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}
      .nr-btn.danger{color:var(--dsw-alias-state-error-primary)}
      .nr-btn.ghost{background:transparent;border-color:transparent}
      .nr-input,.nr-select,.nr-area{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1);
        background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:6px;padding:6px 8px;font-size:12px;
        font-family:inherit;outline:none}
      .nr-input:focus,.nr-select:focus,.nr-area:focus{border-color:var(--dsw-alias-brand-primary)}
      .nr-area{resize:vertical;min-height:72px;line-height:1.5}
      .nr-body{flex:1;display:flex;min-height:0;position:relative}
      .nr-left{width:216px;border-right:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
        overflow:auto;padding:10px;display:flex;flex-direction:column;gap:14px}
      .nr-right{width:312px;border-left:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);
        overflow:auto;padding:12px;display:flex;flex-direction:column;gap:12px}
      .nr-center{flex:1;min-width:0;display:flex;flex-direction:column;position:relative}
      .nr-sec{font-size:11px;letter-spacing:.02em;color:var(--dsw-alias-label-secondary);margin-bottom:6px}
      .nr-pal{display:flex;flex-direction:column;gap:5px}
      .nr-folder{display:flex;align-items:center;gap:4px;padding:2px 4px;border-radius:5px;cursor:pointer;
        color:var(--dsw-alias-label-secondary);font-size:11px;user-select:none}
      .nr-folder:hover{background:var(--dsw-alias-interactive-bg-hover)}
      .nr-folder-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600}
      .nr-folder-count{color:var(--dsw-alias-label-tertiary);margin-left:auto}
      .nr-folder-body{padding-left:8px;display:flex;flex-direction:column;gap:4px}
      .nr-folder-caret{width:10px;display:inline-flex;justify-content:center;color:var(--dsw-alias-label-tertiary)}
      .nr-folder-remove{margin-left:4px;color:var(--dsw-alias-label-tertiary);padding:0 3px;border-radius:4px}
      .nr-folder-remove:hover{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover)}
      .nr-folder.drop{outline:1px dashed var(--dsw-alias-brand-primary);outline-offset:-1px;
        background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent)}
      .nr-item[draggable="true"]{cursor:grab}
      .nr-search{height:24px;border-radius:var(--dsw-radius-sm);border:.5px solid var(--dsw-alias-border-l2);
        background:transparent;color:var(--dsw-alias-label-primary);font-size:11px;padding:0 6px;outline:none;margin-bottom:4px}
      .nr-search:focus{border-color:var(--dsw-alias-brand-primary)}
      .nr-pal-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer;
        border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2)}
      .nr-pal-item:hover:not(.disabled){border-color:var(--dsw-alias-brand-primary)}
      .nr-pal-item.disabled{opacity:.45;cursor:not-allowed}
      .nr-dot{width:8px;height:8px;border-radius:50%;flex:none}
      .nr-mini{font-size:11px;color:var(--dsw-alias-label-secondary)}
      .nr-canvas{position:relative;flex:1;overflow:hidden;cursor:grab;touch-action:none;
        background-color:var(--dsw-alias-bg-base);
        background-image:radial-gradient(var(--dsw-alias-border-l1) 1px, transparent 1px);
        background-repeat:repeat}
      .nr-canvas.panning{cursor:grabbing}
      .nr-canvas.linking{cursor:crosshair}
      .nr-world{position:absolute;left:0;top:0;transform-origin:0 0}
      .nr-edges{position:absolute;left:0;top:0;overflow:visible;pointer-events:none}
      .nr-edge-hit{pointer-events:stroke;stroke:transparent;stroke-width:16;fill:none;cursor:pointer}
      .nr-edge{fill:none;stroke:var(--dsw-alias-border-l2);stroke-width:2}
      .nr-edge.sel{stroke:var(--dsw-alias-brand-primary);stroke-width:2.5}
      .nr-edge.conditional{stroke-dasharray:5 4}
      .nr-edge.dim{opacity:.35}
      .nr-node{position:absolute;box-sizing:border-box;border-radius:10px;border:1px solid var(--dsw-alias-border-l2);
        background:var(--dsw-alias-bg-layer-1);box-shadow:0 2px 10px rgba(0,0,0,.12);cursor:move;user-select:none}
      .nr-node.sel{border-color:var(--dsw-alias-brand-primary);box-shadow:0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent)}
      .nr-node.running{border-color:var(--dsw-alias-brand-primary);animation:nr-pulse 1.4s ease-in-out infinite}
      @keyframes nr-pulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, transparent)}50%{box-shadow:0 0 0 5px transparent}}
      .nr-node.done{border-color:var(--dsw-alias-state-success-primary)}
      .nr-node.failed{border-color:var(--dsw-alias-state-error-primary)}
      .nr-node.skipped,.nr-node.blocked{opacity:.55;border-style:dashed}
      .nr-node-head{display:flex;align-items:center;gap:6px;height:36px;padding:0 8px;box-sizing:border-box;
        border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:9px 9px 0 0}
      .nr-node-kind{font-size:10px;padding:1px 5px;border-radius:4px;letter-spacing:.02em;flex:none;font-weight:600}
      .nr-node-name{font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
      .nr-node-body{display:flex;justify-content:space-between;padding:0 0 6px;box-sizing:border-box}
      .nr-col{display:flex;flex-direction:column;min-width:0;flex:1}
      .nr-col.out{align-items:flex-end}
      .nr-row{height:24px;display:flex;align-items:center;gap:5px;font-size:11px;color:var(--dsw-alias-label-secondary);
        padding:0 10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
      .nr-port{position:absolute;width:11px;height:11px;border-radius:50%;border:2px solid var(--dsw-alias-bg-layer-1);
        background:var(--dsw-alias-border-l2);cursor:crosshair;z-index:2}
      .nr-port:hover,.nr-port.compat{background:var(--dsw-alias-brand-primary)}
      .nr-port.compat{box-shadow:0 0 0 3px color-mix(in srgb, var(--dsw-alias-brand-primary) 30%, transparent)}
      .nr-port.in{left:-6px}
      .nr-port.out{right:-6px}
      .nr-status{font-size:10px;color:var(--dsw-alias-label-secondary);padding:0 10px;overflow:hidden;
        text-overflow:ellipsis;white-space:nowrap}
      .nr-bar{display:flex;align-items:center;gap:10px;padding:7px 12px;border-top:1px solid var(--dsw-alias-border-l1);
        background:var(--dsw-alias-bg-layer-1);font-size:12px}
      .nr-modal-back{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;z-index:60}
      .nr-modal{width:min(720px,92vw);max-height:86vh;display:flex;flex-direction:column;border-radius:10px;
        background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);overflow:hidden}
      .nr-modal.wide{width:min(940px,94vw)}
      .nr-modal-head{display:flex;align-items:center;gap:8px;padding:12px 14px;border-bottom:1px solid var(--dsw-alias-border-l1);font-weight:600}
      .nr-modal-body{padding:14px;overflow:auto;display:flex;flex-direction:column;gap:12px}
      .nr-modal-foot{display:flex;gap:8px;justify-content:flex-end;padding:10px 14px;border-top:1px solid var(--dsw-alias-border-l1)}
      .nr-field{display:flex;flex-direction:column;gap:4px}
      .nr-field > label{font-size:11px;color:var(--dsw-alias-label-secondary)}
      .nr-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
      .nr-grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:10px}
      .nr-rowline{display:grid;gap:6px;align-items:center}
      .nr-banner{padding:8px 10px;border-radius:8px;font-size:12px;line-height:1.5;
        background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
        color:var(--dsw-alias-state-error-primary);border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 35%, transparent)}
      .nr-banner.overlay{position:absolute;left:12px;right:12px;top:8px;z-index:5}
      .nr-chip{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:999px;font-size:11px;
        background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
      .nr-hr{height:1px;background:var(--dsw-alias-border-l1);margin:2px 0}
      .nr-list{display:flex;flex-direction:column;gap:5px}
      .nr-item{display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer;
        border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);font-size:12px}
      .nr-item:hover{border-color:var(--dsw-alias-border-l2)}
      .nr-item.active{border-color:var(--dsw-alias-brand-primary)}
      .nr-item-name{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .nr-item-actions{display:none;gap:2px}
      .nr-item:hover .nr-item-actions{display:flex}
      .nr-mono{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;white-space:pre-wrap;word-break:break-word}
      .nr-scroll{overflow:auto;max-height:220px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px;background:var(--dsw-alias-bg-base)}
      .nr-empty{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;padding:8px 0}
      .nr-toast{position:absolute;right:16px;bottom:56px;z-index:8;padding:8px 12px;border-radius:8px;font-size:12px;
        background:var(--dsw-alias-bg-overlay);border:1px solid var(--dsw-alias-border-l2);
        box-shadow:0 6px 20px rgba(0,0,0,.18);display:flex;gap:10px;align-items:center}
      .nr-table{width:100%;border-collapse:collapse;font-size:11px}
      .nr-table td{padding:2px 4px;border-bottom:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
      .nr-table td:first-child{color:var(--dsw-alias-label-primary)}
      .nr-sess{display:flex;gap:10px;min-height:300px}
      .nr-sess-list{width:184px;flex:none;display:flex;flex-direction:column;gap:4px;max-height:58vh;overflow:auto}
      .nr-sess-body{flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;max-height:58vh;overflow:auto}
      .nr-msg{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-base)}
      .nr-msg-head{display:flex;align-items:center;gap:8px;padding:6px 10px;background:var(--dsw-alias-bg-layer-2);
        font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer;list-style:none}
      .nr-msg-head::-webkit-details-marker{display:none}
      .nr-msg-body{padding:8px 10px;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.55;
        max-height:240px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
      .nr-node-msg{position:absolute;right:6px;top:7px;height:20px;padding:0 6px;border-radius:5px;font-size:10px;
        border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);
        color:var(--dsw-alias-label-secondary);cursor:pointer;display:inline-flex;align-items:center;gap:3px}
      .nr-node-msg:hover{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
      .nr-interaction-handle{position:absolute;right:64px;top:8px;height:18px;min-width:20px;padding:0 4px;border-radius:9px;
        font-size:10px;display:inline-flex;align-items:center;justify-content:center;cursor:crosshair;
        border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);z-index:3}
      .nr-interaction-handle:hover{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
      .nr-edge.interaction{stroke:var(--dsw-alias-state-warn-primary);stroke-width:1.8;stroke-dasharray:2 5}
      .nr-edge.interaction.sel{stroke-width:2.6}

      /* Trigger copied from PermissionSelect.module.css. The popup card, its
         rows and the trailing check come from the shared Menu primitive, so
         the control matches the permission and model menus exactly. */
      .nr-run-control{display:inline-flex;align-items:center;gap:4px;min-width:0}
      .nr-pick-trigger{display:inline-flex;align-items:center;gap:4px;min-width:0;max-width:220px;height:28px;
        padding:0 4px 0 8px;border:none;border-radius:var(--dsw-radius-sm);outline:none;background:transparent;
        color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px;font-weight:500;cursor:pointer}
      @media (hover:hover){.nr-pick-trigger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
      .nr-pick-trigger:focus-visible{box-shadow:0 0 0 2px var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary))}
      .nr-pick-trigger:disabled{color:var(--dsw-alias-label-dimmed);cursor:default}
      .nr-pick-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .nr-pick-chevron{display:inline-flex;flex:0 0 auto;color:var(--dsw-alias-label-caption);
        transition:transform 120ms ease}
      .nr-pick-chevron.open{transform:rotate(180deg)}
      .nr-message-handle{position:absolute;right:92px;top:8px;height:18px;min-width:20px;padding:0 4px;border-radius:9px;
        font-size:10px;display:inline-flex;align-items:center;justify-content:center;cursor:alias;
        border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);z-index:3}
      .nr-message-handle:hover{border-color:var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
      .nr-retry-handle{position:absolute;right:120px;top:8px;height:18px;min-width:20px;padding:0 4px;border-radius:9px;
        font-size:10px;display:inline-flex;align-items:center;justify-content:center;cursor:alias;
        border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);z-index:3}
      .nr-retry-handle:hover{border-color:#8b5cf6;color:#8b5cf6}
      .nr-edge.retry{stroke:#8b5cf6;stroke-width:1.8;stroke-dasharray:8 3 2 3}
      .nr-edge.retry.sel{stroke-width:2.6}
      .nr-edge.message{stroke:var(--dsw-alias-state-success-primary);stroke-width:1.8;stroke-dasharray:6 4}
      .nr-edge.message.sel{stroke-width:2.6}
      .nr-media-pick{display:flex;flex-direction:column;gap:6px;padding:8px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px}
    `

    // ---------------------------------------------------------------- atoms

    function Btn(props) {
      const { variant, children, ...rest } = props
      return h('button', { ...rest, type: 'button', className: `nr-btn${variant ? ' ' + variant : ''}` }, children)
    }

    function Field(props) {
      return h('div', { className: 'nr-field' }, props.label ? h('label', null, props.label) : null, props.children)
    }

    function TextInput(props) {
      return h('input', { ...props, className: 'nr-input' })
    }

    function TextArea(props) {
      return h('textarea', { ...props, className: 'nr-area' })
    }

    function Select(props) {
      const { options, ...rest } = props
      return h(
        'select',
        { ...rest, className: 'nr-select' },
        (options || []).map((option) => h('option', { key: option.value, value: option.value }, option.label)),
      )
    }

    function Modal(props) {
      const bodyRef = useRef(null)
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            event.preventDefault()
            props.onClose()
          }
        }
        window.addEventListener('keydown', onKey, true)
        const focusable = bodyRef.current && bodyRef.current.querySelector('input, textarea, select, button')
        if (focusable) focusable.focus()
        return () => {
          window.removeEventListener('keydown', onKey, true)
        }
      }, [props.onClose])
      return h(
        'div',
        { className: 'nr-modal-back', onPointerDown: (e) => { if (e.target === e.currentTarget) props.onClose() } },
        h(
          'div',
          { className: `nr-modal${props.wide ? ' wide' : ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': props.title },
          h('div', { className: 'nr-modal-head' }, props.title, h('span', { className: 'nr-spacer' }), props.headExtra || null),
          h('div', { className: 'nr-modal-body', ref: bodyRef }, props.children),
          props.footer ? h('div', { className: 'nr-modal-foot' }, props.footer) : null,
        ),
      )
    }

    function StatusPill(props) {
      const { status } = props
      const color =
        status === 'succeeded' || status === 'done' ? 'var(--dsw-alias-state-success-primary)'
          : status === 'failed' ? 'var(--dsw-alias-state-error-primary)'
            : status === 'running' ? 'var(--dsw-alias-brand-primary)'
              : status === 'skipped' || status === 'blocked' ? 'var(--dsw-alias-state-warn-primary)'
                : 'var(--dsw-alias-state-idle-primary)'
      return h('span', { className: 'nr-chip' }, h('span', { className: 'nr-dot', style: { background: color } }), statusLabel(status) || '—')
    }

    // ---------------------------------------------------------------- port rows

    function PortRows(props) {
      const { value, onChange, showRequired } = props
      const labels = props.types === 'output' ? OUTPUT_TYPE_LABEL : TYPE_LABEL
      const rows = value || []
      const update = (index, patch) => {
        onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
      }
      return h(
        'div',
        { className: 'nr-list' },
        rows.map((row, index) =>
          h(
            'div',
            { key: index, className: 'nr-rowline', style: { gridTemplateColumns: '1fr 92px auto' } },
            h(TextInput, {
              value: row.name,
              placeholder: '端口名',
              onChange: (e) => update(index, { name: e.target.value }),
            }),
            h(Select, {
              value: row.type || 'text',
              options: Object.keys(labels).map((t) => ({ value: t, label: labels[t] })),
              onChange: (e) => update(index, { type: e.target.value }),
            }),
            h(
              'div',
              { style: { display: 'flex', gap: 4, alignItems: 'center' } },
              showRequired
                ? h('label', { className: 'nr-mini', style: { display: 'flex', alignItems: 'center', gap: 4 } },
                  h('input', { type: 'checkbox', checked: Boolean(row.required), onChange: (e) => update(index, { required: e.target.checked }) }),
                  '必填')
                : null,
              h(Btn, { variant: 'ghost', title: '删除端口', onClick: () => onChange(rows.filter((_, i) => i !== index)) }, '×'),
            ),
          ),
        ),
        h(Btn, { variant: 'ghost', onClick: () => onChange([...rows, { name: `port${rows.length + 1}`, type: 'text', required: false }]) }, '+ 端口'),
      )
    }

    // ---------------------------------------------------------------- panel icon

    function NightraidIcon(props) {
      const size = Number(props && props.size) || 18
      const active = Boolean(props && props.active)
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 36 36',
          'aria-hidden': true,
          style: { display: 'block', color: active ? 'var(--dsw-alias-brand-primary)' : 'currentColor' },
        },
        h('g', { fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round' },
          h('path', { d: 'M18 12v3.5c0 2.2-1.8 4-4 4h-1.6M18 12v3.5c0 2.2 1.8 4 4 4h1.6' })),
        h('rect', { x: 12.5, y: 4, width: 11, height: 8, rx: 2.5, fill: 'currentColor' }),
        h('rect', { x: 4, y: 23, width: 9, height: 8, rx: 2, fill: 'currentColor', opacity: 0.7 }),
        h('rect', { x: 23, y: 23, width: 9, height: 8, rx: 2, fill: 'currentColor', opacity: 0.7 }),
      )
    }

    // ---------------------------------------------------------------- style injection

    /** Insert the stylesheet once, for every surface (panel and composer row). */
    function ensureStyles() {
      if (document.getElementById('nightraid-styles') !== null) return
      const style = document.createElement('style')
      style.id = 'nightraid-styles'
      style.textContent = CSS
      document.head.appendChild(style)
    }

    // ---------------------------------------------------------------- panel

    /** The main-panel surface: the same editor, sized by the shell. */
    function NightraidPanel() {
      return h('div', { className: 'nr-root' }, h(Orchestrator, {}))
    }

    // ---------------------------------------------------------------- orchestrator

    function Orchestrator() {
      const [catalog, setCatalog] = useState(null)
      const [workflow, setWorkflow] = useState(null)
      const [selection, setSelection] = useState({ nodes: [], edge: null })
      const [modal, setModal] = useState(null)
      const [sessionView, setSessionView] = useState(null)
      const [subRunView, setSubRunView] = useState(null)
      const [exampleOpen, setExampleOpen] = useState(false)
      const [run, setRun] = useState(null)
      const [error, setError] = useState('')
      const [notice, setNotice] = useState('')
      const [saveState, setSaveState] = useState('idle')
      const [view, setView] = useState({ x: 40, y: 40, zoom: 1 })
      const [bottomTab, setBottomTab] = useState('summary')
      const saveTimer = useRef(null)
      const saveSeq = useRef(0)
      const history = useRef([])
      const lastHistory = useRef(0)
      const noticeTimer = useRef(null)
      const latestWorkflow = useRef(null)

      const defs = catalog || { agents: [], teams: [], workflows: [], runs: [], defaults: {}, dataDir: '', warnings: [] }
      const running = Boolean(run && run.status === 'running')

      useEffect(() => {
        latestWorkflow.current = workflow
      }, [workflow])

      const flash = useCallback((message) => {
        setNotice(message)
        if (noticeTimer.current) clearTimeout(noticeTimer.current)
        noticeTimer.current = setTimeout(() => setNotice(''), 2600)
      }, [])

      const refresh = useCallback(async () => {
        try {
          const state = await api('GET', '/state')
          setCatalog(state)
          return state
        } catch (err) {
          setError(`加载失败: ${err.message}`)
          return null
        }
      }, [])

      useEffect(() => {
        refresh().then((state) => {
          if (!state) return
          const first = state.workflows && state.workflows[0]
          if (first) setWorkflow(clone(first))
          // Re-attach to a run that kept going while this panel was hidden.
          const activeRun = (state.runs || []).find((item) => item.status === 'running' && (!first || item.workflowId === first.id))
          if (activeRun) setRun(activeRun)
        })
      }, [refresh])

      // Debounced auto-save of the whole workflow document.
      const scheduleSave = useCallback((next) => {
        if (!next || !next.id) return
        setSaveState('saving')
        if (saveTimer.current) clearTimeout(saveTimer.current)
        saveTimer.current = setTimeout(async () => {
          const seq = ++saveSeq.current
          try {
            const saved = await api('PUT', `/workflows/${encodeURIComponent(next.id)}`, next)
            if (seq !== saveSeq.current) return
            setSaveState('saved')
            setError('')
            setCatalog((current) => {
              if (!current) return current
              const workflows = current.workflows.some((w) => w.id === saved.id)
                ? current.workflows.map((w) => (w.id === saved.id ? saved : w))
                : [saved, ...current.workflows]
              return { ...current, workflows }
            })
          } catch (err) {
            if (seq !== saveSeq.current) return
            setSaveState('error')
            setError(`保存失败: ${err.message}`)
          }
        }, 650)
      }, [])

      // The panel unmounts when another main panel is selected, so flush a
      // pending debounced save instead of losing the last edit.
      useEffect(() => () => {
        if (!saveTimer.current) return
        clearTimeout(saveTimer.current)
        const pending = latestWorkflow.current
        if (!pending || !pending.id) return
        try {
          fetch(`${API}/workflows/${encodeURIComponent(pending.id)}`, {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(pending),
            keepalive: true,
          }).catch(() => {})
        } catch {
          // navigation wins; the next mount reloads the stored version
        }
      }, [])

      const mutate = useCallback((mutator, options) => {
        setWorkflow((current) => {
          if (!current) return current
          const now = Date.now()
          if (!options || !options.silent) {
            if (now - lastHistory.current > 300) {
              history.current.push(clone(current))
              if (history.current.length > 30) history.current.shift()
              lastHistory.current = now
            }
          }
          const next = mutator(clone(current))
          scheduleSave(next)
          return next
        })
      }, [scheduleSave])

      const undo = useCallback(() => {
        const previous = history.current.pop()
        if (!previous) {
          flash('没有可撤销的操作')
          return
        }
        setWorkflow(previous)
        setSelection({ nodes: [], edge: null })
        scheduleSave(previous)
        setNotice('已撤销')
        setTimeout(() => setNotice(''), 1500)
      }, [scheduleSave, flash])

      // Run polling.
      useEffect(() => {
        if (!run || run.status !== 'running') return undefined
        let cancelled = false
        const timer = setInterval(async () => {
          try {
            const latest = await api('GET', `/runs/${encodeURIComponent(run.id)}`)
            if (cancelled) return
            setRun(latest)
            if (latest.status !== 'running') refresh()
          } catch {
            // keep polling; a transient failure should not kill the panel
          }
        }, 700)
        return () => {
          cancelled = true
          clearInterval(timer)
        }
      }, [run, refresh])

      const updateNode = useCallback((id, patch) => {
        mutate((draft) => {
          draft.nodes = draft.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node))
          return draft
        })
      }, [mutate])

      const updateEdge = useCallback((id, patch) => {
        mutate((draft) => {
          draft.edges = draft.edges.map((edge) => (edge.id === id ? { ...edge, ...patch } : edge))
          return draft
        })
      }, [mutate])

      const worldCenter = useCallback(() => {
        const canvas = document.querySelector('.nr-canvas')
        const rect = canvas ? canvas.getBoundingClientRect() : { width: 900, height: 600 }
        return { x: (rect.width / 2 - view.x) / view.zoom, y: (rect.height / 2 - view.y) / view.zoom }
      }, [view])

      const addNode = useCallback((type, patch) => {
        const center = worldCenter()
        const offset = workflow ? (workflow.nodes.length % 6) * 26 : 0
        const node = emptyNode(type, {
          ...patch,
          position: { x: Math.round(center.x - NODE_W / 2 + offset), y: Math.round(center.y - 60 + offset) },
        })
        mutate((draft) => {
          draft.nodes.push(node)
          return draft
        })
        setSelection({ nodes: [node.id], edge: null })
      }, [mutate, view, workflow])

      const removeSelection = useCallback(() => {
        const { nodes, edge } = selection
        if (edge) {
          mutate((draft) => {
            draft.edges = draft.edges.filter((item) => item.id !== edge)
            return draft
          })
          setSelection({ nodes: [], edge: null })
          flash('已删除连线')
          return
        }
        if (nodes.length === 0) return
        mutate((draft) => {
          const set = new Set(nodes)
          draft.nodes = draft.nodes.filter((node) => !set.has(node.id))
          draft.edges = draft.edges.filter((item) => !set.has(item.from.node) && !set.has(item.to.node))
          return draft
        })
        setSelection({ nodes: [], edge: null })
        flash(`已删除 ${nodes.length} 个节点`)
      }, [mutate, selection, flash])

      // Keyboard: delete removes the selection, Ctrl+Z undoes, unless typing.
      useEffect(() => {
        const onKey = (event) => {
          const tag = (document.activeElement && document.activeElement.tagName) || ''
          if (['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
          const mod = event.ctrlKey || event.metaKey
          if (mod && String(event.key).toLowerCase() === 'z') {
            event.preventDefault()
            undo()
            return
          }
          if (event.key === 'Delete' || event.key === 'Backspace') {
            event.preventDefault()
            removeSelection()
          }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [removeSelection, undo])

      const connect = useCallback((from, to) => {
        if (!workflow) return
        if (from.node === to.node) {
          flash('不能连接同一个节点')
          return
        }
        if (createsCycle(workflow.edges, from.node, to.node)) {
          // A back edge is allowed as a bounded retry: it never gates readiness.
          mutate((draft) => {
            draft.edges.push({
              id: uid('edge'),
              from: { node: from.node, port: from.port },
              to: { node: to.node, port: to.port },
              kind: 'retry',
              condition: null,
              fork: false,
              passContext: false,
              rounds: 2,
            })
            return draft
          })
          setError('')
          flash('这条会形成环,已按「重试回边」创建:源端口有值时,目标节点会重跑(最多 2 轮)')
          return
        }
        const existingCount = workflow.edges.filter((edge) => (edge.kind || 'data') === 'data' && edge.to.node === to.node && edge.to.port === to.port).length
        mutate((draft) => {
          draft.edges.push({
            id: uid('edge'),
            from: { node: from.node, port: from.port },
            to: { node: to.node, port: to.port },
            kind: 'data',
            condition: null,
            fork: false,
          })
          return draft
        })
        setError('')
        if (existingCount > 0) flash('同一输入端口可以接多条线:只有条件命中的那条会提供值')
      }, [mutate, workflow, flash])

      const validateForRun = useCallback(() => {
        if (!workflow) return { ok: false, problems: [] }
        const problems = []
        const nodeIds = new Set(workflow.nodes.map((n) => n.id))
        for (const node of workflow.nodes) {
          if ((node.type === 'agent' || node.type === 'team') && !node.ref) {
            problems.push({ nodeId: node.id, message: `节点「${node.name || node.id}」还没有绑定 ${node.type === 'agent' ? 'agent' : 'team'} 定义` })
          }
          if (node.type === 'agent' && node.ref && !defs.agents.some((a) => a.id === node.ref)) {
            problems.push({ nodeId: node.id, message: `节点「${node.name || node.id}」引用的 agent 已不存在` })
          }
          if (node.type === 'team' && node.ref && !defs.teams.some((t) => t.id === node.ref)) {
            problems.push({ nodeId: node.id, message: `节点「${node.name || node.id}」引用的 team 已不存在` })
          }
        }
        for (const edge of workflow.edges) {
          if (!nodeIds.has(edge.from.node) || !nodeIds.has(edge.to.node)) {
            problems.push({ nodeId: edge.from.node, message: '存在悬空连线' })
          }
        }
        return { ok: problems.length === 0, problems }
      }, [workflow, defs])

      const connectCouncil = useCallback((fromId, toId) => {
        if (!workflow || fromId === toId) return
        const exists = workflow.edges.some((edge) => edge.kind === 'interaction'
          && ((edge.from.node === fromId && edge.to.node === toId) || (edge.from.node === toId && edge.to.node === fromId)))
        if (exists) {
          flash('这两个节点已经在同一个评审团里')
          return
        }
        mutate((draft) => {
          draft.edges.push({
            id: uid('edge'),
            from: { node: fromId, port: '' },
            to: { node: toId, port: '' },
            kind: 'interaction',
            condition: null,
            fork: false,
            rounds: 2,
            judge: '',
          })
          return draft
        })
        flash('已建立评审团交互边(⇄)')
      }, [mutate, workflow, flash])

      const connectMessage = useCallback((fromId, toId) => {
        if (!workflow || fromId === toId) return
        const exists = workflow.edges.some((edge) => edge.kind === 'message' && edge.from.node === fromId && edge.to.node === toId)
        if (exists) {
          flash('这两个节点之间已经有消息通道')
          return
        }
        mutate((draft) => {
          draft.edges.push({
            id: uid('edge'),
            from: { node: fromId, port: '' },
            to: { node: toId, port: '' },
            kind: 'message',
            condition: null,
            fork: false,
            deliver: 'output',
            rounds: 2,
            judge: '',
          })
          return draft
        })
        flash('已建立消息通道(✉):源节点完成后会把内容交给目标节点')
      }, [mutate, workflow, flash])

      const moveLibraryItem = useCallback(async (kind, id, folder) => {
        try {
          await api('POST', '/library/move', { kind, id, folder })
          const next = await refresh()
          if (next) setCatalog(next)
          flash(folder ? `已移动到「${folder}」` : '已移回根目录')
        } catch (error) {
          flash(error.message)
        }
      }, [refresh, flash])

      const createLibraryFolder = useCallback(async (kind, folderPath) => {
        try {
          await api('POST', '/library/folder', { kind, path: folderPath })
          const next = await refresh()
          if (next) setCatalog(next)
          flash(`已新建文件夹「${folderPath}」`)
        } catch (error) {
          flash(error.message)
        }
      }, [refresh, flash])

      const deleteLibraryFolder = useCallback(async (kind, folderPath) => {
        try {
          await api('DELETE', `/library/folder?kind=${encodeURIComponent(kind)}&path=${encodeURIComponent(folderPath)}`)
          const next = await refresh()
          if (next) setCatalog(next)
          flash('已删除空文件夹')
        } catch (error) {
          flash(error.message)
        }
      }, [refresh, flash])

      const connectRetry = useCallback((fromId, toId) => {
        if (!workflow || fromId === toId) return
        const target = workflow.nodes.find((node) => node.id === toId)
        if (!target) return
        const targetPorts = nodePortsClient(target, defs)
        const contextPort = (targetPorts.inputs || []).find((port) => port.type === 'context')
        const exists = workflow.edges.some((edge) => edge.kind === 'retry' && edge.from.node === fromId && edge.to.node === toId)
        if (exists) {
          flash('这两个节点之间已经有重试回边')
          return
        }
        mutate((draft) => {
          draft.edges.push({
            id: uid('edge'),
            from: { node: fromId, port: '' },
            to: { node: toId, port: contextPort ? contextPort.name : '' },
            kind: 'retry',
            condition: null,
            fork: false,
            passContext: Boolean(contextPort),
            rounds: 2,
          })
          return draft
        })
        flash('已建立重试回边(↻):条件成立时目标节点会重跑,最多 2 轮')
      }, [mutate, workflow, flash])

      const exportTeam = useCallback(async () => {
        if (!workflow) return
        try {
          const team = await api('POST', `/workflows/${encodeURIComponent(workflow.id)}/team`, {})
          await refresh()
          flash(`已保存为 team:${team.name}`)
        } catch (err) {
          setError(`保存为 team 失败: ${err.message}`)
        }
      }, [workflow, refresh, flash])

      const startRun = useCallback(async (inputs) => {
        if (!workflow) return
        const check = validateForRun()
        if (!check.ok) {
          setError(check.problems.map((p) => p.message).join('; '))
          if (check.problems[0] && check.problems[0].nodeId) {
            setSelection({ nodes: [check.problems[0].nodeId], edge: null })
          }
          return
        }
        try {
          setError('')
          const started = await api('POST', `/workflows/${encodeURIComponent(workflow.id)}/run`, { inputs: inputs || {} })
          setRun(started)
          setBottomTab('summary')
        } catch (err) {
          setError(`启动失败: ${err.message}`)
        }
      }, [workflow, validateForRun])

      const openRunDialog = useCallback(() => {
        if (!workflow) return
        const check = validateForRun()
        if (!check.ok) {
          setError(check.problems.map((p) => p.message).join('; '))
          if (check.problems[0] && check.problems[0].nodeId) setSelection({ nodes: [check.problems[0].nodeId], edge: null })
          return
        }
        const fields = workflow.nodes
          .filter((n) => n.type === 'input')
          .flatMap((node) => (node.fields || []).map((field) => ({ node, field })))
        if (fields.length === 0) startRun({})
        else setModal({ type: 'run', fields })
      }, [workflow, validateForRun, startRun])

      const cancelRun = useCallback(async () => {
        if (!run) return
        try {
          const latest = await api('POST', `/runs/${encodeURIComponent(run.id)}/cancel`)
          setRun(latest)
        } catch (err) {
          setError(`取消失败: ${err.message}`)
        }
      }, [run])

      const createWorkflow = useCallback(async () => {
        try {
          const saved = await api('POST', '/workflows', {
            name: `未命名工作流 ${(catalog ? catalog.workflows.length + 1 : 1)}`,
            nodes: [],
            edges: [],
          })
          setCatalog((current) => (current ? { ...current, workflows: [saved, ...current.workflows] } : current))
          setWorkflow(clone(saved))
          setSelection({ nodes: [], edge: null })
          setRun(null)
          setError('')
          history.current = []
        } catch (err) {
          setError(`新建失败: ${err.message}`)
        }
      }, [catalog])

      const deleteWorkflow = useCallback(async () => {
        if (!workflow) return
        if (!window.confirm(`删除工作流「${workflow.name}」?`)) return
        try {
          await api('DELETE', `/workflows/${encodeURIComponent(workflow.id)}`)
          const state = await refresh()
          const next = state && state.workflows ? state.workflows[0] : null
          setWorkflow(next ? clone(next) : null)
          setRun(null)
        } catch (err) {
          setError(`删除失败: ${err.message}`)
        }
      }, [refresh, workflow])

      const saveDefinition = useCallback(async (kind, doc) => {
        const collection = kind === 'agent' ? 'agents' : kind === 'team' ? 'teams' : 'tools'
        const exists = catalog ? catalog[collection].some((item) => item.id === doc.id) : false
        const saved = exists
          ? await api('PUT', `/${collection}/${encodeURIComponent(doc.id)}`, doc)
          : await api('POST', `/${collection}`, doc)
        setCatalog((current) => {
          if (!current) return current
          const items = current[collection].some((item) => item.id === saved.id)
            ? current[collection].map((item) => (item.id === saved.id ? saved : item))
            : [saved, ...current[collection]]
          return { ...current, [collection]: items }
        })
        return saved
      }, [catalog])

      if (!catalog) {
        return h('div', { className: 'nr-root' },
          h('div', { className: 'nr-top' },
            h('span', { className: 'nr-title' }, 'Nightraid 编排器'),
            h('span', { className: 'nr-spacer' })),
          h('div', { style: { padding: 24 } }, error ? h('div', { className: 'nr-banner' }, error) : '加载中…'))
      }

      const selectedNode = workflow ? workflow.nodes.find((node) => node.id === selection.nodes[0]) : null
      const selectedEdge = workflow && selection.edge ? workflow.edges.find((edge) => edge.id === selection.edge) : null

      return h(
        'div',
        { className: 'nr-root' },
        h(TopBar, {
          workflow,
          catalog,
          saveState,
          run,
          running,
          canUndo: history.current.length > 0,
          onSelectWorkflow: (id) => {
            if (running) {
              flash('运行中,结束后再切换工作流')
              return
            }
            const target = catalog.workflows.find((w) => w.id === id)
            if (!target) return
            setWorkflow(clone(target))
            setSelection({ nodes: [], edge: null })
            setRun(null)
            setError('')
            history.current = []
          },
          onRename: (name) => mutate((draft) => { draft.name = name; return draft }),
          onNew: createWorkflow,
          onDelete: deleteWorkflow,
          onUndo: undo,
          onRun: openRunDialog,
          onCancel: cancelRun,
          onHistory: () => setModal({ type: 'history' }),
        }),
        h(
          'div',
          { className: 'nr-body' },
          h(Palette, {
            catalog,
            workflow,
            running,
            onAddNode: addNode,
            onNewAgent: () => setModal({ type: 'agent', draft: null }),
            onNewTeam: () => setModal({ type: 'team', draft: null }),
            onEditAgent: (id) => setModal({ type: 'agent', id }),
            onEditTeam: (id) => setModal({ type: 'team', id }),
            onMove: moveLibraryItem,
            onCreateFolder: createLibraryFolder,
            onDeleteFolder: deleteLibraryFolder,
            onNewTool: () => setModal({ type: 'tool', draft: null }),
            onEditTool: (id) => setModal({ type: 'tool', id }),
            onOpenExamples: () => setExampleOpen(true),
          }),
          h(
            'div',
            { className: 'nr-center' },
            error
              ? h('div', { className: 'nr-banner overlay' }, h('div', null, error),
                h('div', { style: { marginTop: 4 } }, h(Btn, { variant: 'ghost', onClick: () => setError('') }, '知道了')))
              : null,
            workflow
              ? h(Canvas, {
                workflow,
                defs,
                selection,
                setSelection,
                run,
                view,
                setView,
                onMoveNodes: (updates) => mutate((draft) => {
                  const map = new Map(updates.map((u) => [u.id, u.position]))
                  draft.nodes = draft.nodes.map((node) => (map.has(node.id) ? { ...node, position: map.get(node.id) } : node))
                  return draft
                }, { silent: true }),
                onConnect: connect,
                onConnectCouncil: connectCouncil,
                onConnectMessage: connectMessage,

                onOpenDefinition: (node) => {
                  if (!node.ref) {
                    flash('这个节点还没有绑定定义,先在右侧检查器里选择')
                    return
                  }
                  if (node.type === 'agent') setModal({ type: 'agent', id: node.ref })
                  else if (node.type === 'team') setModal({ type: 'team', id: node.ref })
                  else if (node.type === 'tool') setModal({ type: 'tool', id: node.ref })
                },
                onOpenSession: (node) => {
                  const state = run && run.nodes ? run.nodes[node.id] : null
                  setSessionView({
                    title: node.name || node.id,
                    sessions: state && state.sessions ? state.sessions : [],
                  })
                },
              })
              : h('div', { style: { flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24 } },
                h('div', { style: { textAlign: 'center', maxWidth: 440 } },
                  h('div', { style: { fontSize: 15, fontWeight: 600, marginBottom: 8 } }, '还没有工作流'),
                  h('div', { className: 'nr-empty' }, '工作流是一张图:输入 → agent / team → 条件分支 → 输出。先建一个空图,或直接生成示例。'),
                  h('div', { style: { display: 'flex', gap: 8, justifyContent: 'center', marginTop: 12 } },
                    h(Btn, { variant: 'primary', onClick: createWorkflow }, '新建工作流'),
                    h(Btn, { onClick: () => setExampleOpen(true) }, '打开示例库')))),
            run ? h(RunBar, {
              run,
              tab: bottomTab,
              setTab: setBottomTab,
              onCancel: cancelRun,
              onOpenSession: (nodeState) => setSessionView({
                title: nodeState.name || nodeState.id,
                sessions: nodeState.sessions || [],
              }),
            }) : null,
            notice ? h('div', { className: 'nr-toast' }, notice) : null,
          ),
          h(Inspector, {
            workflow,
            defs,
            selectedNode,
            selectedEdge,
            run,
            onUpdateNode: updateNode,
            onUpdateEdge: updateEdge,
            onRemove: removeSelection,
            onDeleteNode: (id) => {
              mutate((draft) => {
                draft.nodes = draft.nodes.filter((node) => node.id !== id)
                draft.edges = draft.edges.filter((edge) => edge.from.node !== id && edge.to.node !== id)
                return draft
              })
              setSelection({ nodes: [], edge: null })
            },
            onOpenDefinition: (node) => {
              if (!node.ref) return
              if (node.type === 'agent') setModal({ type: 'agent', id: node.ref })
              else if (node.type === 'team') setModal({ type: 'team', id: node.ref })
              else if (node.type === 'tool') setModal({ type: 'tool', id: node.ref })
            },
            onOpenSession: (node) => {
              const state = run && run.nodes ? run.nodes[node.id] : null
              setSessionView({
                title: node.name || node.id,
                sessions: state && state.sessions ? state.sessions : [],
              })
            },
            onOpenSubRun: (runId) => setSubRunView(runId),
            presets: (catalog && catalog.presets) || { options: [] },
            onRenameWorkflow: (name) => mutate((draft) => { draft.name = name; return draft }),
            onSetDescription: (description) => mutate((draft) => { draft.description = description; return draft }),
            onRun: openRunDialog,
            onExportTeam: exportTeam,
            dataDir: defs.dataDir,
          }),
        ),
        modal && modal.type === 'agent'
          ? h(AgentEditor, {
            defs,
            initialId: modal.id,
            onClose: () => setModal(null),
            onSave: async (doc) => {
              await saveDefinition('agent', doc)
              setModal(null)
            },
            onDelete: async (id) => {
              const refs = (catalog.workflows || []).filter((wf) => wf.nodes.some((node) => node.type === 'agent' && node.ref === id))
              const teams = (catalog.teams || []).filter((team) => team.members.includes(id))
              if (!window.confirm(`删除这个 agent?\n被 ${refs.length} 张图、${teams.length} 个 team 引用;删除后这些节点会失效。`)) return
              await api('DELETE', `/agents/${encodeURIComponent(id)}?force=1`)
              const state = await refresh()
              setCatalog(state)
              setModal(null)
            },
          })
          : null,
        modal && modal.type === 'team'
          ? h(TeamEditor, {
            defs,
            initialId: modal.id,
            onClose: () => setModal(null),
            onSave: async (doc) => {
              await saveDefinition('team', doc)
              setModal(null)
            },
            onDelete: async (id) => {
              const refs = (catalog.workflows || []).filter((wf) => wf.nodes.some((node) => node.type === 'team' && node.ref === id))
              if (!window.confirm(`删除这个 team?\n被 ${refs.length} 张图引用;删除后这些节点会失效。`)) return
              await api('DELETE', `/teams/${encodeURIComponent(id)}?force=1`)
              const state = await refresh()
              setCatalog(state)
              setModal(null)
            },
          })
          : null,
        modal && modal.type === 'tool'
          ? h(ToolEditor, {
            defs,
            initialId: modal.id,
            onClose: () => setModal(null),
            onSave: async (doc) => {
              await saveDefinition('tool', doc)
              setModal(null)
            },
            onDelete: async (id) => {
              const refs = (catalog.workflows || []).filter((wf) => wf.nodes.some((node) => node.type === 'tool' && node.ref === id))
              if (refs.length > 0) {
                flash(`这个工具被 ${refs.length} 张图使用,先解除引用再删除`)
                return
              }
              await api('DELETE', `/tools/${encodeURIComponent(id)}?force=1`)
              const state = await refresh()
              setCatalog(state)
              setModal(null)
            },
          })
          : null,
        modal && modal.type === 'run'
          ? h(RunDialog, {
            fields: modal.fields,
            onClose: () => setModal(null),
            onStart: (inputs) => {
              setModal(null)
              startRun(inputs)
            },
          })
          : null,
        modal && modal.type === 'history'
          ? h(HistoryDialog, {
            runs: defs.runs || [],
            onClose: () => setModal(null),
            onOpen: async (id) => {
              try {
                const detail = await api('GET', `/runs/${encodeURIComponent(id)}`)
                setRun(detail)
                setModal(null)
                setBottomTab('summary')
              } catch (err) {
                setError(err.message)
              }
            },
          })
          : null,
        sessionView
          ? h(SessionModal, {
            title: sessionView.title,
            sessions: sessionView.sessions,
            onClose: () => setSessionView(null),
          })
          : null,
        subRunView
          ? h(SubRunModal, {
            runId: subRunView,
            onClose: () => setSubRunView(null),
            onOpenSession: (node) => setSessionView({ title: node.name || node.id, sessions: node.sessions || [] }),
          })
          : null,
        exampleOpen
          ? h(ExampleGallery, {
            onClose: () => setExampleOpen(false),
            onCreated: async (workflow) => {
              setExampleOpen(false)
              if (running) {
                flash('运行中,结束后再生成示例')
                return
              }
              const state = await refresh()
              if (state) setCatalog(state)
              setWorkflow(clone(workflow))
              setSelection({ nodes: [], edge: null })
              setView({ x: 40, y: 40, zoom: 0.8 })
              history.current = []
              flash(`已生成示例:${workflow.name}`)
            },
          })
          : null,
      )
    }

    // ---------------------------------------------------------------- top bar

    function TopBar(props) {
      const { workflow, catalog, saveState, run, running, canUndo } = props
      const saveLabel = saveState === 'saving' ? '保存中…' : saveState === 'saved' ? '已保存' : saveState === 'error' ? '保存失败' : ''
      return h(
        'div',
        { className: 'nr-top' },
        h('span', { className: 'nr-title' }, 'Nightraid 编排器'),
        catalog.workflows.length > 0
          ? h(Select, {
            value: workflow ? workflow.id : '',
            style: { width: 190 },
            disabled: running,
            options: catalog.workflows.map((w) => ({ value: w.id, label: w.name || w.id })),
            onChange: (e) => props.onSelectWorkflow(e.target.value),
          })
          : null,
        workflow
          ? h(TextInput, {
            value: workflow.name,
            style: { width: 210 },
            placeholder: '工作流名称',
            onChange: (e) => props.onRename(e.target.value),
          })
          : null,
        saveLabel ? h('span', { className: 'nr-mini' }, saveLabel) : null,
        h('div', { className: 'nr-spacer' }),
        canUndo ? h(Btn, { variant: 'ghost', onClick: props.onUndo, title: '撤销 (Ctrl+Z)' }, '撤销') : null,
        run && run.status === 'running'
          ? h(Btn, { variant: 'danger', onClick: props.onCancel }, '取消运行')
          : null,
        h(Btn, { onClick: props.onHistory }, '运行历史'),
        h(Btn, { onClick: props.onNew }, '新建'),
        workflow ? h(Btn, { variant: 'danger', onClick: props.onDelete }, '删除') : null,
        h(Btn, { variant: 'primary', onClick: props.onRun, disabled: !workflow || running }, running ? '运行中…' : '运行'),
      )
    }

    // ---------------------------------------------------------------- palette

    /** Build the folder tree from explicit folders plus the items' paths. */
    function buildLibraryTree(items, folders) {
      const root = { name: '', path: '', children: new Map(), items: [] }
      const ensure = (folderPath) => {
        let node = root
        let acc = ''
        for (const part of String(folderPath || '').split('/').filter(Boolean)) {
          acc = acc ? `${acc}/${part}` : part
          if (!node.children.has(part)) node.children.set(part, { name: part, path: acc, children: new Map(), items: [] })
          node = node.children.get(part)
        }
        return node
      }
      for (const folder of folders || []) ensure(folder.path)
      for (const item of items) ensure(item.folder || '').items.push(item)
      return root
    }

    function LibrarySection(props) {
      const { title, items, folders, kind, color, describe, onAdd, onEdit, onMove, onCreateFolder, onDeleteFolder } = props
      const [query, setQuery] = useState('')
      const [collapsed, setCollapsed] = useState({})
      const [creating, setCreating] = useState(false)
      const [draft, setDraft] = useState('')
      const [moving, setMoving] = useState(null)
      const [moveDraft, setMoveDraft] = useState('')
      const [dropping, setDropping] = useState(null)
      const needle = query.trim().toLowerCase()
      const filtered = needle
        ? items.filter((item) => `${item.name || ''} ${item.goal || ''} ${item.description || ''} ${item.folder || ''}`.toLowerCase().includes(needle))
        : items
      const tree = needle ? null : buildLibraryTree(items, folders)
      const indent = (depth) => (depth ? { marginLeft: depth * 14 } : undefined)
      const toggle = (path) => setCollapsed({ ...collapsed, [path]: !collapsed[path] })

      const dropTarget = (target) => ({
        onDragOver: (event) => { event.preventDefault(); event.dataTransfer.dropEffect = 'move' },
        onDragEnter: (event) => { event.preventDefault(); setDropping(target) },
        onDragLeave: () => setDropping(null),
        onDrop: (event) => {
          event.preventDefault()
          event.stopPropagation()
          setDropping(null)
          const raw = String((event.dataTransfer.getData('application/x-nightraid') || event.dataTransfer.getData('text/plain')) || '')
          const [dropKind, dropId] = raw.split(':')
          if (dropKind === kind && dropId) onMove(kind, dropId, target)
        },
      })

      const rowEl = (item, depth) => h('div', {
        key: item.id,
        className: 'nr-item',
        draggable: true,
        style: indent(depth),
        onDragStart: (event) => {
          const payload = `${kind}:${item.id}`
          event.dataTransfer.setData('text/plain', payload)
          try { event.dataTransfer.setData('application/x-nightraid', payload) } catch { /* older webviews */ }
          event.dataTransfer.effectAllowed = 'move'
        },
      },
        h('span', { className: 'nr-dot', style: { background: color } }),
        h('span', {
          className: 'nr-item-name',
          title: `${(describe && describe(item)) || ''}(点击放入画布)`,
          onClick: () => onAdd(item),
        }, item.name || item.id),
        h('span', { className: 'nr-item-actions' },
          h(Btn, { variant: 'ghost', title: '放入画布', onClick: () => onAdd(item) }, '＋'),
          h(Btn, { variant: 'ghost', title: '编辑定义', onClick: () => onEdit(item.id) }, '✎'),
          h(Btn, {
            variant: 'ghost',
            title: '移动到文件夹',
            onClick: () => { setMoving(item); setMoveDraft(item.folder || '') },
          }, '移')))

      const countItems = (node) => node.items.length + [...node.children.values()].reduce((sum, child) => sum + countItems(child), 0)
      const folderEl = (node, depth, open) => h('div', {
        key: `folder:${node.path}`,
        className: `nr-folder${dropping === node.path ? ' drop' : ''}`,
        style: indent(depth),
        onClick: () => toggle(node.path),
        ...dropTarget(node.path),
      },
        h('span', { className: 'nr-folder-caret' }, open ? '▾' : '▸'),
        h('span', { className: 'nr-folder-name', title: node.path }, node.name),
        h('span', { className: 'nr-folder-count' }, String(countItems(node))),
        onDeleteFolder && node.items.length === 0 && node.children.size === 0
          ? h('span', {
            className: 'nr-folder-remove',
            title: '删除空文件夹',
            onClick: (event) => { event.stopPropagation(); onDeleteFolder(kind, node.path) },
          }, '×')
          : null)

      const lines = []
      if (tree) {
        for (const item of tree.items) lines.push(rowEl(item, 0))
        const walk = (node, depth) => {
          const open = !collapsed[node.path]
          lines.push(folderEl(node, depth, open))
          if (!open) return
          const children = [...node.children.values()].sort((a, b) => a.name.localeCompare(b.name))
          for (const child of children) walk(child, depth + 1)
          for (const item of node.items) lines.push(rowEl(item, depth + 1))
        }
        for (const child of [...tree.children.values()].sort((a, b) => a.name.localeCompare(b.name))) walk(child, 0)
      } else {
        for (const item of filtered) lines.push(rowEl(item, 0))
      }

      return h('div', null,
        h('div', { className: 'nr-sec' }, title),
        items.length > 3
          ? h('input', {
            className: 'nr-search',
            value: query,
            placeholder: '搜索名称 / 目标 / 文件夹',
            onChange: (event) => setQuery(event.target.value),
          })
          : null,
        items.length === 0 && !(folders && folders.length)
          ? h('div', { className: 'nr-empty' }, kind === 'agent'
            ? '还没有 agent 定义,先新建一个,写清提示词与端口。'
            : kind === 'team'
              ? 'team 由多个 agent 组合而成。'
              : '导入 python / 二进制脚本,定义输入输出端口后即可当节点用。')
          : h('div', {
            className: 'nr-list',
            ...(tree ? dropTarget('') : {}),
          }, lines),
        moving
          ? h('div', { style: { display: 'flex', gap: 4, marginTop: 4, alignItems: 'center' } },
            h('span', { className: 'nr-mini' }, `移动「${moving.name || moving.id}」到:`),
            h('input', {
              className: 'nr-search',
              autoFocus: true,
              value: moveDraft,
              placeholder: '留空 = 顶层,多级用 a/b',
              onChange: (event) => setMoveDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key === 'Escape') { setMoving(null); return }
                if (event.key !== 'Enter') return
                onMove(kind, moving.id, moveDraft.trim())
                setMoving(null)
              },
            }),
            h(Btn, { variant: 'ghost', onClick: () => { onMove(kind, moving.id, moveDraft.trim()); setMoving(null) } }, '确定'),
            h(Btn, { variant: 'ghost', onClick: () => setMoving(null) }, '取消'))
          : null,
        h('div', { style: { display: 'flex', gap: 4, marginTop: 4 } },
          h(Btn, { variant: 'ghost', onClick: () => setCreating(!creating) }, creating ? '取消' : '＋ 文件夹'),
          creating
            ? h('input', {
              className: 'nr-search',
              autoFocus: true,
              value: draft,
              placeholder: '文件夹名,多级用 a/b',
              onChange: (event) => setDraft(event.target.value),
              onKeyDown: (event) => {
                if (event.key !== 'Enter') return
                const value = draft.trim()
                if (!value) return
                onCreateFolder(kind, value)
                setDraft('')
                setCreating(false)
              },
            })
            : null))
    }

    function Palette(props) {
      const { catalog, workflow, running } = props
      const disabled = !workflow
      const add = (type, patch) => {
        if (disabled) return
        props.onAddNode(type, patch)
      }
      return h(
        'div',
        { className: 'nr-left' },
        h('div', null,
          h('div', { className: 'nr-sec' }, '节点'),
          disabled ? h('div', { className: 'nr-mini', style: { marginBottom: 6 } }, '先新建或选择一张工作流') : null,
          h('div', { className: 'nr-pal' },
            ['agent', 'team', 'tool', 'condition', 'input', 'output'].map((type) =>
              h('div', {
                key: type,
                className: `nr-pal-item${disabled ? ' disabled' : ''}`,
                onClick: () => add(type),
                title: disabled ? '先新建工作流' : `添加${NODE_META[type].label}节点`,
              },
                h('span', { className: 'nr-dot', style: { background: NODE_META[type].color } }),
                h('span', null, `${NODE_META[type].label} 节点`)))),
        ),
        h(LibrarySection, {
          title: '定义库 · Agent',
          kind: 'agent',
          color: NODE_META.agent.color,
          items: catalog.agents,
          folders: (catalog.folders || []).filter((folder) => folder.kind === 'agent'),
          describe: (agent) => agent.goal || agent.id,
          onAdd: (agent) => add('agent', { ref: agent.id, name: agent.name }),
          onEdit: props.onEditAgent,
          onMove: props.onMove,
          onCreateFolder: props.onCreateFolder,
          onDeleteFolder: props.onDeleteFolder,
        }),
        h('div', { style: { marginTop: 6 } }, h(Btn, { variant: 'ghost', onClick: props.onNewAgent }, '+ 新建 Agent')),
        h(LibrarySection, {
          title: '定义库 · Team',
          kind: 'team',
          color: NODE_META.team.color,
          items: catalog.teams,
          folders: (catalog.folders || []).filter((folder) => folder.kind === 'team'),
          describe: (team) => PATTERN_LABEL[team.pattern] || team.pattern,
          onAdd: (team) => add('team', { ref: team.id, name: team.name }),
          onEdit: props.onEditTeam,
          onMove: props.onMove,
          onCreateFolder: props.onCreateFolder,
          onDeleteFolder: props.onDeleteFolder,
        }),
        h('div', { style: { marginTop: 6 } }, h(Btn, { variant: 'ghost', onClick: props.onNewTeam }, '+ 新建 Team')),
        h(LibrarySection, {
          title: '定义库 · 工具',
          kind: 'tool',
          color: NODE_META.tool.color,
          items: catalog.tools || [],
          folders: (catalog.folders || []).filter((folder) => folder.kind === 'tool'),
          describe: (tool) => tool.description || tool.path,
          onAdd: (tool) => add('tool', { ref: tool.id, name: tool.name }),
          onEdit: props.onEditTool,
          onMove: props.onMove,
          onCreateFolder: props.onCreateFolder,
          onDeleteFolder: props.onDeleteFolder,
        }),
        h('div', { style: { marginTop: 6 } }, h(Btn, { variant: 'ghost', onClick: props.onNewTool }, '+ 新建工具')),
        h('div', { style: { marginTop: 'auto' } },
          h('div', { className: 'nr-sec' }, '操作提示'),
          h('div', { className: 'nr-empty' },
            h('div', null, '左侧图标可切回对话或插件页'),
            h('div', null, '空白区域拖拽 = 平移,滚轮 = 缩放'),
            h('div', null, '拖端口画线,Delete 删除选中'),
            h('div', null, 'Ctrl+Z 撤销,双击节点看定义'),
            workflow ? h('div', { style: { marginTop: 6 } }, `${workflow.nodes.length} 节点 / ${workflow.edges.length} 条边`) : null),
          h('div', { style: { marginTop: 6 } }, h(Btn, { variant: 'ghost', onClick: props.onOpenExamples }, '打开示例库')),
        ),
      )
    }

    // ---------------------------------------------------------------- canvas

    function Canvas(props) {
      const { workflow, defs, selection, setSelection, run, view, setView } = props
      const canvasRef = useRef(null)
      const drag = useRef(null)
      const [link, setLink] = useState(null)
      const [panning, setPanning] = useState(false)

      const geometry = useMemo(() => {
        const map = new Map()
        for (const node of workflow.nodes) map.set(node.id, nodeGeometry(node, defs))
        return map
      }, [workflow.nodes, defs])

      const nodeById = useMemo(() => new Map(workflow.nodes.map((n) => [n.id, n])), [workflow.nodes])

      const screenToWorld = useCallback((clientX, clientY) => {
        const rect = canvasRef.current.getBoundingClientRect()
        return {
          x: (clientX - rect.left - view.x) / view.zoom,
          y: (clientY - rect.top - view.y) / view.zoom,
        }
      }, [view])

      useEffect(() => {
        const element = canvasRef.current
        if (!element) return undefined
        const onWheel = (event) => {
          event.preventDefault()
          const rect = element.getBoundingClientRect()
          const px = event.clientX - rect.left
          const py = event.clientY - rect.top
          const factor = Math.exp(-event.deltaY * 0.0015)
          const nextZoom = Math.min(2.2, Math.max(0.25, view.zoom * factor))
          const worldX = (px - view.x) / view.zoom
          const worldY = (py - view.y) / view.zoom
          setView({ x: px - worldX * nextZoom, y: py - worldY * nextZoom, zoom: nextZoom })
        }
        element.addEventListener('wheel', onWheel, { passive: false })
        return () => element.removeEventListener('wheel', onWheel)
      }, [view, setView])

      const startLink = (nodeId, role, portName, pointerEvent) => {
        const node = nodeById.get(nodeId)
        const geo = geometry.get(nodeId)
        if (!node || !geo) return
        const ports = role === 'out' ? geo.ports.outputs : geo.ports.inputs
        const index = ports.findIndex((p) => p.name === portName)
        const port = ports[index]
        if (!port) return
        const point = portPoint(node, geo, role, index)
        drag.current = {
          mode: 'link',
          dir: role === 'out' ? 'out' : 'in',
          node: nodeId,
          port: portName,
          type: port.type || 'any',
          point,
        }
        setLink({ dir: role === 'out' ? 'out' : 'in', point, cursor: point })
        capturePointer(canvasRef.current, pointerEvent.pointerId)
      }

      const onPointerDown = (event) => {
        if (event.button === 1 || (event.button === 0 && event.altKey)) {
          drag.current = { mode: 'pan', start: { x: event.clientX, y: event.clientY }, view: { ...view } }
          setPanning(true)
          capturePointer(canvasRef.current, event.pointerId)
          return
        }
        if (event.button !== 0) return
        const msgHandleEl = event.target.closest ? event.target.closest('[data-message-handle]') : null
        if (msgHandleEl) {
          const fromId = msgHandleEl.getAttribute('data-message-handle')
          const fromNode = nodeById.get(fromId)
          const fromGeo = geometry.get(fromId)
          const anchor = fromNode && fromGeo
            ? { x: fromNode.position.x + fromGeo.width / 2, y: fromNode.position.y }
            : screenToWorld(event.clientX, event.clientY)
          drag.current = { mode: 'message', from: fromId, anchor }
          setLink({ dir: 'message', anchor, cursor: screenToWorld(event.clientX, event.clientY) })
          capturePointer(canvasRef.current, event.pointerId)
          return
        }
        const handleEl = event.target.closest ? event.target.closest('[data-interaction-handle]') : null
        if (handleEl) {
          const fromId = handleEl.getAttribute('data-interaction-handle')
          const fromNode = nodeById.get(fromId)
          const fromGeo = geometry.get(fromId)
          const anchor = fromNode && fromGeo
            ? { x: fromNode.position.x + fromGeo.width / 2, y: fromNode.position.y }
            : screenToWorld(event.clientX, event.clientY)
          drag.current = { mode: 'council', from: fromId, anchor }
          setLink({ dir: 'council', anchor, cursor: screenToWorld(event.clientX, event.clientY) })
          capturePointer(canvasRef.current, event.pointerId)
          return
        }
        const port = event.target.closest ? event.target.closest('[data-port]') : null
        if (port) {
          startLink(port.getAttribute('data-node'), port.getAttribute('data-role'), port.getAttribute('data-port'), event)
          return
        }
        const nodeEl = event.target.closest ? event.target.closest('[data-node-id]') : null
        if (nodeEl) {
          const nodeId = nodeEl.getAttribute('data-node-id')
          const already = selection.nodes.includes(nodeId)
          const nodes = event.shiftKey
            ? (already ? selection.nodes.filter((id) => id !== nodeId) : [...selection.nodes, nodeId])
            : (already ? selection.nodes : [nodeId])
          setSelection({ nodes, edge: null })
          const start = screenToWorld(event.clientX, event.clientY)
          const origin = new Map()
          for (const id of nodes) {
            const node = nodeById.get(id)
            if (node) origin.set(id, { x: node.position.x, y: node.position.y })
          }
          drag.current = { mode: 'node', start, origin }
          capturePointer(canvasRef.current, event.pointerId)
          return
        }
        const edgeEl = event.target.closest ? event.target.closest('[data-edge-id]') : null
        if (edgeEl) {
          setSelection({ nodes: [], edge: edgeEl.getAttribute('data-edge-id') })
          return
        }
        drag.current = { mode: 'pan', start: { x: event.clientX, y: event.clientY }, view: { ...view } }
        setSelection({ nodes: [], edge: null })
        setPanning(true)
        capturePointer(canvasRef.current, event.pointerId)
      }

      const onPointerMove = (event) => {
        const state = drag.current
        if (!state) return
        if (state.mode === 'pan') {
          setView({
            x: state.view.x + (event.clientX - state.start.x),
            y: state.view.y + (event.clientY - state.start.y),
            zoom: state.view.zoom,
          })
        } else if (state.mode === 'node') {
          const point = screenToWorld(event.clientX, event.clientY)
          const dx = point.x - state.start.x
          const dy = point.y - state.start.y
          const updates = []
          for (const [id, origin] of state.origin) {
            updates.push({ id, position: { x: Math.round(origin.x + dx), y: Math.round(origin.y + dy) } })
          }
          props.onMoveNodes(updates)
        } else if (state.mode === 'link') {
          const point = screenToWorld(event.clientX, event.clientY)
          setLink({ dir: state.dir, point: state.point, cursor: point, type: state.type })
        } else if (state.mode === 'council') {
          setLink({ dir: 'council', anchor: state.anchor, cursor: screenToWorld(event.clientX, event.clientY) })
        } else if (state.mode === 'message') {
          setLink({ dir: 'message', anchor: state.anchor, cursor: screenToWorld(event.clientX, event.clientY) })
        }
      }

      const findCompatPort = (clientX, clientY, role) => {
        if (!link) return null
        const want = link.type
        const elements = document.elementsFromPoint(clientX, clientY)
        const ports = []
        for (const el of elements) {
          const portEl = el.closest ? el.closest('[data-port]') : null
          if (portEl && portEl.getAttribute('data-role') === role) ports.push(portEl)
        }
        for (const portEl of ports) {
          const type = portType(portEl.getAttribute('data-node'), role === 'in' ? 'out' : 'in', portEl.getAttribute('data-port'))
          if (link.dir === 'in' ? compatibleTypes(type, want) : compatibleTypes(want, type)) return portEl
        }
        const nodeEl = elements.map((el) => (el.closest ? el.closest('[data-node-id]') : null)).find(Boolean)
        if (nodeEl) {
          const nodeId = nodeEl.getAttribute('data-node-id')
          const geo = geometry.get(nodeId)
          if (geo) {
            const candidates = role === 'in' ? geo.ports.inputs : geo.ports.outputs
            for (const candidate of candidates) {
              if (link.dir === 'in' ? compatibleTypes(candidate.type, want) : compatibleTypes(want, candidate.type)) {
                return { getAttribute: (name) => (name === 'data-node' ? nodeId : name === 'data-port' ? candidate.name : null) }
              }
            }
          }
        }
        return null
      }

      const portType = (nodeId, role, portName) => {
        const geo = nodeId ? geometry.get(nodeId) : null
        if (!geo) return 'any'
        const list = role === 'in' ? geo.ports.inputs : geo.ports.outputs
        const port = list.find((p) => p.name === portName)
        return port ? port.type || 'any' : 'any'
      }

      const onPointerUp = (event) => {
        const state = drag.current
        drag.current = null
        setPanning(false)
        if (state && state.mode === 'message') {
          const nodeEl = document.elementsFromPoint(event.clientX, event.clientY)
            .map((el) => (el.closest ? el.closest('[data-node-id]') : null))
            .find(Boolean)
          if (nodeEl) {
            const toId = nodeEl.getAttribute('data-node-id')
            const target = nodeById.get(toId)
            if (toId !== state.from && target && (target.type === 'agent' || target.type === 'team')) {
              props.onConnectMessage(state.from, toId)
            }
          }
          setLink(null)
          return
        }
        if (state && state.mode === 'council') {
          const nodeEl = document.elementsFromPoint(event.clientX, event.clientY)
            .map((el) => (el.closest ? el.closest('[data-node-id]') : null))
            .find(Boolean)
          if (nodeEl) {
            const toId = nodeEl.getAttribute('data-node-id')
            const target = nodeById.get(toId)
            if (toId !== state.from && target && target.type === 'agent') props.onConnectCouncil(state.from, toId)
          }
          setLink(null)
          return
        }
        if (state && state.mode === 'link') {
          if (state.dir === 'out') {
            const target = findCompatPort(event.clientX, event.clientY, 'in')
            if (target) props.onConnect({ node: state.node, port: state.port }, { node: target.getAttribute('data-node'), port: target.getAttribute('data-port') })
          } else {
            const source = findCompatPort(event.clientX, event.clientY, 'out')
            if (source) props.onConnect({ node: source.getAttribute('data-node'), port: source.getAttribute('data-port') }, { node: state.node, port: state.port })
          }
          setLink(null)
        }
      }

      const fit = () => {
        if (workflow.nodes.length === 0) {
          setView({ x: 40, y: 40, zoom: 1 })
          return
        }
        let minX = Infinity
        let minY = Infinity
        let maxX = -Infinity
        let maxY = -Infinity
        for (const node of workflow.nodes) {
          const geo = geometry.get(node.id)
          minX = Math.min(minX, node.position.x)
          minY = Math.min(minY, node.position.y)
          maxX = Math.max(maxX, node.position.x + geo.width)
          maxY = Math.max(maxY, node.position.y + geo.height)
        }
        const rect = canvasRef.current.getBoundingClientRect()
        const padding = 60
        const zoom = Math.min(1.4, Math.max(0.25, Math.min(
          (rect.width - padding * 2) / Math.max(1, maxX - minX),
          (rect.height - padding * 2) / Math.max(1, maxY - minY),
        )))
        setView({
          x: padding - minX * zoom + (rect.width - padding * 2 - (maxX - minX) * zoom) / 2,
          y: padding - minY * zoom + (rect.height - padding * 2 - (maxY - minY) * zoom) / 2,
          zoom,
        })
      }

      const compatible = (nodeId, role, portName) => {
        if (!link) return false
        if (role === link.dir) return false
        if (nodeId === link.node) return false
        const other = portType(nodeId, role, portName)
        return link.dir === 'in' ? compatibleTypes(other, link.type) : compatibleTypes(link.type, other)
      }

      const edgeElements = []
      for (const edge of workflow.edges) {
        const fromNode = nodeById.get(edge.from.node)
        const toNode = nodeById.get(edge.to.node)
        if (!fromNode || !toNode) continue
        if (edge.kind === 'retry') {
          // Back edge: leave the bottom of the source, dip below both nodes and
          // come up into the bottom of the target, so it loops around instead
          // of cutting through them.
          const fromGeo = geometry.get(fromNode.id)
          const toGeo = geometry.get(toNode.id)
          const from = { x: fromNode.position.x + fromGeo.width / 2, y: fromNode.position.y + fromGeo.height }
          const to = { x: toNode.position.x + toGeo.width / 2, y: toNode.position.y + toGeo.height }
          const dip = Math.max(from.y, to.y) + 64
          const d = `M ${from.x} ${from.y} C ${from.x} ${dip}, ${to.x} ${dip}, ${to.x} ${to.y}`
          edgeElements.push(h('g', { key: edge.id },
            h('path', { className: 'nr-edge-hit', d, 'data-edge-id': edge.id }),
            h('path', { className: `nr-edge retry${selection.edge === edge.id ? ' sel' : ''}`, d }),
            h('circle', { className: 'nr-edge-dot', cx: to.x, cy: to.y, r: 3 })))
          continue
        }
        if (edge.kind === 'interaction' || edge.kind === 'message') {
          // Relayed edges arc above both nodes rather than cutting across them.
          const fromGeo = geometry.get(fromNode.id)
          const toGeo = geometry.get(toNode.id)
          const from = { x: fromNode.position.x + fromGeo.width / 2, y: fromNode.position.y }
          const to = { x: toNode.position.x + toGeo.width / 2, y: toNode.position.y }
          const lift = Math.min(from.y, to.y) - 56
          const d = `M ${from.x} ${from.y} C ${from.x} ${lift}, ${to.x} ${lift}, ${to.x} ${to.y}`
          edgeElements.push(h('g', { key: edge.id },
            h('path', { className: 'nr-edge-hit', d, 'data-edge-id': edge.id }),
            h('path', { className: `nr-edge ${edge.kind}${selection.edge === edge.id ? ' sel' : ''}`, d })))
          continue
        }
        const fromGeo = geometry.get(fromNode.id)
        const toGeo = geometry.get(toNode.id)
        const fromIndex = fromGeo.ports.outputs.findIndex((p) => p.name === edge.from.port)
        const toIndex = toGeo.ports.inputs.findIndex((p) => p.name === edge.to.port)
        if (fromIndex < 0 || toIndex < 0) continue
        const from = portPoint(fromNode, fromGeo, 'out', fromIndex)
        const to = portPoint(toNode, toGeo, 'in', toIndex)
        const selected = selection.edge === edge.id
        const path = edgePath(from, to)
        edgeElements.push(h('g', { key: edge.id },
          h('path', { className: 'nr-edge-hit', d: path, 'data-edge-id': edge.id }),
          h('path', {
            className: `nr-edge${selected ? ' sel' : ''}${edge.condition && edge.condition.kind !== 'always' ? ' conditional' : ''}`,
            d: path,
          })))
      }

      return h(
        'div',
        {
          ref: canvasRef,
          className: `nr-canvas${panning ? ' panning' : ''}${link ? ' linking' : ''}`,
          onPointerDown,
          onPointerMove,
          onPointerUp,
          onPointerCancel: onPointerUp,
          onDoubleClick: (event) => {
            const nodeEl = event.target.closest ? event.target.closest('[data-node-id]') : null
            if (!nodeEl) return
            const node = nodeById.get(nodeEl.getAttribute('data-node-id'))
            if (!node) return
            // Agent / team nodes open their own editor; the run transcript is
            // reachable from the inspector instead.
            if (node.type === 'agent' || node.type === 'team' || node.type === 'tool') {
              props.onOpenDefinition(node)
              return
            }
            const state = run && run.nodes ? run.nodes[node.id] : null
            if (state && state.sessions && state.sessions.length > 0) props.onOpenSession(node)
          },
          style: {
            backgroundPosition: `${view.x}px ${view.y}px`,
            backgroundSize: `${24 * view.zoom}px ${24 * view.zoom}px`,
          },
        },
        h('div', { className: 'nr-world', style: { transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` } },
          h('svg', { className: 'nr-edges', width: 1, height: 1 },
            edgeElements,
            link
              ? (link.dir === 'council' || link.dir === 'message'
                ? h('path', {
                  className: `nr-edge ${link.dir}`,
                  d: `M ${link.anchor.x} ${link.anchor.y} L ${link.cursor.x} ${link.cursor.y}`,
                })
                : h('path', {
                  className: 'nr-edge',
                  d: edgePath(link.point, link.cursor),
                  style: { stroke: 'var(--dsw-alias-brand-primary)', strokeDasharray: '4 4' },
                }))
              : null),
          workflow.nodes.map((node) =>
            h(NodeCard, {
              key: node.id,
              node,
              geo: geometry.get(node.id),
              defs,
              selected: selection.nodes.includes(node.id),
              runState: run && run.nodes ? run.nodes[node.id] : null,
              isCompatible: (role, portName) => compatible(node.id, role, portName),
              onOpenSession: props.onOpenSession,
            }))),
        h('div', { style: { position: 'absolute', right: 12, bottom: 12, display: 'flex', gap: 6 } },
          h(Btn, { onClick: fit, title: '适应画布' }, '适配'),
          h(Btn, { onClick: () => setView({ x: 40, y: 40, zoom: 1 }) }, '100%'),
          h('span', { className: 'nr-chip' }, `${Math.round(view.zoom * 100)}%`)),
      )
    }

    function NodeCard(props) {
      const { node, geo, defs, selected, runState, isCompatible } = props
      const meta = NODE_META[node.type] || NODE_META.agent
      const statusClass = runState && runState.status && runState.status !== 'pending' ? runState.status : ''
      const sessionCount = runState && runState.sessions ? runState.sessions.length : 0
      const agent = node.type === 'agent' ? defs.agents.find((a) => a.id === node.ref) : null
      const team = node.type === 'team' ? defs.teams.find((t) => t.id === node.ref) : null
      const subtitle =
        node.type === 'agent' ? (agent ? agent.name : '未绑定 agent,请在右侧选择')
          : node.type === 'team' ? (team ? `${team.name} · ${PATTERN_LABEL[team.pattern] || team.pattern}` : '未绑定 team,请在右侧选择')
            : node.type === 'condition' ? describeCondition(node.test)
              : node.targetDir ? `→ ${node.targetDir}` : `${(node.fields || []).length} 个字段`
      const statusText = runState && runState.status && runState.status !== 'pending'
        ? `${statusLabel(runState.status)}${runState.batch ? ` · 拆分 ${runState.batch.done}/${runState.batch.count}` : ''}${runState.error ? ' · ' + runState.error.slice(0, 36) : ''}${!runState.batch && outputPreview(runState.outputs, 28) ? ' · ' + outputPreview(runState.outputs, 28) : ''}`
        : subtitle
      return h(
        'div',
        {
          className: `nr-node${selected ? ' sel' : ''}${statusClass ? ' ' + statusClass : ''}`,
          'data-node-id': node.id,
          style: { left: node.position.x, top: node.position.y, width: geo.width, height: geo.height },
        },
        h('div', { className: 'nr-node-head', style: { background: `color-mix(in srgb, ${meta.color} 12%, transparent)` } },
          h('span', { className: 'nr-node-kind', style: { color: meta.color, background: `color-mix(in srgb, ${meta.color} 18%, transparent)` } }, meta.label),
          h('span', { className: 'nr-node-name', title: node.name, style: { paddingRight: node.type === 'agent' || node.type === 'team' ? 112 : 22 } }, node.name || node.id),
          node.type === 'agent' || node.type === 'team'
            ? h('span', {
              className: 'nr-message-handle',
              'data-message-handle': node.id,
              title: '拖到另一个节点,建立单向消息通道',
            }, '✉')
            : null,
          node.type === 'agent'
            ? h('span', {
              className: 'nr-interaction-handle',
              'data-interaction-handle': node.id,
              title: '拖到另一个 agent,建立评审团交互',
            }, '⇄')
            : null,
          sessionCount > 0
            ? h('button', {
              type: 'button',
              className: 'nr-node-msg',
              title: `查看该节点本次运行的会话(${sessionCount} 段)`,
              onPointerDown: (event) => event.stopPropagation(),
              onClick: (event) => {
                event.stopPropagation()
                if (props.onOpenSession) props.onOpenSession(node)
              },
            }, `会话 ${sessionCount}`)
            : null),
        h('div', { className: 'nr-node-body' },
          h('div', { className: 'nr-col' },
            geo.ports.inputs.map((port) =>
              h('div', { key: `in-${port.name}`, className: 'nr-row', style: { position: 'relative' } },
                h('span', {
                  className: `nr-port in${isCompatible('in', port.name) ? ' compat' : ''}`,
                  style: { top: '50%', transform: 'translateY(-50%)' },
                  'data-node': node.id,
                  'data-port': port.name,
                  'data-role': 'in',
                  title: `输入 ${port.name}`,
                }),
                port.name))),
          h('div', { className: 'nr-col out' },
            geo.ports.outputs.map((port) =>
              h('div', { key: `out-${port.name}`, className: 'nr-row', style: { justifyContent: 'flex-end', position: 'relative' } },
                port.name,
                h('span', {
                  className: `nr-port out${isCompatible('out', port.name) ? ' compat' : ''}`,
                  style: { top: '50%', transform: 'translateY(-50%)' },
                  'data-node': node.id,
                  'data-port': port.name,
                  'data-role': 'out',
                  title: `输出 ${port.name}`,
                }))))),
        h('div', { className: 'nr-status', style: { position: 'absolute', left: 0, right: 0, bottom: 2 } }, statusText),
      )
    }

    // ---------------------------------------------------------------- inspector

    function Inspector(props) {
      const { workflow, selectedNode, selectedEdge } = props
      if (!workflow) return h('div', { className: 'nr-right' }, h('div', { className: 'nr-empty' }, '没有选中的工作流'))
      return h(
        'div',
        { className: 'nr-right' },
        selectedEdge
          ? h(EdgeInspector, { edge: selectedEdge, workflow, defs: props.defs, onUpdate: (patch) => props.onUpdateEdge(selectedEdge.id, patch), onRemove: props.onRemove })
          : selectedNode
            ? h(NodeInspector, {
              node: selectedNode,
              workflow,
              defs: props.defs,
              run: props.run,
              onUpdate: (patch) => props.onUpdateNode(selectedNode.id, patch),
              onRemove: () => props.onDeleteNode(selectedNode.id),
              onOpenDefinition: () => props.onOpenDefinition(selectedNode),
              onOpenSession: () => props.onOpenSession(selectedNode),
              onOpenSubRun: props.onOpenSubRun,
            })
            : h(WorkflowInspector, {
              workflow,
              defs: props.defs,
              run: props.run,
              onRename: props.onRenameWorkflow,
              onSetDescription: props.onSetDescription,
              onRun: props.onRun,
              dataDir: props.dataDir,
            }),
      )
    }

    function WorkflowInspector(props) {
      const { workflow, defs, run } = props
      const errors = useMemo(() => {
        const out = []
        const nodeIds = new Set(workflow.nodes.map((n) => n.id))
        for (const node of workflow.nodes) {
          if ((node.type === 'agent' || node.type === 'team' || node.type === 'tool') && !node.ref) out.push(`节点「${node.name}」未绑定定义`)
          if (node.type === 'agent' && node.ref && !defs.agents.some((a) => a.id === node.ref)) out.push(`agent 不存在: ${node.ref}`)
        if (node.type === 'tool' && node.ref && !(defs.tools || []).some((t) => t.id === node.ref)) out.push(`工具不存在: ${node.ref}`)
          if (node.type === 'team' && node.ref && !defs.teams.some((t) => t.id === node.ref)) out.push(`team 不存在: ${node.ref}`)
        }
        for (const edge of workflow.edges) {
          if (!nodeIds.has(edge.from.node) || !nodeIds.has(edge.to.node)) out.push(`悬空连线: ${edge.id}`)
        }
        return out
      }, [workflow, defs])
      return h(
        React.Fragment,
        null,
        h('div', { className: 'nr-sec' }, '工作流'),
        h(Field, { label: '名称' }, h(TextInput, { value: workflow.name, onChange: (e) => props.onRename(e.target.value) })),
        h(Field, { label: '描述' }, h(TextArea, { value: workflow.description || '', onChange: (e) => props.onSetDescription(e.target.value), placeholder: '这张图解决什么问题' })),
        h('div', { style: { display: 'flex', gap: 8 } },
          h('div', { className: 'nr-chip' }, `${workflow.nodes.length} 节点`),
          h('div', { className: 'nr-chip' }, `${workflow.edges.length} 条边`)),
        errors.length > 0
          ? h('div', { className: 'nr-banner' }, errors.map((message) => h('div', { key: message }, message)))
          : h('div', { className: 'nr-mini' }, '结构校验通过,可以运行'),
        h(Btn, { variant: 'primary', onClick: props.onRun }, '运行工作流'),
        h(Btn, { onClick: props.onExportTeam, title: '把这张图打包成一个可复用的 team 节点' }, '另存为 Team'),
        run
          ? h('div', null,
            h('div', { className: 'nr-sec', style: { marginTop: 10 } }, '最近一次运行'),
            h('div', { className: 'nr-mini' }, `${run.workflowName} · ${statusLabel(run.status)} · ${fmtTime(run.startedAt)}`),
            run.outputs && Object.keys(run.outputs).length > 0
              ? h('div', { className: 'nr-scroll', style: { marginTop: 6 } },
                h('div', { className: 'nr-mono' }, typeof run.outputs.text === 'string'
                  ? String(run.outputs.text).slice(0, 4000)
                  : JSON.stringify(run.outputs, null, 2).slice(0, 4000)))
              : null)
          : null,
        h('div', { className: 'nr-hr' }),
        h('div', { className: 'nr-sec' }, '数据目录'),
        h('div', { className: 'nr-mono', style: { wordBreak: 'break-all' } }, props.dataDir || '—'),
      )
    }

    function NodeInspector(props) {
      const { node, defs, run } = props
      const meta = NODE_META[node.type] || NODE_META.agent
      const ports = nodePortsClient(node, defs)
      const runState = run && run.nodes ? run.nodes[node.id] : null
      return h(
        React.Fragment,
        null,
        h('div', { className: 'nr-sec' }, `${meta.label} 节点`),
        h(Field, { label: '显示名' }, h(TextInput, { value: node.name || '', onChange: (e) => props.onUpdate({ name: e.target.value }) })),
        node.type === 'agent' || node.type === 'team' || node.type === 'tool'
          ? h(React.Fragment, null,
            h(Field, { label: node.type === 'agent' ? '绑定的 agent' : node.type === 'team' ? '绑定的 team' : '绑定的工具' },
              h(Select, {
                value: node.ref || '',
                options: [{ value: '', label: '— 选择定义 —' }].concat(
                  (node.type === 'agent' ? defs.agents : node.type === 'team' ? defs.teams : (defs.tools || []))
                    .map((item) => ({ value: item.id, label: item.name || item.id })),
                ),
                onChange: (e) => props.onUpdate({ ref: e.target.value }),
              })),
            h(Btn, { onClick: props.onOpenDefinition, disabled: !node.ref },
              node.type === 'tool' ? '编辑工具(路径 / 端口)' : '编辑定义(提示词 / 端口)'),
            node.type === 'agent' || node.type === 'team'
              ? h(Field, { label: '节点权限(默认跟随设置)' },
                h(Select, {
                  value: node.permission || '',
                  options: [{ value: '', label: '跟随设置默认' }].concat(
                    ((props.presets && props.presets.options) || []).map((option) => ({ value: option.value, label: option.name })),
                  ),
                  onChange: (e) => props.onUpdate({ permission: e.target.value }),
                }))
              : null,
            node.type !== 'tool'
              ? h(React.Fragment, null,
                h(Field, { label: '节点级 goal 覆盖(留空则用定义)' },
                  h(TextArea, { value: (node.overrides && node.overrides.goal) || '', onChange: (e) => props.onUpdate({ overrides: { ...node.overrides, goal: e.target.value } }) })),
                node.type === 'agent'
                  ? h(Field, { label: '节点级提示词覆盖' },
                    h(TextArea, { value: (node.overrides && node.overrides.systemPrompt) || '', onChange: (e) => props.onUpdate({ overrides: { ...node.overrides, systemPrompt: e.target.value } }) }))
                  : null)
              : null)
          : null,
        node.type === 'condition'
          ? h(ConditionEditor, { value: node.test, onChange: (test) => props.onUpdate({ test }) })
          : null,
        node.type === 'input' || node.type === 'output'
          ? h(Field, { label: '字段' },
            h(PortRows, {
              value: node.fields,
              showRequired: node.type === 'input',
              onChange: (fields) => props.onUpdate({ fields }),
            }))
          : null,
        node.type === 'output'
          ? h(React.Fragment, null,
            h(Field, { label: '输出目录(绝对路径,留空则不落盘)' },
              h(TextInput, {
                value: node.targetDir || '',
                placeholder: '例如 D:\\reports 或 /home/me/out',
                onChange: (e) => props.onUpdate({ targetDir: e.target.value }),
              })),
            h(Field, { label: '命名方式' },
              h(Select, {
                value: node.naming || 'run',
                options: [
                  { value: 'run', label: '每次运行一个子目录' },
                  { value: 'fixed', label: '固定文件名(覆盖写)' },
                ],
                onChange: (e) => props.onUpdate({ naming: e.target.value }),
              })),
            h('div', { className: 'nr-mini' }, '文本 → .md,JSON → .json,图片/文件 → 复制原文件,目录 → 清单 .md'))
          : null,
        runState && runState.status !== 'pending'
          ? h('div', null,
            h('div', { className: 'nr-hr' }),
            h('div', { className: 'nr-sec' }, '本次运行'),
            h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } },
              h(StatusPill, { status: runState.status }),
              runState.endedAt ? h('span', { className: 'nr-mini' }, `${((runState.endedAt - runState.startedAt) / 1000).toFixed(1)}s`) : null,
              runState.usage ? h('span', { className: 'nr-mini' }, `${runState.usage.inputTokens}/${runState.usage.outputTokens} tokens`) : null),
            runState.sessions && runState.sessions.length > 0
              ? h('div', { style: { marginTop: 6 } },
                h(Btn, { onClick: () => props.onOpenSession() }, `查看会话 (${runState.sessions.length})`))
              : null,
            runState.batch
              ? h('div', null,
                h('div', { className: 'nr-sec', style: { marginTop: 8 } }, `拆分执行 · ${runState.batch.done}/${runState.batch.count} 成功`),
                h('div', { className: 'nr-list', style: { maxHeight: 180, overflow: 'auto' } },
                  runState.batch.items.map((item) =>
                    h('div', { key: item.index, className: 'nr-item' },
                      h('span', { className: 'nr-dot', style: { background: item.status === 'done' ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' } }),
                      h('span', { className: 'nr-item-name', title: item.error || item.preview || item.label }, item.label),
                      h('span', { className: 'nr-mini' }, item.status === 'done' ? '' : '失败')))))
              : null,
            runState.council
              ? h('div', null,
                h('div', { className: 'nr-sec', style: { marginTop: 8 } },
                  `评审团 · ${runState.council.rounds} 轮${runState.council.judge ? ` · 裁决:${runState.council.judge}` : ''}`),
                h('div', { className: 'nr-list' },
                  runState.council.members.map((member) =>
                    h('div', { key: member.node, className: 'nr-item' },
                      h('span', { className: 'nr-item-name' }, member.name),
                      h('span', { className: 'nr-mini' }, member.role === 'judge' ? '裁决者' : '成员')))))
              : null,
            runState.subRunId
              ? h('div', { style: { marginTop: 6 } },
                h(Btn, { onClick: () => props.onOpenSubRun(runState.subRunId) }, '查看子运行'))
              : null,
            runState.received && runState.received.length
              ? h('div', null,
                h('div', { className: 'nr-sec', style: { marginTop: 8 } }, `收到 ${runState.received.length} 条消息`),
                h('div', { className: 'nr-scroll', style: { maxHeight: 140 } },
                  runState.received.map((message, index) =>
                    h('div', { key: index, className: 'nr-mono', style: { marginBottom: 4 } },
                      `来自「${message.fromName || message.from}」:\n${message.content}`))))
              : null,
            runState.sent && runState.sent.length
              ? h('div', null,
                h('div', { className: 'nr-sec', style: { marginTop: 8 } }, `转交 ${runState.sent.length} 条消息`),
                h('div', { className: 'nr-list' },
                  runState.sent.map((message, index) =>
                    h('div', { key: index, className: 'nr-item' },
                      h('span', { className: 'nr-item-name', title: message.content }, `→ ${message.toLabel || message.to}`)))))
              : null,
            runState.error ? h('div', { className: 'nr-banner', style: { marginTop: 6 } }, runState.error) : null,
            runState.outputs && !runState.batch && Object.keys(runState.outputs).length > 0
              ? h('div', { className: 'nr-scroll', style: { marginTop: 6 } },
                Object.entries(runState.outputs).map(([name, value]) => {
                  if (value === undefined || value === null || value === '') return null
                  if (value && typeof value === 'object' && (value.kind === 'image' || value.kind === 'file' || value.kind === 'dir')) {
                    return h('div', { key: name, style: { marginBottom: 6 } },
                      h('div', { className: 'nr-mini' }, `输出 ${name}`),
                      h(MediaValue, { value }))
                  }
                  const single = Object.keys(runState.outputs).length === 1
                  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
                  return h('div', { key: name, className: 'nr-mono', style: { marginBottom: 4 }, title: typeof value === 'string' ? '' : name },
                    single ? String(text).slice(0, 4000) : `${name}: ${String(text).slice(0, 4000)}`)
                }))
              : null,
            runState.files && runState.files.length > 0
              ? h('div', { style: { marginTop: 6 } },
                h('div', { className: 'nr-sec' }, '已写出文件'),
                runState.files.map((file, index) => h('div', { key: index, className: 'nr-mono' }, file.path)))
              : null)
          : null,
        h('div', { className: 'nr-hr' }),
        h('div', { className: 'nr-sec' }, '端口'),
        h('div', { className: 'nr-mini' }, `输入: ${ports.inputs.map((p) => p.name).join(', ') || '—'}`),
        h('div', { className: 'nr-mini' }, `输出: ${ports.outputs.map((p) => p.name).join(', ') || '—'}`),
        h('div', { className: 'nr-hr' }),
        h(Btn, { variant: 'danger', onClick: props.onRemove }, '删除节点'),
      )
    }

    function EdgeInspector(props) {
      const { edge, workflow, defs } = props
      const from = workflow.nodes.find((n) => n.id === edge.from.node)
      const to = workflow.nodes.find((n) => n.id === edge.to.node)
      if (edge.kind === 'retry') {
        return h(
          React.Fragment,
          null,
          h('div', { className: 'nr-sec' }, '重试回边 ↻'),
          h('div', { className: 'nr-mini' }, `${from ? from.name : edge.from.node} ↻ ${to ? to.name : edge.to.node}`),
          h('div', { className: 'nr-mini' },
            '源节点完成后,如果条件成立,把目标节点及其下游回滚重跑(最多到设定的轮数)。'),
          h(Field, { label: '最多重跑' },
            h(Select, {
              value: String(edge.rounds || 2),
              options: [1, 2, 3, 4, 5].map((round) => ({ value: String(round), label: `${round} 轮` })),
              onChange: (e) => props.onUpdate({ rounds: Number(e.target.value) }),
            })),
          h(ConditionEditor, {
            value: edge.condition || { kind: 'always', value: '' },
            onChange: (condition) => props.onUpdate({ condition: condition.kind === 'always' ? null : condition }),
          }),
          h('div', { className: 'nr-mini' },
            edge.to.port ? `源节点的输出会写入目标节点的 ${edge.to.port} 端口(重跑那轮生效)。` : '源节点的输出只作为触发,不写入端口。'),
          h(Btn, { variant: 'danger', onClick: props.onRemove }, '删除重试回边'),
        )
      }
      if (edge.kind === 'message') {
        return h(
          React.Fragment,
          null,
          h('div', { className: 'nr-sec' }, '消息通道 ✉'),
          h('div', { className: 'nr-mini' }, `${from ? from.name : edge.from.node} ✉ ${to ? to.name : edge.to.node}`),
          h('div', { className: 'nr-mini' },
            '不绑定端口:源节点完成后,按下面的方式把内容交给目标节点;目标节点会等它完成再执行。'),
          h(Field, { label: '转交方式' },
            h(Select, {
              value: edge.deliver || 'output',
              options: [
                { value: 'output', label: '整段输出' },
                { value: 'request', label: '仅显式转交' },
              ],
              onChange: (e) => props.onUpdate({ deliver: e.target.value }),
            })),
          edge.deliver === 'request'
            ? h('div', { className: 'nr-mini' },
              `源节点需要用 <nightraid:send to="${(to && to.id) || '节点ID'}">…</nightraid:send> 显式发送;` +
              '提示词里会自动列出可转交的节点。')
            : h('div', { className: 'nr-mini' }, '源节点的最终输出会原样转交;也可以同时用 send 块补充。'),
          h(Btn, { variant: 'danger', onClick: props.onRemove }, '删除消息边'),
        )
      }
      if (edge.kind === 'interaction') {
        const members = councilMembers(workflow, edge.from.node)
        return h(
          React.Fragment,
          null,
          h('div', { className: 'nr-sec' }, '评审团交互 ⇄'),
          h('div', { className: 'nr-mini' }, `${from ? from.name : edge.from.node} ⇄ ${to ? to.name : edge.to.node}`),
          h('div', { className: 'nr-mini' },
            '交互边不传数据:它把这些 agent 组成评审团,每轮互相看到意见,最后由裁决者汇总。'),
          h(Field, { label: '轮数' },
            h(Select, {
              value: String(edge.rounds || 2),
              options: [1, 2, 3, 4, 5, 6].map((round) => ({ value: String(round), label: `${round} 轮` })),
              onChange: (e) => props.onUpdate({ rounds: Number(e.target.value) }),
            })),
          h(Field, { label: '裁决者(可留空)' },
            h(Select, {
              value: edge.judge || '',
              options: [{ value: '', label: '不设裁决者' }].concat(members.map((member) => ({ value: member.id, label: member.name }))),
              onChange: (e) => props.onUpdate({ judge: e.target.value }),
            })),
          h('div', { className: 'nr-mini' }, `评审团成员:${members.map((member) => member.name).join('、') || '—'}`),
          h(Btn, { variant: 'danger', onClick: props.onRemove }, '删除交互边'),
        )
      }
      const fromPorts = from ? nodePortsClient(from, defs || { agents: [], teams: [] }) : { outputs: [] }
      const fromPort = fromPorts.outputs.find((port) => port.name === edge.from.port)
      const forkable = Boolean(fromPort && (fromPort.type === 'list' || fromPort.type === 'dir'))
      return h(
        React.Fragment,
        null,
        h('div', { className: 'nr-sec' }, '连线'),
        h('div', { className: 'nr-mini' }, `${from ? from.name : edge.from.node}.${edge.from.port} → ${to ? to.name : edge.to.node}.${edge.to.port}`),
        h('label', { className: 'nr-item', style: { cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: Boolean(edge.fork),
            onChange: (e) => props.onUpdate({ fork: e.target.checked }),
          }),
          h('span', { className: 'nr-item-name' }, '按元素拆分执行'),
          fromPort ? h('span', { className: 'nr-mini' }, fromPort.type) : null),
        h('label', { className: 'nr-item', style: { cursor: 'pointer' } },
          h('input', {
            type: 'checkbox',
            checked: Boolean(edge.passContext),
            onChange: (e) => props.onUpdate({ passContext: e.target.checked }),
          }),
          h('span', { className: 'nr-item-name' }, '向下一节点传递上下文'),
          h('span', { className: 'nr-mini' }, 'context')),
        h('div', { className: 'nr-mini' },
          forkable
            ? '勾选后,下游节点会按这个输出的每个元素各执行一次(目录会按其中每个文件拆分),结果汇总成数组。'
            : '上游不是数组或目录;勾选也不会拆分,当前按普通连线执行。'),
        h(ConditionEditor, {
          value: edge.condition || { kind: 'always', value: '' },
          onChange: (condition) => props.onUpdate({ condition: condition.kind === 'always' ? null : condition }),
        }),
        h(Btn, { variant: 'danger', onClick: props.onRemove }, '删除连线'),
      )
    }

    function ConditionEditor(props) {
      const value = props.value || { kind: 'always', value: '' }
      const set = (patch) => props.onChange({ ...value, ...patch })
      const isNumber = value.kind === 'number'
      const emptyValue = value.kind !== 'always' && value.kind !== 'json-path' && !isNumber && !String(value.value || '').trim()
      return h(
        React.Fragment,
        null,
        h(Field, { label: '触发条件' },
          h(Select, {
            value: value.kind || 'always',
            options: Object.keys(CONDITION_LABEL).map((kind) => ({ value: kind, label: CONDITION_LABEL[kind] })),
            onChange: (e) => set({ kind: e.target.value }),
          })),
        value.kind !== 'always' && !isNumber
          ? h(Field, { label: value.kind === 'json-path' ? 'JSON 路径' : '比较值' },
            h(TextInput, {
              value: value.kind === 'json-path' ? value.path || '' : value.value || '',
              placeholder: value.kind === 'json-path' ? 'severity 或 result.items[0].level' : '用于比较的内容',
              onChange: (e) => set(value.kind === 'json-path' ? { path: e.target.value } : { value: e.target.value }),
            }))
          : null,
        isNumber
          ? h(React.Fragment, null,
            h(Field, { label: '比较方式' },
              h(Select, {
                value: value.op || 'gt',
                options: [
                  { value: 'gt', label: '大于 >' },
                  { value: 'gte', label: '大于等于 ≥' },
                  { value: 'lt', label: '小于 <' },
                  { value: 'lte', label: '小于等于 ≤' },
                  { value: 'eq', label: '等于 =' },
                  { value: 'neq', label: '不等于 ≠' },
                  { value: 'between', label: '介于区间' },
                ],
                onChange: (e) => set({ op: e.target.value }),
              })),
            h(Field, { label: value.op === 'between' ? '下限' : '比较值' },
              h(TextInput, {
                type: 'number',
                value: value.value === undefined || value.value === null ? '' : value.value,
                onChange: (e) => set({ value: e.target.value === '' ? '' : Number(e.target.value) }),
              })),
            value.op === 'between'
              ? h(Field, { label: '上限' },
                h(TextInput, {
                  type: 'number',
                  value: value.value2 === undefined || value.value2 === null ? '' : value.value2,
                  onChange: (e) => set({ value2: e.target.value === '' ? '' : Number(e.target.value) }),
                }))
              : null)
          : null,
        value.kind === 'json-path'
          ? h(React.Fragment, null,
            h(Field, { label: '比较方式' },
              h(Select, {
                value: value.op || 'eq',
                options: ['exists', 'eq', 'neq', 'gt', 'gte', 'lt', 'lte'].map((op) => ({ value: op, label: op })),
                onChange: (e) => set({ op: e.target.value }),
              })),
            value.op !== 'exists'
              ? h(Field, { label: '目标值' }, h(TextInput, { value: value.value || '', onChange: (e) => set({ value: e.target.value }) }))
              : null)
          : null,
        isNumber && (value.value === '' || value.value === undefined || value.value === null)
          ? h('div', { className: 'nr-banner' }, '尚未填写数值,这个条件目前无法保存。')
          : null,
        emptyValue ? h('div', { className: 'nr-banner' }, '尚未填写比较值:当前条件对任何内容都成立。') : null,
        h('div', { className: 'nr-mini', style: { marginTop: 4 } },
          isNumber
            ? '数值条件会把上游输出解析成数字再比较;解析不到数字时该连线不触发。'
            : '条件只对上游输出做数据判定,不会执行任何代码。'),
      )
    }

    // ---------------------------------------------------------------- run bar

    function RunBar(props) {
      const { run, tab, setTab } = props
      const elapsed = ((run.endedAt || Date.now()) - run.startedAt) / 1000
      const nodes = Object.values(run.nodes || {})
      return h(
        'div',
        null,
        h('div', { className: 'nr-bar' },
          h(StatusPill, { status: run.status }),
          h('span', { className: 'nr-mini' }, `${elapsed.toFixed(1)}s`),
          run.usage ? h('span', { className: 'nr-mini' }, `tokens ${run.usage.inputTokens}/${run.usage.outputTokens}`) : null,
          h('span', { className: 'nr-mini' }, run.workflowName || run.workflowId),
          h('span', { className: 'nr-spacer' }),
          h(Btn, { variant: 'ghost', onClick: () => setTab(tab === 'log' ? 'summary' : 'log') }, tab === 'log' ? '收起日志' : '日志'),
          h(Btn, { variant: 'ghost', onClick: () => setTab(tab === 'outputs' ? 'summary' : 'outputs') }, '输出'),
          run.status === 'running' ? h(Btn, { variant: 'danger', onClick: props.onCancel }, '取消') : null,
        ),
        tab === 'summary'
          ? h('div', { className: 'nr-scroll', style: { maxHeight: 148, margin: '0 12px 8px' } },
            h('table', { className: 'nr-table' },
              h('tbody', null,
                nodes.map((node) =>
                  h('tr', { key: node.id },
                    h('td', null, node.name || node.id),
                    h('td', null, statusLabel(node.status)),
                    h('td', null, node.endedAt ? `${((node.endedAt - node.startedAt) / 1000).toFixed(1)}s` : ''),
                    h('td', { title: node.error || (node.outputs && node.outputs.text) || '' },
                      String(outputPreview(node.outputs, 60) || node.error || '')),
                    h('td', null,
                      node.sessions && node.sessions.length > 0
                        ? h(Btn, { variant: 'ghost', title: '查看这个节点的会话', onClick: () => props.onOpenSession(node) }, '会话')
                        : ''))))))
          : null,
        tab === 'log'
          ? h('div', { className: 'nr-scroll', style: { maxHeight: 160, margin: '0 12px 8px' } },
            (run.log || []).map((entry, index) =>
              h('div', { key: index, className: 'nr-mono' }, `${fmtTime(entry.time)} ${entry.level} ${entry.node || ''} ${entry.message}`)))
          : null,
        tab === 'outputs'
          ? h('div', { className: 'nr-scroll', style: { maxHeight: 200, margin: '0 12px 8px' } },
            run.files && run.files.length > 0
              ? h('div', { style: { marginBottom: 8 } },
                h('div', { className: 'nr-sec' }, `已写出 ${run.files.length} 个文件`),
                run.files.map((file, index) => h('div', { key: index, className: 'nr-mono' }, `${file.field}: ${file.path}`)))
              : null,
            h('div', { className: 'nr-mono' }, JSON.stringify(run.outputs || {}, null, 2)))
          : null,
      )
    }

    // ---------------------------------------------------------------- dialogs

    function RunDialog(props) {
      const keyOf = (node, field) => `${node.id}:${field.name}`
      const isMediaField = (field) => field.type === 'image' || field.type === 'file'
      const isDirField = (field) => field.type === 'dir'
      const [values, setValues] = useState(() => {
        const initial = {}
        for (const { node, field } of props.fields) initial[keyOf(node, field)] = ''
        return initial
      })
      const [files, setFiles] = useState({})
      const [dirStatus, setDirStatus] = useState({})
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const missing = props.fields.filter(({ node, field }) => {
        if (!field.required) return false
        if (isMediaField(field)) return !files[keyOf(node, field)]
        return !String(values[keyOf(node, field)] || '').trim()
      })
      const checkDir = async (key) => {
        const target = String(values[key] || '').trim()
        if (!target) {
          setDirStatus({ ...dirStatus, [key]: '先填写路径' })
          return
        }
        setDirStatus({ ...dirStatus, [key]: '检查中…' })
        try {
          const info = await api('GET', `/listing?path=${encodeURIComponent(target)}`)
          setDirStatus({
            ...dirStatus,
            [key]: info.ok ? `✓ 可读,${info.count} 个条目${info.truncated ? '(仅显示前 200)' : ''}` : `✗ ${info.error}`,
          })
        } catch (err) {
          setDirStatus({ ...dirStatus, [key]: `✗ ${err.message}` })
        }
      }
      const start = async () => {
        if (missing.length > 0 || busy) return
        setBusy(true)
        setError('')
        try {
          const inputs = {}
          for (const { node, field } of props.fields) {
            const key = keyOf(node, field)
            if (isDirField(field)) {
              const target = String(values[key] || '').trim()
              if (target) inputs[field.name] = { kind: 'dir', path: target, name: baseName(target), mediaType: 'inode/directory', bytes: 0 }
            } else if (isMediaField(field)) {
              const file = files[key]
              if (file) inputs[field.name] = await uploadFile(file)
            } else if (values[key]) {
              inputs[field.name] = values[key]
            }
          }
          props.onStart(inputs)
        } catch (err) {
          setError(err.message)
          setBusy(false)
        }
      }
      return h(Modal, {
        title: '运行工作流',
        onClose: props.onClose,
        footer: h(React.Fragment, null,
          h(Btn, { onClick: props.onClose }, '取消'),
          h(Btn, {
            variant: 'primary',
            onClick: start,
            disabled: missing.length > 0 || busy,
          }, busy ? '上传中…' : missing.length > 0 ? `请填写 ${missing.length} 个必填项` : '开始运行')),
      },
        error ? h('div', { className: 'nr-banner' }, error) : null,
        props.fields.length === 0
          ? h('div', { className: 'nr-empty' }, '这张图没有输入节点,可以直接运行。')
          : props.fields.map(({ node, field }) => {
            const key = keyOf(node, field)
            const label = `${node.name || '输入'} · ${field.name}${field.required ? ' *' : ''}`
            if (field.type === 'context') {
              return h(Field, { key, label },
                h(TextArea, {
                  value: values[key] || '',
                  rows: 5,
                  placeholder: '可粘贴背景资料;在聊天框里运行时会自动带上对话上下文',
                  onChange: (e) => setValues({ ...values, [key]: e.target.value }),
                }))
            }
            if (isDirField(field)) {
              return h(Field, { key, label },
                h('div', { className: 'nr-media-pick' },
                  h(TextInput, {
                    value: values[key] || '',
                    placeholder: '例如 D:\\workspace\\project 或 /home/me/project',
                    onChange: (e) => setValues({ ...values, [key]: e.target.value }),
                  }),
                  h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
                    h(Btn, { onClick: () => checkDir(key) }, '检查目录'),
                    h('span', { className: 'nr-mini' }, dirStatus[key] || '本地目录路径,运行时读取清单并内联文本文件'))))
            }
            if (isMediaField(field)) {
              return h(Field, { key, label },
                h('div', { className: 'nr-media-pick' },
                  h('input', {
                    type: 'file',
                    accept: field.type === 'image' ? 'image/png,image/jpeg,image/webp,image/gif' : undefined,
                    onChange: (event) => setFiles({ ...files, [key]: (event.target.files && event.target.files[0]) || null }),
                  }),
                  files[key]
                    ? h('div', { className: 'nr-mini' }, `${files[key].name} · ${formatBytes(files[key].size)}`)
                    : h('div', { className: 'nr-mini' }, field.type === 'image' ? '选择一张图片,运行时上传给节点' : '选择一个文件,运行时上传给节点')))
            }
            return h(Field, { key, label },
              h(TextArea, {
                value: values[key],
                'aria-invalid': Boolean(field.required && !String(values[key] || '').trim()),
                placeholder: field.type === 'list'
                  ? '每行一个元素,或粘贴 JSON 数组,例如 ["a.txt","b.txt"]'
                  : (field.description || '输入内容'),
                onChange: (e) => setValues({ ...values, [key]: e.target.value }),
              }))
          }),
      )
    }

    function formatBytes(bytes) {
      const value = Number(bytes) || 0
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
      return `${(value / 1024 / 1024).toFixed(1)} MB`
    }

    function outputPreview(outputs, limit = 40) {
      if (!outputs) return ''
      for (const value of Object.values(outputs)) {
        if (value === undefined || value === null || value === '') continue
        if (typeof value === 'object') continue
        const preview = String(value).replace(/\s+/g, ' ').trim()
        if (preview) return preview.length > limit ? preview.slice(0, limit) + '…' : preview
      }
      return ''
    }

    function baseName(target) {
      const parts = String(target || '').split(/[\\/]+/).filter(Boolean)
      return parts[parts.length - 1] || String(target || '')
    }

    function readFileBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => {
          const result = String(reader.result || '')
          resolve(result.slice(result.indexOf(',') + 1))
        }
        reader.onerror = () => reject(new Error(`读取文件失败: ${file.name}`))
        reader.readAsDataURL(file)
      })
    }

    async function uploadFile(file) {
      if (file.size > 20 * 1024 * 1024) throw new Error(`文件超过 20MB: ${file.name}`)
      const data = await readFileBase64(file)
      return api('POST', '/uploads', { name: file.name, mediaType: file.type || '', data })
    }

    function MediaValue(props) {
      const value = props.value
      if (!value || typeof value !== 'object') return null
      if (value.kind === 'dir') {
        return h('span', { className: 'nr-mini', title: value.path }, `📁 ${value.name || value.path}`)
      }
      if (value.kind !== 'image' && value.kind !== 'file') return null
      const url = `${API}/media?path=${encodeURIComponent(value.path || '')}`
      return value.kind === 'image'
        ? h('a', { href: url, target: '_blank', rel: 'noreferrer', title: value.path },
          h('img', {
            src: url,
            alt: value.name || '图片',
            style: { maxWidth: '100%', borderRadius: 6, border: '1px solid var(--dsw-alias-border-l1)', display: 'block' },
          }))
        : h('a', { href: url, target: '_blank', rel: 'noreferrer', className: 'nr-mini' }, `📎 ${value.name || value.path}`)
    }

    function HistoryDialog(props) {
      return h(Modal, { title: '运行历史', onClose: props.onClose },
        props.runs.length === 0
          ? h('div', { className: 'nr-empty' }, '还没有运行记录。')
          : h('div', { className: 'nr-list' },
            props.runs.map((run) =>
              h('div', { key: run.id, className: 'nr-item', onClick: () => props.onOpen(run.id) },
                h(StatusPill, { status: run.status }),
                h('span', { className: 'nr-item-name' }, run.workflowName || run.workflowId),
                h('span', { className: 'nr-mini' }, fmtTime(run.startedAt))))),
      )
    }

    function sessionRoleLabel(role) {
      return ROLE_LABEL[role] || role || ''
    }

    function sessionLabel(session) {
      const parts = [session.label || '模型调用']
      if (session.round) parts.push(`第 ${session.round} 轮`)
      if (session.order) parts.push(`#${session.order}`)
      return parts.join(' · ')
    }

    function SessionBlock(props) {
      const value = typeof props.text === 'string' ? props.text : ''
      return h(
        'details',
        { className: 'nr-msg', open: Boolean(props.open) },
        h('summary', { className: 'nr-msg-head' }, props.label, h('span', { className: 'nr-spacer' }), `${value.length} 字`),
        h('div', { className: 'nr-msg-body' }, value || '(空)'),
      )
    }

    function SessionTranscript(props) {
      const session = props.session
      const duration = session.endedAt && session.startedAt ? ((session.endedAt - session.startedAt) / 1000).toFixed(1) : '—'
      const usage = session.usage
        ? `输入 ${session.usage.inputTokens || 0} / 输出 ${session.usage.outputTokens || 0} tokens`
        : '用量未知'
      return h(
        React.Fragment,
        null,
        h('div', { className: 'nr-mini' },
          `${session.provider || '—'} / ${session.model || '—'} · ${duration}s · ${usage}`,
          session.role ? ` · ${sessionRoleLabel(session.role)}` : ''),
        h(SessionBlock, { label: '系统提示词', text: session.system, open: false }),
        h(SessionBlock, { label: '输入(含数据信封)', text: session.user, open: false }),
        h(SessionBlock, { label: '模型输出', text: session.assistant, open: true }),
        session.reasoning ? h(SessionBlock, { label: '推理过程', text: session.reasoning, open: false }) : null,
      )
    }

    function SessionModal(props) {
      const sessions = props.sessions || []
      const [index, setIndex] = useState(0)
      if (sessions.length === 0) {
        return h(Modal, { title: `会话 · ${props.title}`, onClose: props.onClose },
          h('div', { className: 'nr-empty' }, '这个节点没有模型调用:输入、输出与条件节点只做数据流转。'))
      }
      const current = sessions[Math.min(index, sessions.length - 1)]
      return h(Modal, { title: `会话 · ${props.title}`, onClose: props.onClose, wide: true },
        h('div', { className: 'nr-sess' },
          sessions.length > 1
            ? h('div', { className: 'nr-sess-list' },
              sessions.map((session, i) =>
                h('div', {
                  key: i,
                  className: `nr-item${i === Math.min(index, sessions.length - 1) ? ' active' : ''}`,
                  onClick: () => setIndex(i),
                },
                  h('span', { className: 'nr-item-name' }, sessionLabel(session)),
                  h('span', { className: 'nr-mini' }, sessionRoleLabel(session.role)))))
            : null,
          h('div', { className: 'nr-sess-body' }, h(SessionTranscript, { session: current }))),
      )
    }

    function SubRunModal(props) {
      const [run, setRun] = useState(null)
      const [error, setError] = useState('')
      useEffect(() => {
        let cancelled = false
        setRun(null)
        setError('')
        api('GET', `/runs/${encodeURIComponent(props.runId)}`)
          .then((data) => { if (!cancelled) setRun(data) })
          .catch((err) => { if (!cancelled) setError(err.message) })
        return () => { cancelled = true }
      }, [props.runId])
      if (error) {
        return h(Modal, { title: `子运行 ${props.runId}`, onClose: props.onClose },
          h('div', { className: 'nr-banner' }, error))
      }
      if (!run) {
        return h(Modal, { title: `子运行 ${props.runId}`, onClose: props.onClose }, '加载中…')
      }
      const nodes = Object.values(run.nodes || {})
      return h(Modal, { title: `子运行 · ${run.workflowName || run.workflowId}`, onClose: props.onClose, wide: true },
        h('div', { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          h(StatusPill, { status: run.status }),
          h('span', { className: 'nr-mini' }, `${nodes.length} 个节点`),
          run.usage ? h('span', { className: 'nr-mini' }, `tokens ${run.usage.inputTokens}/${run.usage.outputTokens}`) : null),
        h('div', { className: 'nr-list' },
          nodes.map((node) =>
            h('div', { key: node.id, className: 'nr-item' },
              h(StatusPill, { status: node.status }),
              h('span', { className: 'nr-item-name', title: node.error || (node.outputs && node.outputs.text) || '' }, node.name || node.id),
              h('span', { className: 'nr-mini' }, node.endedAt ? `${((node.endedAt - node.startedAt) / 1000).toFixed(1)}s` : ''),
              node.sessions && node.sessions.length
                ? h('span', { className: 'nr-item-actions' },
                  h(Btn, { variant: 'ghost', onClick: () => props.onOpenSession(node) }, `会话 ${node.sessions.length}`))
                : null))),
      )
    }

    function ExampleGallery(props) {
      const [items, setItems] = useState(null)
      const [busy, setBusy] = useState('')
      const [error, setError] = useState('')
      useEffect(() => {
        let cancelled = false
        api('GET', '/examples')
          .then((data) => { if (!cancelled) setItems(data.examples || []) })
          .catch((err) => { if (!cancelled) setError(err.message) })
        return () => { cancelled = true }
      }, [])
      const create = async (id) => {
        setBusy(id)
        setError('')
        try {
          const result = await api('POST', `/examples/${encodeURIComponent(id)}`, {})
          props.onCreated(result.workflow)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy('')
        }
      }
      return h(Modal, { title: '示例库', onClose: props.onClose, wide: true },
        error ? h('div', { className: 'nr-banner' }, error) : null,
        h('div', { className: 'nr-mini' }, '每个示例会创建自己的工作流(以及需要的 agent / team);重复生成会复用已有定义。'),
        items === null
          ? h('div', { className: 'nr-empty' }, '加载中…')
          : h('div', { className: 'nr-list' },
            items.map((item) =>
              h('div', { key: item.id, className: 'nr-item' },
                h('div', { style: { flex: 1, minWidth: 0 } },
                  h('div', { className: 'nr-item-name' }, item.name),
                  h('div', { className: 'nr-mini' }, item.description),
                  (item.features || []).length
                    ? h('div', { style: { display: 'flex', gap: 4, marginTop: 4, flexWrap: 'wrap' } },
                      item.features.map((feature) => h('span', { key: feature, className: 'nr-chip' }, feature)))
                    : null),
                h(Btn, {
                  variant: 'primary',
                  disabled: Boolean(busy),
                  onClick: () => create(item.id),
                }, busy === item.id ? '生成中…' : '生成')))),
      )
    }

    function ToolEditor(props) {
      const existing = props.initialId ? (props.defs.tools || []).find((tool) => tool.id === props.initialId) : null
      const [draft, setDraft] = useState(() => clone(existing || {
        id: '',
        name: '',
        description: '',
        folder: '',
        kind: 'python',
        path: '',
        interpreter: '',
        argStyle: 'args',
        cwd: '',
        timeoutMs: 120000,
        inputs: [{ name: 'text', type: 'text', required: false }],
        outputs: [{ name: 'text', type: 'text' }],
      }))
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const pickFile = async (event) => {
        const file = event.target.files && event.target.files[0]
        if (!file) return
        setBusy(true)
        setError('')
        try {
          const saved = await uploadFile(file)
          setDraft((current) => ({ ...current, path: saved.path || '' }))
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      const save = async () => {
        if (!String(draft.name || '').trim()) { setError('请填写名称'); return }
        if (!String(draft.path || '').trim()) { setError('请选择脚本或可执行文件'); return }
        setBusy(true)
        setError('')
        try {
          await props.onSave(draft)
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }
      return h(Modal, {
        title: existing ? `编辑工具 · ${existing.name}` : '新建工具',
        onClose: props.onClose,
        wide: true,
        footer: h(React.Fragment, null,
          h(Btn, { onClick: props.onClose }, '取消'),
          h(Btn, { variant: 'primary', onClick: save, disabled: busy }, busy ? '保存中…' : '保存')),
      },
        error ? h('div', { className: 'nr-banner' }, error) : null,
        h(Field, { label: '名称' }, h(TextInput, { value: draft.name || '', onChange: (e) => setDraft({ ...draft, name: e.target.value }) })),
        h(Field, { label: '说明' }, h(TextInput, { value: draft.description || '', onChange: (e) => setDraft({ ...draft, description: e.target.value }) })),
        h('div', { className: 'nr-grid2' },
          h(Field, { label: '类型' },
            h(Select, {
              value: draft.kind || 'python',
              options: [
                { value: 'python', label: 'Python 脚本' },
                { value: 'node', label: 'Node 脚本' },
                { value: 'binary', label: '二进制 / 可执行文件' },
              ],
              onChange: (e) => setDraft({ ...draft, kind: e.target.value }),
            })),
          h(Field, { label: '参数传递' },
            h(Select, {
              value: draft.argStyle || 'args',
              options: [
                { value: 'args', label: '写成 --name value 参数' },
                { value: 'stdin', label: 'JSON 写到标准输入' },
              ],
              onChange: (e) => setDraft({ ...draft, argStyle: e.target.value }),
            }))),
        h(Field, { label: '脚本 / 可执行文件' },
          h('div', { style: { display: 'flex', gap: 6, alignItems: 'center' } },
            h(TextInput, { value: draft.path || '', placeholder: '绝对路径,或点右侧导入文件', onChange: (e) => setDraft({ ...draft, path: e.target.value }) }),
            h('label', { className: 'nr-btn', style: { cursor: 'pointer', whiteSpace: 'nowrap' } },
              busy ? '导入中…' : '导入文件',
              h('input', { type: 'file', style: { display: 'none' }, onChange: pickFile })))),
        h('div', { className: 'nr-grid2' },
          h(Field, { label: '解释器(留空用默认 python / node)' },
            h(TextInput, { value: draft.interpreter || '', onChange: (e) => setDraft({ ...draft, interpreter: e.target.value }) })),
          h(Field, { label: '工作目录(可选)' },
            h(TextInput, { value: draft.cwd || '', onChange: (e) => setDraft({ ...draft, cwd: e.target.value }) }))),
        h(Field, { label: '超时(毫秒)' },
          h(TextInput, {
            type: 'number',
            value: draft.timeoutMs || 120000,
            onChange: (e) => setDraft({ ...draft, timeoutMs: Number(e.target.value) }),
          })),
        h(Field, { label: '输入端口(运行时按 --名称 传参)' },
          h(PortRows, { value: draft.inputs, showRequired: true, onChange: (inputs) => setDraft({ ...draft, inputs }) })),
        h(Field, { label: '输出端口(按标准输出解析)' },
          h(PortRows, { value: draft.outputs, types: 'output', onChange: (outputs) => setDraft({ ...draft, outputs }) })),
        existing
          ? h('div', { style: { marginTop: 4 } }, h(Btn, { variant: 'danger', onClick: () => props.onDelete(existing.id) }, '删除工具'))
          : null)
    }

    function AgentEditor(props) {
      const existing = props.initialId ? props.defs.agents.find((a) => a.id === props.initialId) : null
      const [draft, setDraft] = useState(() => clone(existing || {
        id: '',
        name: '',
        description: '',
        goal: '',
        systemPrompt: '',
        instructions: '',
        inputs: [{ name: 'text', type: 'text', required: false }],
        outputs: [{ name: 'text', type: 'text' }],
        outputFormat: 'text',
        model: { provider: null, model: null, reasoningEffort: null, temperature: null, maxTokens: null },
      }))
      const [providers, setProviders] = useState([])
      const [models, setModels] = useState([])
      const [error, setError] = useState('')

      useEffect(() => {
        let cancelled = false
        api('GET', '/models').then((data) => {
          if (cancelled) return
          setProviders(data.providers || [])
          if (data.defaults && data.defaults.provider) {
            api('GET', `/models?provider=${encodeURIComponent(data.defaults.provider)}`)
              .then((more) => { if (!cancelled) setModels(more.models || []) })
              .catch(() => {})
          }
        }).catch(() => {})
        return () => { cancelled = true }
      }, [])

      const providerId = draft.model && draft.model.provider
      useEffect(() => {
        if (!providerId) return undefined
        let cancelled = false
        api('GET', `/models?provider=${encodeURIComponent(providerId)}`)
          .then((data) => { if (!cancelled) setModels(data.models || []) })
          .catch(() => { if (!cancelled) setModels([]) })
        return () => { cancelled = true }
      }, [providerId])

      const save = async () => {
        try {
          setError('')
          await props.onSave(draft)
        } catch (err) {
          setError(err.message)
        }
      }

      return h(Modal, {
        title: existing ? `编辑 Agent · ${existing.name}` : '新建 Agent',
        onClose: props.onClose,
        footer: h(React.Fragment, null,
          existing ? h(Btn, { variant: 'danger', onClick: () => props.onDelete(existing.id) }, '删除') : null,
          h(Btn, { onClick: props.onClose }, '取消'),
          h(Btn, { variant: 'primary', onClick: save }, '保存')),
      },
        error ? h('div', { className: 'nr-banner' }, error) : null,
        h('div', { className: 'nr-grid2' },
          h(Field, { label: '名称' }, h(TextInput, { value: draft.name, onChange: (e) => setDraft({ ...draft, name: e.target.value }) })),
          h(Field, { label: 'ID(可留空)' }, h(TextInput, { value: draft.id, placeholder: '根据名称生成', onChange: (e) => setDraft({ ...draft, id: e.target.value }) }))),
        h(Field, { label: '目标 goal(会进入系统提示词)' }, h(TextArea, { value: draft.goal, placeholder: '这个 agent 要交付什么', onChange: (e) => setDraft({ ...draft, goal: e.target.value }) })),
        h(Field, { label: '提示词 systemPrompt' }, h(TextArea, { value: draft.systemPrompt, style: { minHeight: 120 }, placeholder: '角色、纪律、输出风格', onChange: (e) => setDraft({ ...draft, systemPrompt: e.target.value }) })),
        h(Field, { label: '补充执行要求(可选)' }, h(TextArea, { value: draft.instructions || '', onChange: (e) => setDraft({ ...draft, instructions: e.target.value }) })),
        h('div', { className: 'nr-grid3' },
          h(Field, { label: '执行方式' },
          h(Select, {
            value: draft.mode || 'agent',
            options: [
              { value: 'agent', label: '原生 agent(工具 / 会话 / 权限)' },
              { value: 'model', label: '纯模型调用(快,无工具)' },
            ],
            onChange: (e) => setDraft({ ...draft, mode: e.target.value }),
          })),
        h(Field, { label: '输出格式' },
            h(Select, {
              value: draft.outputFormat || 'text',
              options: [{ value: 'text', label: '文本' }, { value: 'json', label: 'JSON' }],
              onChange: (e) => setDraft({ ...draft, outputFormat: e.target.value }),
            })),
          h(Field, { label: 'provider(继承默认)' },
            h(Select, {
              value: (draft.model && draft.model.provider) || '',
              options: [{ value: '', label: '继承默认' }].concat(providers.map((p) => ({ value: p.id, label: p.name }))),
              onChange: (e) => setDraft({ ...draft, model: { ...(draft.model || {}), provider: e.target.value || null, model: null } }),
            })),
          h(Field, { label: 'model(继承默认)' },
            h(Select, {
              value: (draft.model && draft.model.model) || '',
              options: [{ value: '', label: '继承默认' }].concat(models.map((m) => ({ value: m.id, label: m.name }))),
              onChange: (e) => setDraft({ ...draft, model: { ...(draft.model || {}), model: e.target.value || null } }),
            }))),
        h('div', { className: 'nr-grid2' },
          h(Field, { label: 'temperature' }, h(TextInput, { type: 'number', step: '0.1', value: draft.model && draft.model.temperature !== null ? draft.model.temperature : '', onChange: (e) => setDraft({ ...draft, model: { ...(draft.model || {}), temperature: e.target.value === '' ? null : Number(e.target.value) } }) })),
          h(Field, { label: 'maxTokens' }, h(TextInput, { type: 'number', value: draft.model && draft.model.maxTokens !== null ? draft.model.maxTokens : '', onChange: (e) => setDraft({ ...draft, model: { ...(draft.model || {}), maxTokens: e.target.value === '' ? null : Number(e.target.value) } }) }))),
        h(Field, { label: '输入端口(连线的落点)' }, h(PortRows, { value: draft.inputs, showRequired: true, onChange: (inputs) => setDraft({ ...draft, inputs }) })),
        h(Field, { label: '输出端口(连线的起点)' }, h(PortRows, { value: draft.outputs, types: 'output', onChange: (outputs) => setDraft({ ...draft, outputs }) })),
      )
    }

    function TeamEditor(props) {
      const existing = props.initialId ? props.defs.teams.find((t) => t.id === props.initialId) : null
      const [draft, setDraft] = useState(() => clone(existing || {
        id: '',
        name: '',
        description: '',
        goal: '',
        pattern: 'sequential',
        members: [],
        lead: '',
        rounds: 1,
        synthesis: 'lead',
        inputs: [{ name: 'text', type: 'text', required: false }],
        outputs: [{ name: 'text', type: 'text' }],
      }))
      const [error, setError] = useState('')
      const toggleMember = (id) => {
        const has = draft.members.includes(id)
        const members = has ? draft.members.filter((m) => m !== id) : [...draft.members, id]
        setDraft({ ...draft, members, lead: members.includes(draft.lead) ? draft.lead : '' })
      }
      const moveMember = (id, delta) => {
        const index = draft.members.indexOf(id)
        const target = index + delta
        if (index < 0 || target < 0 || target >= draft.members.length) return
        const members = [...draft.members]
        members.splice(index, 1)
        members.splice(target, 0, id)
        setDraft({ ...draft, members })
      }
      const save = async () => {
        try {
          setError('')
          await props.onSave(draft)
        } catch (err) {
          setError(err.message)
        }
      }
      return h(Modal, {
        title: existing ? `编辑 Team · ${existing.name}` : '新建 Team',
        onClose: props.onClose,
        footer: h(React.Fragment, null,
          existing ? h(Btn, { variant: 'danger', onClick: () => props.onDelete(existing.id) }, '删除') : null,
          h(Btn, { onClick: props.onClose }, '取消'),
          h(Btn, { variant: 'primary', onClick: save }, '保存')),
      },
        error ? h('div', { className: 'nr-banner' }, error) : null,
        h('div', { className: 'nr-grid2' },
          h(Field, { label: '名称' }, h(TextInput, { value: draft.name, onChange: (e) => setDraft({ ...draft, name: e.target.value }) })),
          h(Field, { label: 'ID(可留空)' }, h(TextInput, { value: draft.id, placeholder: '根据名称生成', onChange: (e) => setDraft({ ...draft, id: e.target.value }) }))),
        h(Field, { label: '团队目标' }, h(TextArea, { value: draft.goal, onChange: (e) => setDraft({ ...draft, goal: e.target.value }) })),
        draft.workflowId
          ? h('div', { className: 'nr-banner', style: { display: 'block' } },
            `这个 team 由工作流「${(props.defs.workflows.find((item) => item.id === draft.workflowId) || {}).name || draft.workflowId}」生成:`
            + '执行时会运行该工作流,成员与协作模式不参与执行。端口名与工作流的输入/输出字段对应。')
          : null,
        draft.workflowId
          ? null
          : h(Field, { label: '协作模式' },
          h(Select, {
            value: draft.pattern,
            options: Object.keys(PATTERN_LABEL).map((pattern) => ({ value: pattern, label: PATTERN_LABEL[pattern] })),
            onChange: (e) => setDraft({ ...draft, pattern: e.target.value }),
          })),
        draft.workflowId
          ? null
          : h(React.Fragment, null,
          draft.pattern === 'debate'
            ? h(Field, { label: '辩论轮数' },
              h(TextInput, { type: 'number', min: 1, max: 6, value: draft.rounds, onChange: (e) => setDraft({ ...draft, rounds: Number(e.target.value) || 1 }) }))
            : null,
          h('div', { className: 'nr-grid2' },
            h(Field, { label: '协调者 lead' },
              h(Select, {
                value: draft.lead || '',
                options: [{ value: '', label: '默认(最后一名成员)' }].concat(draft.members.map((id) => ({ value: id, label: (props.defs.agents.find((a) => a.id === id) || {}).name || id }))),
                onChange: (e) => setDraft({ ...draft, lead: e.target.value }),
              })),
            h(Field, { label: '汇总方式' },
              h(Select, {
                value: draft.synthesis || 'lead',
                options: [
                  { value: 'lead', label: '协调者汇总' },
                  { value: 'concat', label: '拼接全部' },
                  { value: 'merge-json', label: '合并 JSON' },
                ],
                onChange: (e) => setDraft({ ...draft, synthesis: e.target.value }),
              }))),
          h(Field, { label: '成员(按顺序执行)' },
            props.defs.agents.length === 0
              ? h('div', { className: 'nr-empty' }, '先创建至少一个 agent')
              : h('div', { className: 'nr-list' },
                props.defs.agents.map((agent) => {
                  const index = draft.members.indexOf(agent.id)
                  return h('div', { key: agent.id, className: `nr-item${index >= 0 ? ' active' : ''}` },
                    h('input', { type: 'checkbox', checked: index >= 0, onChange: () => toggleMember(agent.id) }),
                    h('span', { className: 'nr-item-name' }, agent.name || agent.id),
                    index >= 0
                      ? h('span', { className: 'nr-item-actions' },
                        h('span', { className: 'nr-mini' }, `#${index + 1}`),
                        h(Btn, { variant: 'ghost', title: '上移', onClick: () => moveMember(agent.id, -1) }, '↑'),
                        h(Btn, { variant: 'ghost', title: '下移', onClick: () => moveMember(agent.id, 1) }, '↓'))
                      : null)
                })))),
        h(Field, { label: '输入端口' }, h(PortRows, { value: draft.inputs, showRequired: true, onChange: (inputs) => setDraft({ ...draft, inputs }) })),
        h(Field, { label: '输出端口' }, h(PortRows, { value: draft.outputs, types: 'output', onChange: (outputs) => setDraft({ ...draft, outputs }) })),
      )
    }

    // ------------------------------------------------- composer run control
    // A compact picker beside the permission control: choose a workflow, type
    // the input, run it — the result lands in the transcript as a reply.

    const runSelections = new Map()
    function runSelectionFor(sessionId) {
      const key = String(sessionId || '')
      return runSelections.get(key) || ''
    }
    function runRememberSelection(sessionId, workflowId) {
      const key = String(sessionId || '')
      if (workflowId) runSelections.set(key, workflowId)
      else runSelections.delete(key)
    }

    function WorkflowRunControl(props) {
      const [workflows, setWorkflows] = useState([])
      const [choice, setChoice] = useState(() => runSelectionFor(props.sessionId))
      const [open, setOpen] = useState(false)
      useEffect(() => { setOpen(false) }, [props.sessionId])
      useEffect(() => {
        let alive = true
        api('GET', '/state')
          .then((data) => { if (alive) setWorkflows((data && data.workflows) || []) })
          .catch(() => {})
        return () => { alive = false }
      }, [])
      useEffect(() => { runRememberSelection(props.sessionId, choice) }, [props.sessionId, choice])
      useEffect(() => {
        let alive = true
        if (!props.sessionId) return () => { alive = false }
        api('GET', '/arm?sessionId=' + encodeURIComponent(props.sessionId))
          .then((data) => { if (alive && data && data.workflowId) setChoice(data.workflowId) })
          .catch(() => {})
        return () => { alive = false }
      }, [props.sessionId])
      const current = workflows.find((workflow) => workflow.id === choice) || null
      const currentLabel = current ? current.name : '编排器:关'

      const items = [{ id: 'off', label: '编排器:关' }].concat(
        workflows.map((workflow) => ({ id: workflow.id, label: workflow.name })))

      return h('div', { className: 'nr-run-control' },
        h(Menu, {
          open,
          items,
          selectedId: choice || 'off',
          side: 'top',
          portal: true,
          onSelect: (id) => {
            setOpen(false)
            const next = id === 'off' ? '' : id
            setChoice(next)
            Promise.resolve(props.arm(next)).catch((error) => props.onError && props.onError(error))
          },
          onClose: () => { setOpen(false) },
          anchor: h('button', {
            type: 'button',
            className: 'nr-pick-trigger',
            title: current
              ? `已选「${current.name}」:在输入框输入内容或添加附件,回车直接交给该工作流`
              : '选择要运行的工作流(默认为关)',
            'aria-label': `工作流: ${currentLabel}`,
            onClick: () => setOpen(!open),
          },
          h('span', { className: 'nr-pick-label' }, currentLabel),
          h('span', { className: open ? 'nr-pick-chevron open' : 'nr-pick-chevron', 'aria-hidden': 'true' },
            h(IconChevronDownOutlineRegular))),
        }))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // The composer row renders outside the panel, so the sheet is global.
        ensureStyles()
        // Same shape as the Automation tasks page: one main-panel key plus the
        // matching icon in the sidebar's global panel list.
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, NightraidPanel),
        )
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => panelLabel(ctx) }, NightraidIcon),
        )
        // Composer tool row, next to the permission control. Picking a workflow
        // writes the command prefix into the draft, so the next Enter is the
        // workflow's input instead of a chat message.
        ctx.slots.inject('conversation.input.left', () =>
          ctx.slots.register({
            name: 'conversation.input.left',
            id: 'nightraid-run',
            order: 5,
            label: () => '编排器',
            inject: (sessionId) => ({
              sessionId,
              arm: async (workflowId) => {
                runRememberSelection(sessionId, workflowId)
                await api('POST', '/arm', { sessionId, workflowId })
              },
              onError: () => {},
            }),
          }, WorkflowRunControl))
      },
    }
  },
})