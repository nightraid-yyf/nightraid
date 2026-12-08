# Nightraid

本仓库是 **Nightraid** —— 一个参考 [ComfyUI](https://github.com/comfyanonymous/ComfyUI) 的画布交互
与 [ARTEX](https://github.com/BaaRai/ARTEX) 的编排思想,为 DeepSeek Harness 构建的 **图式 Agent 编排器**。

- **`plugin/`** — 可安装的 DSH 插件:在 ComfyUI 风格的画布上把 agent / team / workflow 定义成节点,
  用连线规划它们怎么协作,然后直接运行。
- **`docs/`** — 设计与取舍记录(架构、Artex 借鉴点、DSH 插件笔记)。

> 名称由来:night raid(夜间突袭)+ triad(三位一体:plan / work / verify)。

## 插件的目的

把一个复杂任务**拆成一张图**:每个节点只做一件明确的事,节点之间用数据连线、评审团、消息转交
组合起来。插件本身**不含任何业务领域逻辑**,也不内置固定的领域工具、写死的流水线或"一键完成"的黑盒——
编排方式完全由你在画布上决定。

参考的两个项目:

- **ComfyUI**:节点 + 端口 + 连线的可视化编程,拖动即改流程,所见即所得;
- **ARTEX**:把"资产(谁能做)"与"过程(怎么推进)"分开的编排思路,以及可回看的证据链。

设计推演见 [docs/design.md](docs/design.md) 与 [docs/lessons-from-artex.md](docs/lessons-from-artex.md)。

## 编排器现在能做什么

**定义**

- **Agent**:名称、goal、systemPrompt、补充要求、输入/输出端口、输出格式(文本/JSON)、
  可选模型覆盖(provider / model / reasoningEffort / temperature / maxTokens)。
- **Team**:多个 agent 组合,支持顺序接力、并行分头、主管调度、多轮辩论;可指定 lead、轮数、汇总方式。
- **工具(Tool)**:把 Python / Node 脚本或二进制注册成节点,支持导入文件、`--name value` 或 stdin JSON 传参、按端口解析 stdout。
- **定义库文件夹**:像 Git 文件树一样管理 agent / team——顶层直接列条目,新建文件夹(支持 `a/b` 多级)、拖拽归档、折叠与搜索。
  **也可以把一整张工作流「另存为 Team」**,作为一个可复用节点(执行时跑成嵌套子运行)。
- **Workflow**:输入 / Agent / Team / 条件 / 输出五类节点 + 连线;自动保存。
- **原生 agent 节点**:agent / team 节点默认作为真正的 DSH agent 运行(独立会话、可调工具、按权限预设约束),可切换为纯模型调用。
- **交互边(⇄)**:把多个 agent 连成评审团,按轮次互相看意见,可指定裁决者给出结论。
- **消息边(✉)**:单向转交——源节点完成后把整段输出交给目标节点,或由源节点用
  `<nightraid:send to="…">…</nightraid:send>` 自己决定发什么、发给谁。
- **重试回边(↻)**:条件成立时把上游目标节点及其下游回滚重跑(有轮数上限),用于"裁决不通过就重来"。
- **传递上下文**:数据连线可勾选"向下一节点传递上下文",把该线的值同时追加到目标的 context 输入。

**端口类型**

`文本 / JSON / 数值 / 数组 / 上下文 / 图片 / 文件 / 目录 / 任意`
(Agent 与 Team 的输出端口只有 文本 / JSON / 数值 / 数组 / 任意 —— 模型只能产出文本)

- 图片:模型支持图片输入时以附件发送,否则降级为路径说明;
- 文件:文本类内联进提示词,二进制只给元信息;
- 目录:递归清单(上限 200 文件 / 6 层)并内联文本内容;
- 数值:输入转数字、模型回复解析成数值,供数值条件比较;
- 数组:每行一个元素或 JSON 数组。

**连线**

- **连线**:端口拖拽接线,类型不匹配会被拒绝;**同一输入端口可接多条线**,分支汇合时只取条件命中的那条;
- **条件触发**:包含 / 不包含 / 等于 / 不等于 / 正则 / JSON 字段 / 数值比较(>, ≥, <, ≤, =, ≠, 区间);
  不满足的分支标记「已跳过」,不产生模型调用;
- **按元素拆分**:数组按元素、目录按文件,把下游节点逐个执行一次,结果汇总为数组;
- 图不允许成环。

**运行**

- 拓扑调度、并发上限、单次调用超时、随时取消;
- 节点状态、耗时、token 用量、日志、失败原因;
- **节点会话**:每个真实模型调用都保存系统提示词、输入、输出、推理、用量,可点节点查看;
- **输出落盘**:输出节点可指定目录,文本 → `.md`、JSON/数组 → `.json`、数值 → `.txt`、图片/文件 → 复制;
  支持"每次运行一个子目录"或"固定文件名"。

**示例库**

面板里的「示例库」为每个功能准备了一个可运行案例(基础链路、条件分支、分支合并、目录拆分、图片输入、
Team、工作流复用为 Team、消息转交、评审团、输出落盘),一键生成且幂等;生成的 agent / team 默认归入「演示」文件夹。

**让 agent 自己建图**

插件注册了工具 `nightraid_orchestrator`,与画布共用同一套操作,支持
`list / get / create / update / delete / duplicate / validate / run / status / cancel / models / export_team / examples / create_example`。

**在聊天框里直接运行**

聊天框下方、权限选项旁边有一个「编排器」下拉(默认为关):选一个工作流、填输入、点运行,
结果就会作为一条 assistant 消息出现在对话里。

**给 agent 的临时模式**

工具新增 `action=sandbox`:一次传入内联的 agents / teams / workflow,运行后**自动删除**全部定义
(和运行记录),不会在定义库或画布里留下痕迹。

**在会话里直接运行**

对话输入框里用 `/orchestrator <工作流> <内容>`(别名 `/nightraid`、`/nr`),内容会作为该工作流的输入;
`/orchestrator list` 列出可用工作流。命令等待运行结束后把结果贴回对话。

## 目录

```
nightraid/
├─ plugin/                 DSH 插件 @local/nightraid-orchestrator(可安装)
│  ├─ index.js             Host 半:装配 store / engine / api / tools
│  ├─ client.js            浏览器半:画布、节点、检查器、运行面板
│  ├─ lib/                 校验、图算法、存储、执行引擎、HTTP API、agent 工具
│  ├─ locale/              中英文显示元数据
│  └─ docs/DETAIL.md       插件详情页(功能、用法、限制)
├─ docs/
│  ├─ lessons-from-artex.md   从 ARTEX 提炼的设计思想(设计参考,非已实现)
│  ├─ dsh-plugin-notes.md     DSH 插件机制调研
│  ├─ orchestrator-design.md  编排插件设计(数据模型 / 执行语义 / 界面)
│  └─ design.md               Nightraid 自身架构(演进中)
├─ tools/                  本地验证脚本(API 测试、jsdom UI 冒烟、asar 读取)
└─ ../ComfyUI、../ComfyUI_frontend  ComfyUI 参考实现(仅本地参考,不在本仓库内)
```

## 安装

侧边栏「插件」页 → 添加插件 → 选择本地目录 `nightraid/plugin`;
或让会话里的 agent 执行 `plugin_manager` 的 `install_bundle`,目标填该目录绝对路径。

安装后,**侧边栏面板列表**(与「插件」「自动化任务」并列)多一个「编排器」图标
(英文界面显示为 *Orchestrator*),点开即进入编排器主面板;切回对话图标即可离开。
编辑器界面文案目前是中文。

## 数据

默认写在当前 profile 目录下的 `.nightraid/`(检查器底部会显示实际路径):

```
agents/  teams/  workflows/  runs/  uploads/
```

一类定义一个 JSON 文件,工作流可以直接提交进仓库共享;运行记录含每个节点的输出与会话。
可在插件配置里用 `dataDir` 改到别处。

## 技术栈

- 插件两侧都是 JavaScript(ESM + 无 JSX 的 React),**无构建步骤**;
- Host 通过 DSH 的 `llm`、`agentDefaultModel`、`attachments`、`webServer`、`tools` 服务工作;
- 存储为文件型 JSON,无数据库依赖。

## 已知限制

- 节点不调用工具(bash/http 等);需要工具的任务仍由主会话 agent 完成;
- 不支持循环控制流、图内嵌套子图(用 team 组合);
- 不做多人协同编辑;
- 运行状态在进程内存 + 文件里,进程重启后正在跑的运行为"已中断"。

## 文档

- [插件使用说明](plugin/docs/DETAIL.md)
- [编排插件设计](docs/orchestrator-design.md)
- [从 ARTEX 提炼的设计思想](docs/lessons-from-artex.md)(设计参考)
- [DSH 插件机制调研](docs/dsh-plugin-notes.md)
- [Nightraid 架构设计](docs/design.md)(演进中)