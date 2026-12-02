# Nightriad

**LLM 驱动的自主漏洞挖掘工具**(设计中),以及它的第一个可运行部件:**图式 Agent 编排插件**。

Nightriad 参考 [ARTEX](https://github.com/BaaRai/ARTEX) 的核心思想——双图架构、事件驱动的
planner/worker 引擎、证据优先的验收门槛、分层安全控制——实现一个面向漏洞挖掘的
多智能体工具。

> 名称由来:night raid(夜间突袭)+ triad(三位一体:planner / worker / evidence)。

## 当前状态

- ✅ **`plugin/` — Nightriad 编排器**:一个可安装的 DSH 插件。ComfyUI 风格画布上拖拽连线,
  定义 agent(提示词 / goal / 输入输出)、team(多 agent 组合)、workflow(节点图 + 条件调用),
  保存后由宿主直接执行,并保留每次运行的节点输出与日志。
- 🚧 漏洞挖掘引擎本身仍在设计中,见 `docs/design.md`。

## 目录

```
nightriad/
├─ plugin/                 DSH 插件 @local/nightriad-orchestrator
│  ├─ index.js             Host 半:装配 store / engine / api / tools
│  ├─ client.js            浏览器半:画布、节点、检查器、运行面板
│  ├─ lib/                 模型校验、图算法、存储、执行引擎、HTTP API、agent 工具
│  ├─ locale/              中英文显示元数据
│  └─ docs/DETAIL.md       插件详情页(功能、用法、限制)
├─ docs/
│  ├─ lessons-from-artex.md   从 ARTEX 提炼的设计思想
│  ├─ dsh-plugin-notes.md     DSH 插件机制调研
│  ├─ orchestrator-design.md  编排插件设计(数据模型 / 执行语义 / 界面)
│  └─ design.md               Nightriad 自身架构(演进中)
├─ tools/                  本地验证脚本(asar 读取、API 测试、jsdom UI 冒烟)
└─ ComfyUI 参考实现位于同级目录 ../ComfyUI
```

## 安装编排插件

在 DSH 的设置 → 插件 → 添加插件,选择本地目录 `nightriad/plugin`;
或让会话里的 agent 执行 `plugin_manager` 的 `install_bundle`,目标填该目录的绝对路径。

安装后在侧边栏底部(设置按钮旁)出现「编排器」入口。

## 定位

- **目标**:给定一个攻击范围(scope),自主完成"侦察 → 漏洞探测 → 验证 PoC"的闭环,
  每个发现都绑定可回放的证据。
- **形态**:DSH 插件(画布 + 宿主执行),后续可外接探测工具。
- **技术栈**:JavaScript(插件两侧)、JSON 文件存储;引擎通过 DSH 的 `llm` / 模型选择服务调用模型。

## 文档

- [从 ARTEX 提炼的设计思想](docs/lessons-from-artex.md)
- [DSH 插件机制调研](docs/dsh-plugin-notes.md)
- [编排插件设计](docs/orchestrator-design.md)
- [插件使用说明](plugin/docs/DETAIL.md)
- [Nightriad 架构设计](docs/design.md)