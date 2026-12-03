# @local/nightriad-orchestrator

A DSH bundle that adds a ComfyUI-style graph canvas for agent orchestration.

- **Host half** (`index.js` + `lib/`) — stores agent / team / workflow definitions as JSON,
  validates graphs, runs them against `ctx.llm`, and exposes one HTTP route
  (`/nightriad/api`) plus one agent tool (`nightriad_orchestrator`).
- **Client half** (`client.js`) — registers a main panel (`main: nightriad`) and its icon in
  the sidebar panel list, beside Plugins and Automation tasks. The panel holds the canvas,
  inspector, palette, and run panel.

Everything the canvas changes goes through the same `lib/ops.js` methods the tool calls.

## Install

```text
Settings → Plugins → Add plugin → this directory
```

or, from an agent session:

```text
plugin_manager { action: "install_bundle", target: "<absolute path to this directory>" }
```

## Data

Definitions and runs live outside the package, under the profile's `nightriad` directory
(default `$DSH_HOME/nightriad`, shown in the inspector footer). Every definition is one JSON
file, so workflows can be committed and shared.

## Documents

- [docs/DETAIL.md](docs/DETAIL.md) — features, usage, and limitations (also the plugin page).

## Local checks

The repository keeps its verification scripts in `../tools`:

```text
node ../tools/api-test.mjs          # graph semantics, conditions, teams, cycles
node ../tools/ui-harness/test-client.mjs   # jsdom smoke test of the client bundle
```