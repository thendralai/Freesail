# @freesail/assistant-iwsdk

Starter assistants for Freesail XR on the [Immersive Web SDK](https://developers.meta.com/vr/documentation/iwsdk/guides/overview/). An assistant is how the user talks to the agent in the headset; it is your app's UI, so it is a component rather than a catalog. Use a starter as it is, restyle it, or build your own from the same pieces.

- `deskMicAssistant()`: a desk microphone with an on/off button, a status card and the agent's latest reply.
- Building blocks: `ConversationBoard` (a fixed-size, scrollable board with mic and connection icons; restyle it with a `BoardTheme`), `CaptionPanel`, the desk mic model, and the status wording and icon rules.

```ts
import { FreesailXR } from '@freesail/iwsdk';
import { deskMicAssistant } from '@freesail/assistant-iwsdk';

new FreesailXR({
  world,
  catalogs,
  assistant: { component: deskMicAssistant(), spatial: { anchor: 'table' } },
}).start();
```

Speech is the browser's own by default; `voice` in `FreesailXR`'s options takes other speech input and output, or a direct voice channel to the agent.

Every assistant gets the `Conversation` (from `@freesail/voice`) in its props. Use `registerTalkTarget` from `@freesail/iwsdk` to make any entity a talk control. Harbour's Skipper (a parakeet in a birdhouse) is an example of a custom assistant built from these pieces.

## Trademarks

Meta, Meta Quest and Immersive Web SDK (IWSDK) are trademarks of Meta Platforms, Inc. Freesail is an independent project and is not affiliated with, sponsored by or endorsed by Meta.

## Licence

MIT.
