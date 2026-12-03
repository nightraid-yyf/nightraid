# Nightraid Orchestrator（图式 Agent 编排插件）设计

> 形态:DSH 插件包 `@local/nightraid-orchestrator`(Host 半 + 浏览器半)。
> 界面:ComfyUI 式无限画布,拖拽节点、端口连线、条件路由。

## 1. 为什么是"图"

ARTEX 的核心经验是:**把流程显式化,让执行可中断、可恢复、可审计**。
聊天式编排把流程藏在会话里,一旦变长就不可读。图把三件事拆开:

| 层 | 回答的问题 | 存储实体 |
|---|---|---|
| 资产层 | 有哪些可复用的执行体 | `agent` / `team` |
| 过程层 | 它们如何串起来 | `workflow`(节点 + 边) |
| 运行层 | 这一次实际发生了什么 | `run`(节点状态、输出、日志) |

定义(agent/team/workflow)与运行(run)分离:改图不影响历史记录,
历史记录也可以回放成下一次的起点。

## 2. 分层架构

```
┌──────────────────────────── 浏览器(Client 半) ────────────────────────────┐
│  无限画布(平移/缩放/框选/拖拽)   节点检查器   节点库   运行面板           │
│        │ React 组件,不写 DOM,不引 Harness 内部包                          │
└────────┼──────────────────────────────────────────────────────────────────┘
         │ fetch(同源 HTTP,JSON)
┌────────▼──────────────────────── Host 半(Node,ESM) ─────────────────────┐
│  api.js     HTTP 路由 /nightraid/api/*                                     │
│  store.js   JSON 文件存储(原子写、目录分层、损坏隔离)                     │
│  model.js   定义校验与归一化(端口类型、必填项、引用完整性)                 │
│  graph.js   图算法:环检测、拓扑序、端口解析、条件求值                      │
│  engine.js  执行器:调度、agent 调用(ctx.llm)、team 模式、运行记录          │
│  tools.js   agent 工具:让主 agent 也能建图/跑图(与 UI 同一套操作)          │
└──────────────────────────────────────────────────────────────────────────┘
```

**一条操作只实现一次**:UI 与 agent 工具都调用 `store` + `engine` 的同一方法。

## 3. 数据模型

### 3.1 Agent 节点定义(`agents/<id>.json`)

```jsonc
{
  "id": "recon",
  "name": "侦察员",
  "description": "对目标做被动信息收集",
  "goal": "产出一份可执行的攻击面清单",       // 目标,进入系统提示词
  "systemPrompt": "你是一名…(角色/约束/输出纪律)",
  "instructions": "…(可选的补充步骤)",
  "inputs":  [{ "name": "target", "type": "text", "required": true, "description": "目标域名" }],
  "outputs": [{ "name": "text", "type": "text" }],
  "outputFormat": "text",                       // text | json
  "model": { "provider": null, "model": null, "reasoningEffort": null, "temperature": null, "maxTokens": null },
  "createdAt": 0, "updatedAt": 0
}
```

- `model` 为空表示继承当前会话默认模型。
- 端口类型:`text` / `json` / `any`。类型只用于连线提示与校验,不做强转。

### 3.2 Team 节点定义(`teams/<id>.json`)

```jsonc
{
  "id": "pentest-cell",
  "name": "渗透小组",
  "goal": "…",
  "pattern": "sequential",     // sequential | parallel | supervisor | debate
  "members": ["recon", "exploit", "reporter"],
  "lead": "reporter",          // supervisor 的协调者;缺省取最后一名成员
  "rounds": 1,                 // debate 轮数
  "synthesis": "lead",         // lead | concat | merge-json
  "inputs": [...], "outputs": [...]
}
```

四种协作模式的语义:

| pattern | 执行方式 | 结果 |
|---|---|---|
| `sequential` | 成员依次执行,前一个输出追加进后一个的上下文 | 最后一名成员输出 |
| `parallel` | 成员并行,互不相见 | 合并(按成员顺序分段) |
| `supervisor` | lead 先拆解,成员并行执行,lead 汇总 | lead 的汇总 |
| `debate` | 成员对同一问题各自作答,lead 每轮汇总后再来 `rounds` 轮 | lead 的终稿 |

### 3.3 Workflow 定义(`workflows/<id>.json`)

```jsonc
{
  "id": "web-recon-flow",
  "name": "Web 侦察流程",
  "version": 1,
  "nodes": [
    { "id": "n1", "type": "input",  "name": "范围", "fields": [{ "name": "target", "type": "text", "required": true }], "position": { "x": 40, "y": 120 } },
    { "id": "n2", "type": "agent",  "ref": "recon",  "position": { "x": 360, "y": 120 }, "overrides": { "goal": "只做被动收集" } },
    { "id": "n3", "type": "team",   "ref": "pentest-cell", "position": { "x": 680, "y": 120 } },
    { "id": "n4", "type": "condition", "name": "有高危?", "test": { "kind": "contains", "value": "高危" }, "position": { "x": 1000, "y": 120 } },
    { "id": "n5", "type": "output", "name": "报告", "fields": [{ "name": "report", "type": "text" }], "position": { "x": 1320, "y": 120 } }
  ],
  "edges": [
    { "id": "e1", "from": { "node": "n1", "port": "target" }, "to": { "node": "n2", "port": "target" }, "condition": null },
    { "id": "e2", "from": { "node": "n2", "port": "text" },   "to": { "node": "n3", "port": "target" } }
  ]
}
```

节点类型:`input` / `agent` / `team` / `condition` / `output`。

**边的条件**(条件调用)是声明式、可审的,不求值任意代码:

```jsonc
{ "kind": "always" }
{ "kind": "contains", "value": "高危" }
{ "kind": "not-contains", "value": "无" }
{ "kind": "equals", "value": "yes", "ignoreCase": true }
{ "kind": "regex", "value": "^CVE-\\d{4}-\\d+" }
{ "kind": "json-path", "path": "severity", "op": "gte", "value": 3 }
```

条件作用于**源节点的输出文本**(或 json 输出)。一条边不满足条件 → 视为"未触发";
若某节点所有入边都未触发 → 节点 `skipped`,不浪费 token。

### 3.4 运行记录(`runs/<runId>.json`)

```jsonc
{
  "id": "run-…", "workflowId": "…", "status": "running|succeeded|failed|cancelled",
  "startedAt": 0, "endedAt": 0, "inputs": {}, "outputs": {},
  "nodes": { "n1": { "status": "done", "output": "...", "startedAt": 0, "endedAt": 0, "usage": { "inputTokens": 0, "outputTokens": 0 } } },
  "edges": { "e1": { "taken": true } },
  "log": [{ "time": 0, "node": "n2", "level": "info", "message": "…" }]
}
```

## 4. 执行语义

1. **入参**:`input` 节点按 `fields` 从运行入参取同名值,缺失且必填 → 运行失败。
2. **就绪判定**:节点就绪 = 所有入边的源节点已终态,且至少一条入边"已触发"。
   无入边的 `agent/team` 节点直接可跑(作为起点)。
3. **拓扑调度**:按拓扑序推进,同层节点并行(默认并发 4,可配)。
4. **跳过传播**:节点被跳过 → 其出边一律视为未触发。
5. **数据传递**:`to.port` 命中上游输出名(agent 的 `outputs`,或 input 的 field)时注入该值;
   端口名不存在 → 校验期报错,不静默丢弃。
6. **条件节点**:本身不是 LLM 调用,对上游文本跑 `test`,把原值透传(可改写成 `passed/failed` 分支)。
7. **失败策略**:单节点失败默认中止下游(记录 `blocked`),整条运行 `failed`;可选 `continueOnError`。
8. **取消**:每次运行有 `AbortController`,取消即中止在途 LLM 流。

## 5. 界面

ComfyUI 的可用性来自三件事:**无限画布 + 端口语义 + 检查器**。界面按这三件事组织:

```
┌ 顶栏: 工作流选择器 | 新建 | 保存 | 运行 | 运行状态 ────────────────────────┐
│ 节点库  │                       画布                                     │ 检查器 │
│ Agent   │   ┌─────────┐    ┌──────────┐        ┌─────────┐               │ 名称   │
│ Team    │   │ 范围     │───▶│ 侦察员    │───────▶│ 报告     │               │ 目标   │
│ Input   │   └─────────┘    └──────────┘        └─────────┘               │ 提示词 │
│ Output  │        拖拽平移 / 滚轮缩放 / 端口拖线到端口                      │ 端口   │
│ ┄┄┄┄┄   │        框选、Delete 删除、右键菜单                              │ 模型   │
└────────┘                                                               └────────┘
```

交互约定(与 ComfyUI 对齐):

- 空白处拖拽 = 平移;滚轮 = 缩放(以指针为锚点);空格+拖拽 = 平移。
- 节点上拖拽 = 移动;拖节点标题栏同移动。
- 从输出端口按下并拖动 = 拉线;落到输入端口 = 连接;落到空白 = 取消。
- 点击边 = 选中,可设条件、删除。
- 双击节点 = 打开检查器;检查器直接改定义并即时保存。
- 运行后节点显示状态色:运行中/成功/失败/跳过。

**空状态**给一个"示例工作流"一键生成,避免用户面对空画布。

## 6. 存储与配置

- 默认目录:`$DSH_HOME/nightraid`(可用插件配置 `dataDir` 覆盖)。
- 原子写:写临时文件 + rename;读失败隔离为"跳过并报告",不让一个坏文件毁掉整个面板。
- 图文件可提交进仓库(纯 JSON),便于团队共享。

## 7. 与 ARTEX 思想的对应

| ARTEX 思想 | 本插件的落点 |
|---|---|
| 双图(资产图 / 探索图) | 资产 = agent/team 定义;过程 = workflow 图;运行 = run 记录 |
| 事件驱动推进 | 拓扑调度 + 边条件判定,未触发即跳过(不空转烧 token) |
| 证据优先 | 每个节点输出、usage、错误都落进 run,可审计 |
| 不可信输出边界 | 节点输出一律作为**数据**注入下游提示词,用代码信封包裹,不拼成指令 |
| 分层刹车 | 运行取消、并发上限、超时、单次 maxTokens |

## 8. 明确不做(第一版)

- 不做工具调用型 agent(节点当前是"带提示词的 LLM 执行体");
  后续可加 `mode: "agent"` 走子会话,把 bash/http 等工具接上。
- 不做多人协同编辑、不做图内嵌套子图(team 已承担"组合"职责)。
- 不做循环控制流(条件边足够表达分支;循环留待迭代)。