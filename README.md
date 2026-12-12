# Freesail

**An agentic UI SDK.** An AI agent builds the interface the user needs, from catalogs of components you control, on the web and on XR headsets.

The agent never writes HTML, JSX or 3D scenes. It composes *surfaces* from a catalog's components, using the **A2UI protocol** (v0.9); the **gateway** validates every message against the catalog and streams it to the client; a **renderer** draws it. Because the catalog's schema is the contract, the same agent can drive a React page, a Lit page or a headset.

## How it works

- **Agent:** decides what to show. It reaches the gateway over MCP (tools such as `create_surface` and `update_components`), and hears what the user does as actions. Build it with any model and framework; `@freesail/agent-runtime` does the session handling for you.
- **Gateway:** a Node.js bridge. MCP for the agent; HTTP and Server-Sent Events for the client. It validates against the catalog's schema, keeps each session's surfaces in step, and gives the agent a system prompt for the kind of client it is talking to (a page or a headset).
- **Renderer:** draws the surfaces and sends back what the user does: `@freesail/react`, `@freesail/lit`, or Freesail XR (`@freesail/xr` with `@freesail/iwsdk`) for headsets.

## Packages

**Core**

| Package | What it is |
|---------|-------------|
| `@freesail/core` | The A2UI protocol, the surface manager, the transport, catalog functions, moves between slots, and the window shelf (minimize, recycle bin), shared by every renderer |
| `@freesail/gateway` | The MCP bridge between agents and clients |
| `@freesail/agent-runtime` | Building agents: claiming sessions, one agent per session, the gateway's tools, and helpers for turns, events and the chat |
| `freesail` | The command line (`freesail run gateway`, `freesail new catalog`, …); re-exports core and the React and Lit renderers |
| `@freesail/voice` | Voice for a conversation: typed and spoken turns, with pluggable speech input and output (the browser's own by default) |
| `@freesail/settings` | One settings menu for the browser (permissions, what the agent may sense, preferences, the account, the app's own items) and one gate for what an app requires before a session starts |
| `@freesail/logger` | Structured logging |

**Renderers**

| Package | What it is |
|---------|-------------|
| `@freesail/react` | React: `<FreesailProvider>`, `<FreesailSurface>` and hooks; surfaces in windows, drag and drop between slots |
| `@freesail/lit` | Lit and Web Components: `<freesail-provider>`, `<freesail-surface>` and reactive controllers; the same features |
| `@freesail/xr` | Freesail XR's engine: placement, comfort and sizing in the room, the environment the agent sees, gestures to actions. Platform-neutral TypeScript, with no three.js |
| `@freesail/iwsdk` | Freesail XR for Meta's Immersive Web SDK (IWSDK): draws surfaces in the headset and reads the hands, the room and the device |
| `@freesail/assistant-iwsdk` | Ready-made assistant parts for the headset: a desk microphone, a conversation board, captions |

**Catalogs**

| Package | What it is |
|---------|-------------|
| `@freesail/standard-catalog` | The standard components for React: layout, text, images, inputs, lists, cards, slots, charts and more |
| `@freesail/standard-catalog-lit` | The same catalog for Lit (same `catalogId` and schema) |
| `@freesail/chat-catalog` | A chat for React |
| `@freesail/xr-catalog-iwsdk` | Components for the headset: panels built with Meta's Horizon Kit (cards, buttons, toggles, sliders, dialogs) and solid things to handle (pieces, slots, sockets, push buttons, switches, dials) |
| `@freesail-community/weather-catalog`, `weather-xr-catalog-iwsdk` | A community weather catalog, for the page and the headset |

`freesail new catalog` scaffolds a catalog for React (`--framework react`, the default) or Lit (`--framework lit`). A catalog package is written for one framework, but its schema, what the agent sees, is not: register the same `catalogId` on both sides and one agent drives either.

## Freesail XR

Freesail XR puts the agent's surfaces in the room: on a table, a wall, a window or in front of the user, in a virtual room or the user's own (passthrough).

- **The agent decides what; the headset decides where and how.** A surface's `spatial` block names only an anchor (`table`, `wall`, `user`, a target the headset reports, or beside another surface), whether it is the main one there, and, when the user asks, an orientation. Never positions, sizes or rotations: placement, layout, sizing and comfort are the headset's, every frame.
- **The room, as the user allows.** The agent can ask for a snapshot of the room and the user's gaze (`get_spatial_model`) or a photo (`get_photo`), only as far as the user's permissions let it, described in words and distances relative to the user. Continuous tracking never leaves the headset; the gateway stores nothing about the room.
- **Hands first.** Pinch, poke, grab, ray and gaze with pinch; every component works near and far. A surface moves by its grab bar; what a pinch on it does is a pluggable `SurfaceHandler` (a plain carry by default).

The IWSDK renderer targets Meta Quest headsets in the browser. Freesail is not affiliated with or endorsed by Meta; IWSDK and Horizon are Meta's.

## Try it

```sh
cp example/agent/.env.example example/agent/.env   # add your model provider's key (Claude by default)
example/run-all.sh                                  # the gateway, the agent and the React app: http://localhost:5173
UI_APP=lit-app example/run-all.sh                   # the Lit app instead: http://localhost:5174
```

Ask the agent for a to-do list, a form, or a week's plan with tasks to drag between days. The examples are in [`example/`](example/README.md).

## Key concepts

- **Catalog:** a JSON schema of the components and functions an agent may use on a surface. The agent can only use what the catalog declares, so agent and UI never drift apart.
- **Surface:** a named piece of UI in a client session. The agent creates it, gives it components, and updates its data model; several can be open at once. Surfaces whose ids start with `__` are the app's own.
- **Session:** one connection between a client and the gateway. A dropped connection is held for a grace period and resumed on reconnect. A client can also continue a *thread*, one conversation across sessions: a browser keeps one with `storedThreadId`, and the surfaces it left come back on the next visit.
- **Catalog functions:** small functions a catalog declares, run on the client, by the renderer or, where allowed, by the agent (`invoke_catalog_function`), such as moving a card from one slot to another.

### A2UI messages

| Gateway → client (SSE) | |
|---------|-------------|
| `createSurface` | Open a surface with a catalog (and, on a headset, where it goes) |
| `updateComponents` | Send or update a surface's components |
| `updateDataModel` | Update a surface's data |
| `updateSurface` | Move a surface to another anchor, or minimize it |
| `deleteSurface` | Close a surface |
| `getDataModel`, `getComponentTree` | Ask the client for a surface's data or components |
| `getSpatialModel` | Ask a headset for a snapshot of the room |
| `invokeFunction` | Ask the client to run a catalog function |

| Client → gateway (HTTP POST) | |
|---------|-------------|
| `action` | Something the user did (on a headset, with the environment: the device and what is in the room) |
| `error` | A validation or runtime error |

### MCP tools

| Tool | |
|------|-------------|
| `create_surface`, `update_components`, `update_data_model`, `update_surface`, `delete_surface` | Build and change surfaces |
| `get_data_model`, `get_component_tree` | Read what the client holds |
| `invoke_catalog_function` | Run a catalog function the agent may call |
| `get_spatial_model`, `get_photo` | A snapshot of the room, or a photo, from a headset (as far as the user allows) |
| `get_catalogs`, `get_component_details`, `get_function_details` | What a session's catalogs offer |
| `list_sessions`, `claim_session`, `release_session` | Find and claim client sessions |
| `get_pending_actions`, `get_all_pending_actions` | Collect what users did |

The gateway also serves its system prompt for a session (the `a2ui_system` prompt).

## Freesail Pro

For teams that need more, [Thendral AI](https://www.thendral.ai) offers **Freesail Pro**: sign-in with passkeys, conversations kept across sessions and devices, an entity store, a voice relay for spoken conversation, calendar sync, and more ways to handle surfaces on headsets. Pro plugs into interfaces that are part of open Freesail; everything here works without it. Contact [support@thendral.ai](mailto:support@thendral.ai).

## Documentation

[www.freesail.ai](https://www.freesail.ai)

## License

MIT. Copyright (c) 2026 Thendral AI Ltd. For support, contact [Thendral AI](mailto:support@thendral.ai).
