/**
 * Example gallery.
 *
 * Every entry builds its own agents / teams / workflows through `ops`, so the
 * canvas button and the agent tool create the same thing. Builders are
 * idempotent: running one twice reuses the definitions it already made.
 */

let counter = 0
function uid(prefix) {
  counter = (counter + 1) % 10000
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}${Date.now().toString(36).slice(-3)}${counter.toString(36)}`
}

const PORT = (name, type = 'text', extra = {}) => ({ name, type, description: '', ...extra })

async function ensureAgent(ops, name, doc) {
  const existing = ops.list('agent').find((agent) => agent.name === name)
  if (existing) return existing
  return ops.save('agent', { ...doc, name }, { mode: 'create' })
}

async function ensureTeam(ops, name, doc) {
  const existing = ops.list('team').find((team) => team.name === name)
  if (existing) return existing
  return ops.save('team', { ...doc, name }, { mode: 'create' })
}

async function ensureWorkflow(ops, doc) {
  const existing = ops.list('workflow').find((workflow) => workflow.name === doc.name)
  if (existing) return existing
  return ops.save('workflow', doc, { mode: 'create' })
}

function textAgent(name, goal, systemPrompt, inputs = [PORT('text')]) {
  return {
    name,
    goal,
    systemPrompt,
    inputs: inputs.length ? inputs : [],
    outputs: [PORT('text')],
    outputFormat: 'text',
  }
}

const EXAMPLES = [
  {
    id: 'basic',
    name: '基础:输入 → Agent → 输出',
    description: '最小的可用链路,适合先确认模型与运行链路是否正常。',
    features: ['Agent', 'Workflow'],
    async build(ops) {
      const writer = await ensureAgent(ops, '整理员', textAgent(
        '整理员',
        '把输入内容整理成三条要点,每行一条。',
        '你是简洁的编辑,只输出要点列表。',
      ))
      const input = { id: uid('input'), type: 'input', name: '原文', position: { x: 60, y: 160 }, fields: [PORT('text', 'text', { required: true })] }
      const node = { id: uid('agent'), type: 'agent', name: '整理员', position: { x: 380, y: 160 }, ref: writer.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = { id: uid('output'), type: 'output', name: '要点', position: { x: 700, y: 160 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:基础链路',
        description: '输入 → 整理员 → 要点',
        nodes: [input, node, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'text' }, to: { node: node.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: node.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'branch-merge',
    name: '分支合并:两条分支汇入同一个输入端',
    description: '数值 <50 交给低值处理,≥50 交给高值处理;两条分支都接到汇总节点的同一个输入端口,只有命中的那条会提供值。',
    features: ['条件分支', '多线合一'],
    async build(ops) {
      const low = await ensureAgent(ops, '低值处理员', {
        name: '低值处理员',
        goal: '处理较小的数值:给出一个简短说明。',
        systemPrompt: '你是低值处理员,回答简短。',
        inputs: [PORT('value', 'number')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const high = await ensureAgent(ops, '高值处理员', {
        name: '高值处理员',
        goal: '处理较大的数值:给出一个简短说明。',
        systemPrompt: '你是高值处理员,回答简短。',
        inputs: [PORT('value', 'number')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const merge = await ensureAgent(ops, '汇总员', {
        name: '汇总员',
        goal: '把收到的一条分支结论整理成一句话。',
        systemPrompt: '你是汇总员,只输出一句话。',
        inputs: [PORT('text')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const input = { id: uid('input'), type: 'input', name: '数值', position: { x: 40, y: 240 }, fields: [PORT('value', 'number', { required: true })] }
      const lowNode = { id: uid('agent'), type: 'agent', name: '低值处理员', position: { x: 340, y: 80 }, ref: low.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const highNode = { id: uid('agent'), type: 'agent', name: '高值处理员', position: { x: 340, y: 400 }, ref: high.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const mergeNode = { id: uid('agent'), type: 'agent', name: '汇总员', position: { x: 700, y: 240 }, ref: merge.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = { id: uid('output'), type: 'output', name: '结果', position: { x: 1040, y: 240 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:分支合并',
        description: '数值按条件分流到两个处理节点,再汇到同一个输入端口',
        nodes: [input, lowNode, highNode, mergeNode, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'value' }, to: { node: lowNode.id, port: 'value' }, kind: 'data', condition: { kind: 'number', op: 'lt', value: 50 } },
          { id: uid('edge'), from: { node: input.id, port: 'value' }, to: { node: highNode.id, port: 'value' }, kind: 'data', condition: { kind: 'number', op: 'gte', value: 50 } },
          { id: uid('edge'), from: { node: lowNode.id, port: 'text' }, to: { node: mergeNode.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: highNode.id, port: 'text' }, to: { node: mergeNode.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: mergeNode.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'condition',
    name: '条件分支:文本 + 数值',
    description: '文本「包含 高危」走验证,数值 ≥ 80 走通过、< 80 走复核。',
    features: ['条件', '数值', '多分支'],
    async build(ops) {
      const scorer = await ensureAgent(ops, '评分员', {
        name: '评分员',
        goal: '对输入材料给出 0-100 的风险分,只输出一个数字。',
        systemPrompt: '只输出一个 0 到 100 之间的整数。',
        inputs: [PORT('text')],
        outputs: [PORT('score', 'number')],
        outputFormat: 'text',
      })
      const input = {
        id: uid('input'),
        type: 'input',
        name: '材料',
        position: { x: 40, y: 200 },
        fields: [PORT('text', 'text', { required: true })],
      }
      const scoreNode = { id: uid('agent'), type: 'agent', name: '评分员', position: { x: 320, y: 200 }, ref: scorer.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const high = { id: uid('condition'), type: 'condition', name: '分数 ≥ 80', position: { x: 660, y: 120 }, test: { kind: 'number', op: 'gte', value: 80 } }
      const low = { id: uid('condition'), type: 'condition', name: '分数 < 80', position: { x: 660, y: 320 }, test: { kind: 'number', op: 'lt', value: 80 } }
      const pass = { id: uid('output'), type: 'output', name: '通过', position: { x: 980, y: 120 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      const review = { id: uid('output'), type: 'output', name: '复核', position: { x: 980, y: 320 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      const direct = { id: uid('output'), type: 'output', name: '数值达标(边条件)', position: { x: 980, y: 0 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      const textCheck = { id: uid('condition'), type: 'condition', name: '含高危关键词', position: { x: 660, y: 520 }, test: { kind: 'contains', value: '高危' } }
      const alert = { id: uid('output'), type: 'output', name: '高危提醒', position: { x: 980, y: 520 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:条件分支',
        description: '数值条件与文本条件各一条分支',
        nodes: [input, scoreNode, high, low, direct, pass, review, textCheck, alert],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'text' }, to: { node: scoreNode.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: scoreNode.id, port: 'score' }, to: { node: high.id, port: 'in' }, kind: 'data' },
          { id: uid('edge'), from: { node: scoreNode.id, port: 'score' }, to: { node: low.id, port: 'in' }, kind: 'data' },
          { id: uid('edge'), from: { node: high.id, port: 'pass' }, to: { node: pass.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: low.id, port: 'pass' }, to: { node: review.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: scoreNode.id, port: 'score' }, to: { node: direct.id, port: 'text' }, kind: 'data', condition: { kind: 'number', op: 'gte', value: 80 } },
          { id: uid('edge'), from: { node: input.id, port: 'text' }, to: { node: textCheck.id, port: 'in' }, kind: 'data' },
          { id: uid('edge'), from: { node: textCheck.id, port: 'pass' }, to: { node: alert.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'fanout',
    name: '批量拆分:目录按文件并行处理',
    description: '输入一个目录,按元素拆分,每个文件交给分析员独立处理,结果汇总成数组。',
    features: ['目录', '拆分', '数组'],
    async build(ops) {
      const analyst = await ensureAgent(ops, '文件分析员', {
        name: '文件分析员',
        goal: '用两三句话说明这个文件的作用与风险点。',
        systemPrompt: '你是代码审阅者,简洁作答。',
        inputs: [PORT('file', 'file')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const input = { id: uid('input'), type: 'input', name: '目录', position: { x: 40, y: 180 }, fields: [PORT('folder', 'dir', { required: true })] }
      const node = { id: uid('agent'), type: 'agent', name: '文件分析员', position: { x: 360, y: 180 }, ref: analyst.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = { id: uid('output'), type: 'output', name: '分析结果', position: { x: 700, y: 180 }, fields: [PORT('results', 'list')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:目录批量分析',
        description: '目录 →(按元素拆分)→ 文件分析员 → 结果数组',
        nodes: [input, node, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'folder' }, to: { node: node.id, port: 'file' }, kind: 'data', fork: true },
          { id: uid('edge'), from: { node: node.id, port: 'text' }, to: { node: output.id, port: 'results' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'media',
    name: '图片输入:模型不支持时自动降级',
    description: '图片 + 说明一起交给 agent;模型不支持图片时会改为路径说明而不是失败。',
    features: ['图片', '文件', '降级'],
    async build(ops) {
      const viewer = await ensureAgent(ops, '看图员', {
        name: '看图员',
        goal: '描述这张图片里可能的安全问题;没有图片就说明只收到文字。',
        systemPrompt: '你负责检查截图中的敏感信息。',
        inputs: [PORT('image', 'image'), PORT('note', 'text')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const input = { id: uid('input'), type: 'input', name: '截图', position: { x: 40, y: 180 }, fields: [PORT('image', 'image', { required: false }), PORT('note', 'text')] }
      const node = { id: uid('agent'), type: 'agent', name: '看图员', position: { x: 380, y: 180 }, ref: viewer.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = { id: uid('output'), type: 'output', name: '结论', position: { x: 720, y: 180 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:图片与文件',
        description: '图片 + 文本 → 看图员 → 结论',
        nodes: [input, node, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'image' }, to: { node: node.id, port: 'image' }, kind: 'data' },
          { id: uid('edge'), from: { node: input.id, port: 'note' }, to: { node: node.id, port: 'note' }, kind: 'data' },
          { id: uid('edge'), from: { node: node.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'team',
    name: 'Team:主管调度',
    description: '三名成员组成 team:协调者拆解、成员并行、协调者汇总。',
    features: ['Team', '主管调度'],
    async build(ops) {
      const analyst = await ensureAgent(ops, '分析师', textAgent('分析师', '分析问题并给出候选方案。', '你是分析型顾问。'))
      const checker = await ensureAgent(ops, '复核员', textAgent('复核员', '指出方案里的风险与遗漏。', '你是挑刺的复核者。'))
      const lead = await ensureAgent(ops, '协调者', textAgent('协调者', '汇总各成员结论,给出最终方案。', '你是协调者,负责收敛意见。'))
      const team = await ensureTeam(ops, '决策小组', {
        name: '决策小组',
        goal: '对一个决策给出可执行方案',
        pattern: 'supervisor',
        members: [analyst.id, checker.id, lead.id],
        lead: lead.id,
        rounds: 1,
        synthesis: 'lead',
        inputs: [PORT('topic')],
        outputs: [PORT('text')],
      })
      const input = { id: uid('input'), type: 'input', name: '议题', position: { x: 40, y: 200 }, fields: [PORT('topic', 'text', { required: true })] }
      const node = { id: uid('team'), type: 'team', name: '决策小组', position: { x: 380, y: 200 }, ref: team.id, overrides: { goal: '' } }
      const output = { id: uid('output'), type: 'output', name: '方案', position: { x: 720, y: 200 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:主管调度团队',
        description: '议题 → 决策小组(主管调度) → 方案',
        nodes: [input, node, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'topic' }, to: { node: node.id, port: 'topic' }, kind: 'data' },
          { id: uid('edge'), from: { node: node.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'reuse',
    name: '工作流复用为 Team(子运行)',
    description: '先把一张图「另存为 Team」,再在另一张图里把它当节点用,执行时产生嵌套子运行。',
    features: ['Team', '子运行'],
    async build(ops) {
      const summarizer = await ensureAgent(ops, '摘要员', textAgent('摘要员', '把输入压缩成三句话。', '你是摘要器。'))
      const innerInput = { id: uid('input'), type: 'input', name: '原文', position: { x: 40, y: 120 }, fields: [PORT('text', 'text', { required: true })] }
      const innerAgent = { id: uid('agent'), type: 'agent', name: '摘要员', position: { x: 340, y: 120 }, ref: summarizer.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const innerOutput = { id: uid('output'), type: 'output', name: '摘要', position: { x: 640, y: 120 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      const inner = await ensureWorkflow(ops, {
        name: '示例:摘要子流程',
        description: '原文 → 摘要员 → 摘要',
        nodes: [innerInput, innerAgent, innerOutput],
        edges: [
          { id: uid('edge'), from: { node: innerInput.id, port: 'text' }, to: { node: innerAgent.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: innerAgent.id, port: 'text' }, to: { node: innerOutput.id, port: 'text' }, kind: 'data' },
        ],
      })
      let team = ops.list('team').find((item) => item.workflowId === inner.id)
      if (!team) team = ops.teamFromWorkflow(inner.id, { name: '摘要子流程 · Team' })

      const input = { id: uid('input'), type: 'input', name: '输入', position: { x: 40, y: 180 }, fields: [PORT('topic', 'text', { required: true })] }
      const teamNode = { id: uid('team'), type: 'team', name: '摘要子流程', position: { x: 380, y: 180 }, ref: team.id, overrides: { goal: '' } }
      const output = { id: uid('output'), type: 'output', name: '结果', position: { x: 720, y: 180 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:复用子流程',
        description: '输入 → 摘要子流程(team) → 结果',
        nodes: [input, teamNode, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'topic' }, to: { node: teamNode.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: teamNode.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'message',
    name: '消息转交:侦察 → 处置',
    description: '侦察员用 <nightriad:send> 把线索直接交给处置员;处置员等它完成再执行。',
    features: ['消息边', '显式转交'],
    async build(ops) {
      const scout = await ensureAgent(ops, '侦察员', {
        name: '侦察员',
        goal: '判断目标是否存在高危入口,并把结论转交给处置员。',
        systemPrompt: '你是侦察员。若发现高危入口,用 <nightriad:send to="处置员">线索</nightriad:send> 交给处置员,然后输出一句话结论。',
        inputs: [PORT('target')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const responder = await ensureAgent(ops, '处置员', {
        name: '处置员',
        goal: '根据收到的线索给出处置步骤。',
        systemPrompt: '你是处置员,只依据收到的消息行动。',
        inputs: [PORT('target')],
        outputs: [PORT('text')],
        outputFormat: 'text',
      })
      const input = { id: uid('input'), type: 'input', name: '目标', position: { x: 40, y: 200 }, fields: [PORT('target', 'text', { required: true })] }
      const scoutNode = { id: uid('agent'), type: 'agent', name: '侦察员', position: { x: 340, y: 120 }, ref: scout.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const responderNode = { id: uid('agent'), type: 'agent', name: '处置员', position: { x: 700, y: 320 }, ref: responder.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = { id: uid('output'), type: 'output', name: '处置建议', position: { x: 1040, y: 320 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:消息转交',
        description: '目标 → 侦察员 ⇢(消息) 处置员 → 处置建议',
        nodes: [input, scoutNode, responderNode, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'target' }, to: { node: scoutNode.id, port: 'target' }, kind: 'data' },
          { id: uid('edge'), from: { node: input.id, port: 'target' }, to: { node: responderNode.id, port: 'target' }, kind: 'data' },
          { id: uid('edge'), from: { node: scoutNode.id, port: '' }, to: { node: responderNode.id, port: '' }, kind: 'message', deliver: 'request' },
          { id: uid('edge'), from: { node: responderNode.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'council',
    name: '评审团:多轮互评 + 裁决',
    description: '三个评审用交互边组成评审团,两轮互看意见,首席给出结论。',
    features: ['交互边', '评审团'],
    async build(ops) {
      const judge = await ensureAgent(ops, '首席评审', textAgent('首席评审', '综合其他评审意见给出最终结论。', '你是评审团首席。', [PORT('topic')]))
      const tech = await ensureAgent(ops, '技术评审', textAgent('技术评审', '从技术风险角度评审议题并投票。', '你是技术评审。', [PORT('topic')]))
      const biz = await ensureAgent(ops, '业务评审', textAgent('业务评审', '从业务与合规角度评审议题并投票。', '你是业务评审。', [PORT('topic')]))
      const input = { id: uid('input'), type: 'input', name: '评审主题', position: { x: 40, y: 280 }, fields: [PORT('topic', 'text', { required: true })] }
      const judgeNode = { id: uid('agent'), type: 'agent', name: '首席评审', position: { x: 380, y: 60 }, ref: judge.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const techNode = { id: uid('agent'), type: 'agent', name: '技术评审', position: { x: 380, y: 280 }, ref: tech.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const bizNode = { id: uid('agent'), type: 'agent', name: '业务评审', position: { x: 380, y: 500 }, ref: biz.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = { id: uid('output'), type: 'output', name: '评审结论', position: { x: 780, y: 280 }, fields: [PORT('text')], targetDir: '', naming: 'run' }
      return ensureWorkflow(ops, {
        name: '示例:评审团投票',
        description: '三个评审两轮互评,首席给结论',
        nodes: [input, judgeNode, techNode, bizNode, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'topic' }, to: { node: judgeNode.id, port: 'topic' }, kind: 'data' },
          { id: uid('edge'), from: { node: input.id, port: 'topic' }, to: { node: techNode.id, port: 'topic' }, kind: 'data' },
          { id: uid('edge'), from: { node: input.id, port: 'topic' }, to: { node: bizNode.id, port: 'topic' }, kind: 'data' },
          { id: uid('edge'), from: { node: judgeNode.id, port: '' }, to: { node: techNode.id, port: '' }, kind: 'interaction', rounds: 2, judge: judgeNode.id },
          { id: uid('edge'), from: { node: techNode.id, port: '' }, to: { node: bizNode.id, port: '' }, kind: 'interaction', rounds: 2, judge: judgeNode.id },
          { id: uid('edge'), from: { node: judgeNode.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
  {
    id: 'artifacts',
    name: '输出落盘:把结论写成文件',
    description: '输出节点指定目录,运行结束把文本写成文件,路径回填到运行记录。',
    features: ['输出目录', '落盘'],
    async build(ops, context) {
      const writer = await ensureAgent(ops, '报告员', textAgent('报告员', '把输入整理成一份简短报告。', '你是报告撰写者。'))
      const targetDir = context && context.dataDir ? `${context.dataDir}/outputs/artifacts` : ''
      const input = { id: uid('input'), type: 'input', name: '素材', position: { x: 40, y: 180 }, fields: [PORT('text', 'text', { required: true })] }
      const node = { id: uid('agent'), type: 'agent', name: '报告员', position: { x: 360, y: 180 }, ref: writer.id, overrides: { goal: '', systemPrompt: '', outputFormat: '' } }
      const output = {
        id: uid('output'),
        type: 'output',
        name: '报告',
        position: { x: 700, y: 180 },
        fields: [PORT('text')],
        targetDir,
        naming: 'run',
      }
      return ensureWorkflow(ops, {
        name: '示例:输出落盘',
        description: '素材 → 报告员 → 报告文件',
        nodes: [input, node, output],
        edges: [
          { id: uid('edge'), from: { node: input.id, port: 'text' }, to: { node: node.id, port: 'text' }, kind: 'data' },
          { id: uid('edge'), from: { node: node.id, port: 'text' }, to: { node: output.id, port: 'text' }, kind: 'data' },
        ],
      })
    },
  },
]

export const EXAMPLE_IDS = EXAMPLES.map((example) => example.id)

export function listExamples() {
  return EXAMPLES.map((example) => ({
    id: example.id,
    name: example.name,
    description: example.description,
    features: example.features,
  }))
}

export async function createExample(ops, context, id) {
  const example = EXAMPLES.find((item) => item.id === id)
  if (!example) throw new Error(`未知示例: ${id}`)
  const workflow = await example.build(ops, context || {})
  return {
    example: { id: example.id, name: example.name },
    workflow,
  }
}