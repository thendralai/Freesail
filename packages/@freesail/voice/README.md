# @freesail/voice

The client side of Freesail conversation, for the browser and framework-free. Typed and spoken turns are one conversation: a `Conversation` holds the messages, what the user is saying right now and whether the agent is thinking or speaking, and runs the talk logic (hold to talk or press to toggle, interrupting the agent, switching off after a long turn, ignoring stray taps).

Where speech is transcribed and how replies are voiced are plug-ins, so you are not tied to one model:

| Plug point | Interface | Included |
| --- | --- | --- |
| Speech to text on the client | `SpeechInput` | `WebSpeechInput` (the browser's Web Speech) |
| Reading replies aloud on the client | `SpeechOutput` | `WebSpeechOutput` (the browser's speechSynthesis) |
| A direct voice connection to the agent (speech transcribed and voiced on the agent's side) | `VoiceChannel` | none: bring your own, or use `VoiceRelayClient` from Freesail Pro's `@freesail-pro/voice-relay-client` |

By default the browser's own speech is used, with nothing to run on a server. Voice reaches the agent as text; audio never goes through the Freesail gateway.

## Use

Renderers create and feed a Conversation for you (`FreesailXR` in `@freesail/iwsdk` does). Your assistant UI reads it:

```ts
conversation.subscribe(() => redraw(conversation.messages, conversation.mic, conversation.connection));
// each frame, for animation:
const { status } = conversation;            // 'idle' | 'listening' | 'thinking' | 'speaking'
const level = conversation.speechLevel();   // 0..1, for lip sync

// from your controls:
conversation.hold();     // hold to talk...
conversation.release();  // ...let go to send
conversation.toggle();   // or press to talk, press again to send
conversation.sendText('plan the weekend');
```

## Licence

MIT.
