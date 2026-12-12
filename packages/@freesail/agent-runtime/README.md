# @freesail/agent-runtime

The agent runtime connects your AI agent to the Freesail gateway. It handles session lifecycle, action routing, in-flight tracking, and shared MCP resource caching — so your agent only needs to implement business logic.

## Installation

```bash
npm install @freesail/agent-runtime
```

## Core concepts

| Concept                    | Description                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------------- |
| **Session**                | One browser tab / connected client. The runtime creates a fresh agent instance per session.                   |
| **`FreesailAgent`**        | Interface your agent class implements. All methods are optional.                                              |
| **`FreesailSessionClient`**| Typed wrapper for all gateway operations (surfaces, data model, catalogs). Passed to your `AgentFactory` — no raw MCP client needed. |
| **`AgentFactory`**         | A function `(sessionId, session: FreesailSessionClient) => FreesailAgent` the runtime calls when a new session connects. |
| **`FreesailAgentRuntime`** | The runtime itself. You create one per process, give it the factory and `gatewayUrl`, and call `.start()`. Caches the system prompt and tool definitions internally — fetched once and shared across all sessions. |

The runtime manages all MCP connections internally — one coordinator client for session discovery and one dedicated client per claimed session. Your code never touches `@modelcontextprotocol/sdk` directly unless you need to connect to other MCP servers for unrelated purposes.

The runtime uses **MCP resource subscriptions** for session and action delivery with a fallback poll on every `resources/list_changed` notification — so per-session actions are never permanently lost if an SSE connection drops after idle.

---

## Quick start

### 1. Implement `FreesailAgent`

```typescript
import type { FreesailAgent, FreesailSessionClient, SessionNotification } from "@freesail/agent-runtime";

class MyAgent implements FreesailAgent {
  private sessionId: string;
  private session: FreesailSessionClient;

  constructor(sessionId: string, session: FreesailSessionClient) {
    this.sessionId = sessionId;
    this.session = session;
  }

  async onSessionConnected(sessionId: string) {
    console.log(`Session ${sessionId} connected`);
  }

  async onSessionDisconnected(sessionId: string) {
    console.log(`Session ${sessionId} disconnected — cleaning up`);
  }

  async onSessionNotification(notification: SessionNotification) {
    if (notification.type === 'error') {
      console.error(`Client error on surface "${notification.event.surfaceId}": ${notification.event.message}`);
      return;
    }
    const { event } = notification;
    console.log(`Action "${event.name}" from surface "${event.surfaceId}"`);
    // Call your LLM, update the UI, etc.
    // Use this.session.updateDataModel(...), this.session.createSurface(...), etc.
  }
}
```

All three methods are **optional** — implement only what your agent needs.

### 2. Create the runtime

```typescript
import { FreesailAgentRuntime } from "@freesail/agent-runtime";

const runtime = new FreesailAgentRuntime({
  gatewayUrl: "http://localhost:3000/mcp",
  clientInfo: { name: "my-agent", version: "1.0.0" }, // optional
  agentFactory: (sessionId, session) => new MyAgent(sessionId, session),
});

await runtime.start();

// On shutdown:
// await runtime.stop();
```

---

## API reference

### `FreesailAgent`

```typescript
interface FreesailAgent {
  onSessionConnected?(sessionId: string): Promise<void>;
  onSessionDisconnected?(sessionId: string): Promise<void>;
  onSessionNotification?(notification: SessionNotification): Promise<void>;
}
```

| Method                    | When called                                                          | Notes                                                                                        |
| ------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `onSessionConnected`      | A new client tab connects                                            | Good place to send a welcome message, initialise in-memory state                             |
| `onSessionDisconnected`   | The client tab closes                                                | Called **after** all in-flight notification promises settle (drain guarantee)                |
| `onSessionNotification`   | Any UI action or client-side error arrives                           | **If not implemented, the queue is NOT drained** — messages stay in the gateway queue        |

### `SessionNotification`

The discriminated union passed to `onSessionNotification`:

```typescript
type SessionNotification =
  | { type: 'action'; event: ActionEvent }
  | { type: 'error'; event: ClientErrorEvent };

interface ActionEvent {
  name: string;                          // action name, e.g. "submit_form", "usr_msg"
  surfaceId: string;                     // which UI surface triggered it
  sourceComponentId: string;             // which component within the surface
  context: Record<string, unknown>;      // action-specific payload from the client
  clientDataModel?: Record<string, unknown>; // full UI data model snapshot (if sent)
}

interface ClientErrorEvent {
  code: string;    // e.g. "CLIENT_SIDE_VALIDATION_FAILURE"
  message: string;
  surfaceId: string;
  path?: string;   // the component path that failed validation, if applicable
}
```

> **Queue drain behaviour**: The runtime only calls `readResource` on the session queue if `onSessionNotification` is implemented. If it is not, the queue stays intact and the gateway will block write tools (`create_surface`, `update_components`, etc.) until the agent explicitly calls `get_pending_actions`.

### `FreesailSessionClient`

The typed session wrapper passed to `AgentFactory`. Covers all gateway operations so framework-specific code never needs to import `@modelcontextprotocol/sdk`.

```typescript
interface FreesailSessionClient {
  readonly sessionId: string;

  // Surface management
  createSurface(params: { surfaceId: string; catalogId: string; sendDataModel?: boolean }): Promise<unknown>;
  updateComponents(surfaceId: string, components: unknown[]): Promise<void>;
  deleteSurface(surfaceId: string): Promise<void>;

  // Data model
  updateDataModel(surfaceId: string, path?: string, value?: unknown): Promise<void>;
  getDataModel(surfaceId: string): Promise<unknown>;

  // Introspection
  getComponentTree(surfaceId: string): Promise<unknown>;
  getPendingActions(): Promise<unknown[]>;
  listSessions(): Promise<unknown[]>;

  // Catalog helpers
  getCatalogs(): Promise<unknown[]>;
  getComponentDetails(catalogId: string, components: string[]): Promise<string>;
  getFunctionDetails(catalogId: string, functions: string[]): Promise<string>;

  // Escape hatch for raw tool calls and tool listing
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  getToolDefinitions(): Promise<ToolDefinition[]>;
  getSystemPrompt(): Promise<string>;
}
```

### `AgentRuntimeConfig`

```typescript
interface AgentRuntimeConfig {
  /** URL of the Freesail gateway MCP endpoint, e.g. http://localhost:3000/mcp */
  gatewayUrl: string | URL;
  /** Factory called once per session — receives a typed session client */
  agentFactory: AgentFactory; // (sessionId: string, session: FreesailSessionClient) => FreesailAgent
  /** MCP client identity sent to the gateway (default: freesail-agent / 1.0.0) */
  clientInfo?: { name: string; version: string };
  /** How often to check the gateway still answers, ms (default 5000; 0: never). Gone, the runtime reconnects and claims the sessions there now. */
  gatewayCheckMs?: number;
  /** Opens the thread a claimed session continues (`session.thread`), when the client continues one. None: no threads. Freesail Pro's `storeThreads` is one. */
  threads?: ThreadProvider;
}
```

`runtime.health()` reports whether the gateway (and the thread provider's store) answers: `{ status: 'ok' | 'down', gateway, store? }`, for a monitor.

### `FreesailToolProvider`

Interface implemented by both `FreesailAgentRuntime` and `FreesailSessionClient`. Accept it as a parameter type when your code needs to fetch the system prompt or tool list without being coupled to a specific session (e.g. when passing the runtime to a per-session agent).

```typescript
interface FreesailToolProvider {
  getSystemPrompt(): Promise<string>;
  getToolDefinitions(): Promise<ToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
}
```

---

## Session lifecycle guarantees

```
sessions resource updated (session appears)
  → claim_session(agentId, sessionId)           [retried on network error]
  → subscribe to mcp://freesail.ai/sessions/{sessionId}
  → onSessionConnected()
        ↓
per-session resource updated (action or error arrives)
  → readResource drains queue (only if onSessionNotification is implemented)
  → onSessionNotification() (fire-and-forget, tracked per session)
        ↓
sessions resource updated (session disappears)
  → drain all in-flight onSessionNotification promises
  → onSessionDisconnected()
  → release_session(agentId, sessionId)
  → unsubscribe from mcp://freesail.ai/sessions/{sessionId}
  → agent instance GC'd
```

- **Push + fallback**: per-session actions are delivered via `ResourceUpdated` notifications. On every `resources/list_changed` notification (fired by the gateway on every upstream action), all active sessions are polled as a fallback — so actions are never permanently lost if a per-session SSE connection drops after idle.
- **Dedicated client per session**: each claimed session gets its own MCP client. A slow or blocked session never delays others.
- **Session ownership**: the runtime calls `claim_session` when a session connects and `release_session` when it disconnects. This lets the gateway track which agent owns each session.
- **Ordering**: lifecycle events for the same session are serialised via a per-session promise chain. Events across different sessions run concurrently.
- **Drain on disconnect**: `onSessionDisconnected` is never called while an in-flight `onSessionNotification` promise is still running for that session. The runtime waits using `Promise.allSettled`.
- **Clean shutdown**: call `await runtime.stop()` before the process exits to release all sessions and close all MCP clients.
- **Missed connect**: if the agent process restarts while sessions are active, `start()` reads the sessions list and picks up existing sessions. `onSessionConnected` is called for each recovered session.

---

---

## Utilities

### `formatAction(sessionId, action, clientDataModel?)`

Converts a raw `ActionEvent` into a natural-language string suitable for passing to an LLM as a user message.

```typescript
import { formatAction } from '@freesail/agent-runtime';

async onSessionNotification(notification: SessionNotification) {
  if (notification.type !== 'action') return;
  const { event } = notification;
  const message = formatAction(this.sessionId, event, event.clientDataModel);
  const reply = await this.llm.chat(message);
  // ...
}
```

### `jsonSchemaToZod(schema)`

Converts a JSON Schema object (as returned by MCP tool definitions) to a Zod schema. Used when wrapping Freesail tools for frameworks that require Zod schemas (e.g. LangChain).

```typescript
import { jsonSchemaToZod } from '@freesail/agent-runtime';

const zodSchema = jsonSchemaToZod(toolDef.inputSchema);
```

---

## Helpers for a session's agent

What every agent needs, so yours holds only its model loop:

| Helper | What it does |
|--------|--------------|
| `SessionEvents` | Turns each notification into what it means for the agent: a `chat` the user typed, a `turn` to start (a button pressed, a card moved, a timer the agent set coming: `__timer`), a `note` for the next turn (something the user did that needs no reply), surfaces `restored` in a new session, a headset user who `entered`, `left` or `returned`, or `ignore`. Override an action's meaning by name. |
| `TurnQueue` | One turn at a time: what arrives while the model works joins the turn at its next tool round (`takeInterrupts`), and something typed waits for its own turn. |
| `NoteBuffer` | Notes kept for the next turn, told once. |
| `ChatMirror` | The conversation in the client's `__chat` surface: the user's message, the reply streamed as it is written, then kept. |
| `gatewayTools(definitions, session)` | The gateway's tools as `AgentTool`s: `{ name, description, inputSchema (JSON Schema), call(args) }`, one form for every framework (`jsonSchemaToZod` turns the schema into zod for LangChain). |
| `session.getSystemPrompt()` | The gateway's prompt for this session's kind of client (a page or a headset); fetched again when the client's capabilities change. |

## Skills

`@freesail/agent-runtime/skills` (Node only: it reads the disk) loads skills: know-how and tools for particular tasks, each a folder with a `SKILL.md`:

```markdown
---
name: weather
description: Weather for any place; never make weather up.
mcp: https://example.com/mcp                 # the MCP server its tools come from (Streamable HTTP)
mcp-header: X-Api-Key: ${WEATHER_API_KEY}    # filled from the environment; the skill is off while unset
tools: lookup_weather                        # which of the server's tools (all, left out)
local-times: timeZone                        # results get local times for this IANA time zone field
omit: moonEvents                             # fields left out of results
---

# Weather

How and when to use it, in Markdown: the model reads this with read_skill.
```

```typescript
import { loadSkills } from "@freesail/agent-runtime/skills";

const skills = await loadSkills("./skills", process.env, { /* extensions: tools of a skill's own, by skill name */ });
// skills.prompt: add it to the system prompt. skills.tools: read_skill and every skill tool, as AgentTools.
// skills.openSession({ session }): an extension's tools for one session, with surfacesRestored and dispose.
```

## Complete example

A session's agent with the helpers, on LangChain (the open example agent in `example/agent` is this, in full):

```typescript
import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { ChatAnthropic } from "@langchain/anthropic";
import {
  ChatMirror, FreesailAgentRuntime, NoteBuffer, SessionEvents, TurnQueue, gatewayTools, jsonSchemaToZod,
  type FreesailAgent, type FreesailSessionClient, type SessionNotification,
} from "@freesail/agent-runtime";

const model = new ChatAnthropic({ model: "claude-sonnet-5-5", maxTokens: 16000 });

class Agent implements FreesailAgent {
  private readonly events = new SessionEvents();
  private readonly notes = new NoteBuffer();
  private readonly chat: ChatMirror;
  private readonly turns = new TurnQueue({ run: (turn) => this.turn(turn.message, turn.fromUser ? turn.display : undefined) });
  private history: BaseMessage[] = [];

  constructor(private readonly sessionId: string, private readonly session: FreesailSessionClient) {
    this.chat = new ChatMirror(session);
  }

  async onSessionNotification(notification: SessionNotification) {
    const event = this.events.describe(notification);
    if (event.kind === "chat") await this.turns.submit({ message: event.text, fromUser: true, display: event.display });
    else if (event.kind === "turn") await this.turns.interrupt(event.text);
    else if (event.kind === "note") this.notes.add(event.text);
  }

  private async turn(message: string, shown?: string) {
    await this.chat.start(shown);
    const tools = gatewayTools(await runtime.getToolDefinitions(), this.session).map((t) =>
      tool(async (args: Record<string, unknown>) => t.call(args), { name: t.name, description: t.description, schema: jsonSchemaToZod(t.inputSchema) }));
    const bound = model.bindTools(tools);
    const system = new SystemMessage(await this.session.getSystemPrompt());
    this.history.push(new HumanMessage(`Use sessionId "${this.sessionId}" with every tool.\n${this.notes.take()}${message}`));
    for (;;) {
      const reply = await bound.invoke([system, ...this.history]);
      this.history.push(reply);
      if (!reply.tool_calls?.length) return this.chat.finish(String(reply.content));
      for (const call of reply.tool_calls) {
        const found = tools.find((t) => t.name === call.name);
        this.history.push(new ToolMessage({ content: found ? String(await found.invoke(call.args)) : `Unknown tool: ${call.name}`, tool_call_id: call.id ?? call.name }));
      }
      const meanwhile = this.turns.takeInterrupts();
      if (meanwhile) this.history.push(new HumanMessage(meanwhile));
    }
  }
}

const runtime: FreesailAgentRuntime = new FreesailAgentRuntime({
  gatewayUrl: "http://localhost:3000/mcp",
  agentFactory: (sessionId, session) => new Agent(sessionId, session),
});
await runtime.start();
```

---

## License

MIT — see [LICENSE](./LICENSE)
