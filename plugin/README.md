# @local/nightraid-orchestrator

A DSH bundle that adds a ComfyUI-style graph canvas for defining and running agent
orchestration: **agent**, **team**, and **workflow** nodes wired by typed ports, with
conditional edges and per-element fan-out.

## What it actually does

**Definitions**

- Agent — goal, systemPrompt, extra instructions, input/output ports, text/JSON output
  format, optional per-agent model override.
- Team — agents combined with `sequential` / `parallel` / `supervisor` / `debate`, a lead,
  rounds, and a synthesis mode. A saved workflow can also be exported as a team
  (**另存为 Team**): that team runs the graph as a nested run with its own record.
- Workflow — `input` / `agent` / `team` / `condition` / `output` nodes plus edges; autosaved.
- Interaction edges (⇄) — link agent nodes into a council: each round every member sees the
  others' previous answers, and an optional judge delivers the verdict.
- Message edges (✉) — a one-way hand-over between nodes. The receiver waits for the sender and
  gets its output as a message, or the sender emits
  `<nightraid:send to="node">…</nightraid:send>` blocks to decide what to pass and where.

**Ports** — `text`, `json`, `number`, `list`, `context`, `image`, `file`, `dir`, `any`
(agent and team *outputs* are `text` / `json` / `number` / `list` / `any`).

- Images ride as host attachments when the model accepts image input, else a described path.
- Text files are inlined; binary files stay a described path.
- A directory becomes a bounded manifest plus inlined text files.
- Numbers are coerced on input and parsed from replies so numeric conditions are stable.
- Lists come from a JSON array, one item per line, or a JSON reply.

**Edges**

- Typed wiring, one edge per input port, cycles refused.
- Conditions: contains / not-contains / equals / not-equals / regex / JSON path / numeric
  comparison (`>`, `>=`, `<`, `<=`, `=`, `!=`, between). An unmet branch is skipped without
  a model call.
- Fork: an array forks per element, a directory forks per file. The downstream node runs once
  per element and its outputs are aggregated back into arrays.

**Runs** — topological scheduling, bounded concurrency, timeouts, cancellation, per-node
status/usage/log, and a full transcript (system prompt, input, output, reasoning, usage) for
every model call. Output nodes can write artifacts to a chosen directory
(`.md` / `.json` / `.txt` / copied media), either into a per-run folder or with fixed names.

**Command** — `/orchestrator <workflow> <text>` (alias `/nightraid`) runs a saved workflow from
the conversation and treats the composer text as its input; `/orchestrator list` lists them.

**Tool** — `nightraid_orchestrator` exposes `state`, `list`, `get`, `create`, `update`,
`delete`, `duplicate`, `validate`, `run`, `status`, `cancel`, `models`, `export_team`
over the same operations the canvas uses.

## Halves

- **Host** (`index.js` + `lib/`) — JSON definitions, graph validation, the executor, one HTTP
  route (`/nightraid/api`), uploads/media serving, and the agent tool.
- **Client** (`client.js`) — a main panel (`main: nightraid`) plus its icon in the sidebar
  panel list, beside Plugins and Automation tasks. The panel holds the canvas, palette,
  inspector, and run bar.

Every operation goes through `lib/ops.js`, so the UI and the tool cannot drift.

## Install

```text
sidebar → Plugins → Add plugin → this directory
```

or from an agent session:

```text
plugin_manager { action: "install_bundle", target: "<absolute path to this directory>" }
```

Then open the **编排器** panel (*Orchestrator* on an English page) from the sidebar panel
list. The editor UI text itself is currently Chinese.

## Data

Definitions, runs and uploads live outside the package, in `<profile>/.nightraid/`
(`agents/`, `teams/`, `workflows/`, `runs/`, `uploads/`); the inspector footer shows the exact
path. Override it with the `dataDir` config on the plugin row. One JSON file per definition,
so workflows can be committed and shared.

## Documents

- [docs/DETAIL.md](docs/DETAIL.md) — usage, behaviour and limits (also the plugin page).

## Local checks

Verification scripts live in `../tools`:

```text
node ../tools/api-test.mjs http://127.0.0.1:<port>   # graph, ports, conditions, forks, artifacts
node ../tools/ui-harness/test-client.mjs             # jsdom smoke test of the client bundle
```

The API test defaults to port 60652; pass the port the running Harness serves.

## Limits

- Nodes are prompt-driven model calls; they do not call tools.
- No loop control flow and no nested subgraphs (use a team).
- No collaborative editing.
- A run whose process died is reported as interrupted rather than resumed.