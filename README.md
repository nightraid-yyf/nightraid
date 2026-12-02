# Nightriad

**LLM 驱动的自主漏洞挖掘工具**(设计中)。

Nightriad 参考 [ARTEX](https://github.com/BaaRai/ARTEX) 的核心思想——双图架构、事件驱动的
planner/worker 引擎、证据优先的验收门槛、分层安全控制——实现一个面向漏洞挖掘的
多智能体工具。

> 名称由来:night raid(夜间突袭)+ triad(三位一体:planner / worker / evidence)。

## 当前状态

🚧 设计阶段。方案逐步讨论中,详见:

- [docs/lessons-from-artex.md](docs/lessons-from-artex.md) — 从 ARTEX 提炼的设计思想与借鉴清单
- [docs/design.md](docs/design.md) — Nightriad 自身架构设计(随讨论演进)

## 定位

- **目标**:给定一个攻击范围(scope),自主完成"侦察 → 漏洞探测 → 验证 PoC"的闭环,
  每个发现都绑定可回放的证据。
- **形态**:待定(核心引擎 / CLI / 服务 + UI)。
- **技术栈**:待定(Go / Python / TypeScript)。
