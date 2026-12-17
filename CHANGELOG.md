# Changelog

All `@freesail`, `@freesail-community` and `freesail` packages share one version. Until 1.0.0, a release that can break an app raises the middle number (0.9 to 0.10); anything else raises the last one.

## 0.10.0 (December 2026)

0.10.0 follows 0.9.5 (0.9.6 was never published). It is the first release for VR and AR headsets, and adds drag and drop, windows and timers.

A project on `^0.9.5` does not move to it by itself. Update every Freesail package together, and read the breaking changes first.

### Breaking changes

**Gateway**

- **`--webhook-url` and the `webhookUrl` setting are removed.** Agents get the user's actions through MCP. The gateway ignores flags and settings it doesn't know, so an old configuration starts without an error and simply forwards nothing.
- **`POST /send` is removed.** Send UI with the MCP tools (`create_surface`, `update_components` and so on). Take any `/send` entry out of your proxy settings.
- **`POST /message` without an `X-Freesail-Session` header** is answered with 400 when several sessions have a surface of that name. Freesail's own clients always send the header.
- **`SessionManager` keeps surfaces by session.** `getCatalogForSurface` and `removeSurface` take the session id first; `getSessionBySurface` and `sendToSurface` are removed.

**Gateway and agent runtime**

- **zod 4 replaces zod 3**, which has no fix for a security advisory. If your agent uses the zod schemas the runtime makes, move it to zod 4.

**Core, React and Lit**

- **Orphan components are removed instead of reported.** Components that stay unreachable from a surface's root for two checks, 30 seconds apart, are taken out. The `orphanComponents` event of `SurfaceManager` and the `orphan_components_reminder` action are gone.

### Fixed

- Two browser sessions can each have a surface of the same name. Before, the second took over the first's: updates were checked against the wrong catalog, and failed once either page closed its surface.
- The agent runtime reconnects after a network drop or a gateway restart. Before, it could stay disconnected without saying so.

### Added

**Headsets**

- `@freesail/iwsdk`: renders agent-composed surfaces in VR and AR with Meta's Immersive Web SDK.
- `@freesail/xr`: the parts of a headset renderer that don't depend on a platform, such as placement, comfort, permissions and the spatial model.
- `@freesail/xr-catalog-iwsdk` and `@freesail-community/weather-xr-catalog-iwsdk`: components for headsets.
- `@freesail/assistant-iwsdk`: ready-made assistants to talk to.
- Gateway tools `get_spatial_model` and `get_photo`, which return only what the user allows, and a `spatial` block on `create_surface`.

**Voice and settings**

- `@freesail/voice`: one conversation for typed and spoken turns, using the browser's own speech unless you plug in something else.
- `@freesail/settings`: a settings menu as plain data, and a gate for the permissions an app needs.

**React and Lit**

- Windows for the agent's surfaces, with minimize, delete and a recycle bin: set `windowed` on the provider.
- Drag and drop by mouse, touch or keyboard. The standard catalogs gain `Slot`, `moveScope` and `action` on `Card`, and the functions `moveComponent` and `sum`.
- Surfaces that come back when a conversation is resumed, and one live tab per conversation (`threadSupport`).
- `onSessionInvalidated` on the provider, called when the gateway has replaced the session.

**Agents**

- Timers: `set_timer`, `list_timers` and `cancel_timer`. They are kept in the gateway's memory unless you plug in a store.
- `invoke_catalog_function` runs a catalog's function in the client, and `update_surface` hides, shows or places a surface.
- The system prompt fits the kind of client, page or headset: pass `sessionId` to the `a2ui_system` prompt.
- Agent runtime: `SessionEvents`, `TurnQueue`, `NoteBuffer` and `ChatMirror` for the agent's loop; `gatewayTools` and `AgentTool` for its tools; `health()`; and skills from `@freesail/agent-runtime/skills`.

**Gateway**

- `--log-split` writes a busy part of the log to its own file.
- Hooks for identity, conversation grants and a timer store (`GatewayHooks`).
