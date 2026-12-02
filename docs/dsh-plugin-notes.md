# DSH 插件机制调研笔记

> 依据:本机 DSH 0.2.2-rc.1 运行时(asar 归档)与 `~/.dsh/profiles/desktop/` 实际配置。
> 目的:确定 Nightriad 作为 DSH 插件可行的形态与边界。

## 1. 运行时构成

DSH 是 **Cordis 插件框架**上的多包系统:`@deepseek-ai/dsh-*` 共 330+ 包,每包即一个插件。
桌面版把全部 JS 打进 Electron 的 `app.asar`(源码路径 `\dsh\node_modules\@deepseek-ai\...`)。

用户 profile 位于 `C:\Users\<user>\.dsh\profiles\<name>\`:

| 文件 | 作用 |
|---|---|
| `package.json` | `dsh.profile.bundles` 列出启用的 bundle(本机:`dsh-base`、`dsh-web-app`) |
| `cordis.yml` | profile 根配置,通常为空数组;真正的树由各 bundle 的 patch 组合 |
| `cordis.patch.yml` | 用户补丁层:按 `id` 覆盖配置/禁用/插入插件(本机在此配置了 bailian provider 与模型列表) |

## 2. 插件包的最小形态

以官方 `dsh-tool-present` 为例(`lib/index.js`):

```js
import z from "@deepseek-ai/schemastery";
import { defineTool } from "@deepseek-ai/dsh-tools";

export const name = "tool-present";                 // loader 身份
export const Config = z.object({ maxFiles: z.number().default(8) }); // schemastery 配置
export const inject = ["tools", "fs", "agents", "workingDirectory"]; // 依赖的服务

export function apply(ctx, config) {
  ctx.tools.register(defineTool({
    name: "present",
    description: "...",
    parameters: { files: { type: "array", required: true, items: {...} } },
    output: { schema: {...}, render: (args, value) => [{ type: "text", text: "..." }] },
    async execute(args, exec) { /* exec.agent / exec.signal / exec.callId */ },
  }));
  ctx.on("tools/result", (exec, result) => { /* 事件钩子 */ });
}
```

要点:
- 插件是 **ESM JS**,导出 `name` / `Config` / `inject` / `apply`(或 default 导出 Service 类)。
- `ctx.tools.register(defineTool(...))` 注册工具;`parameters` 是简化 JSON-Schema(带 `required` 标志)。
- 工具可获得 `exec.agent`(会话)、`exec.signal`(取消)、`exec.callId`。
- `ctx.on("tools/result", ...)` 等事件可做后处理(如记录交付物)。
- 服务通过 `inject` 声明,`ctx.<service>` 访问(`tools`/`fs`/`agents`/`llm`/`skills`/`workingDirectory`...)。
- 配置用 `@deepseek-ai/schemastery` 定义,运行时校验。

## 3. bundle 与安装

`dsh-experimental-ralph-bundle` 展示了 bundle 形态:package.json 里

```json
"dsh": { "bundle": { "patch": "./cordis.patch.yml", "listedByDefault": false } },
"dependencies": { "@deepseek-ai/dsh-tool-ralph": "..." }
```

`cordis.patch.yml` 声明如何把插件插入 cordis 树:

```yaml
- insert:
    - id: optional-ralph
      name: cordis:group
      group: true
      config:
        - id: tool-ralph
          name: '@deepseek-ai/dsh-tool-ralph'
          config: { subagentProvider: spawn, maxRounds: 64 }
```

安装有三个入口(都作用于**当前 profile**):
1. **插件管理器**(Web UI「设置 → 插件」/ 会话内的 plugin_manager 工具):`list_bundles` → `install_bundle`(官方目录项或 npm/git 安装源);`set_plugin` 启用/禁用。
2. 手工:npm 包装进 profile 依赖 + 写 `dsh.profile.bundles` + 提供 patch 文件。
3. 直接改 `cordis.patch.yml` 插入条目(适合本地开发,`!!js` 表达式可用)。

## 4. 对 Nightriad 的约束与选项

**硬约束**:插件的入口必须是 JS(ESM),由 Cordis loader 加载。Rust 不能直接被 loader 加载。

因此 Rust 核心与 DSH 插件之间有四种结合方式:

| 方式 | 机制 | 优点 | 代价 |
|---|---|---|---|
| **A. JS 薄插件 + Rust 子进程**(推荐) | 插件 `apply()` 内用 `child_process` 启动 Rust 二进制,JSON-RPC/JSON-lines over stdio | 工具原生注册、走 DSH 审批/沙箱;Rust 可独立 CLI 调试;语言边界清晰 | 需维护 IPC 协议与二进制分发 |
| B. Rust 作 MCP server | Rust 实现 stdio MCP;DSH 侧配 `dsh-mcp-client` 连接 | 完全解耦,可复用于其他 MCP 客户端 | 工具名带 `mcp__` 前缀;拿不到 `ctx.agents`/session 等宿主能力 |
| C. napi-rs 原生模块 | Rust 编译为 `.node`,JS 插件直接 import | 零 IPC 开销、可同步调用 | 构建链复杂(每平台/每 Node ABI 一份)、调试难 |
| D. Rust 全栈 + 自建引擎 | 插件只做启动器,内部自跑 planner/worker + LLM | 最接近 ARTEX 原味 | 重复实现 DSH 已有能力(agent loop/session/审批) |

**关键判断**:DSH 已经提供 agent loop、subagent、session、工具审批、沙箱、skill、workflow。
ARTEX 的"planner/worker 事件循环"在 DSH 里可以直接落到 **subagent + workflow + 工具**上,
不必在 Rust 里再造一套;Rust 应专注 DSH 做不动或做不好的部分(高性能探测、二进制解析、
证据采集与哈希、双图状态库、确定性调度)。

## 5. 待确认的设计分叉

1. Nightriad 是"能力型"(DSH 当大脑,Nightriad 给工具/状态/证据/技能)还是"引擎型"(自带 planner/worker)?
2. Rust 接入用 A(子进程)还是 B(MCP)?
3. 目标对象:二进制、源码、还是两者;MVP 先做哪个?