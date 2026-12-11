# Basic Freesail examples

An agent builds the UI beside a chat: it composes surfaces from Freesail's
catalogs, the gateway validates them and streams them to the page, and the
page draws them. Everything here is open source (MIT) and runs with nothing
else.

- `agent/`: a LangChain agent on Freesail's agent runtime, with the gateway's
  tools. Claude by default; OpenAI or Gemini with `LLM_PROVIDER`.
- `react-app/`: the chat beside the agent's surfaces, in React, with the
  standard and chat catalogs. Surfaces open in windows that can be minimized
  or deleted to the recycle bin, and cards can be dragged between slots.
- `lit-app/`: the same in Lit (Web Components), with the standard catalog.
- `run-all.sh`: runs the gateway, the agent and one of the apps.

Each app keeps one conversation in the browser: come back later and the
surfaces you left are there again (the agent is told which). The agent
itself starts afresh each session.

## Run it

```sh
cp example/agent/.env.example example/agent/.env   # then add your model provider's key
example/run-all.sh                                        # the React app on http://localhost:5173
UI_APP=lit-app example/run-all.sh                         # the Lit app on http://localhost:5174
```

Ask the agent for something to look at or use: a to-do list, a form, a
week's plan with tasks to drag between days.
