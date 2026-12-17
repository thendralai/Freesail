# @freesail/iwsdk

The Freesail XR renderer for the [Immersive Web SDK](https://developers.meta.com/vr/documentation/iwsdk/guides/overview/) (IWSDK). It renders agent-composed A2UI surfaces into an IWSDK world for VR/AR headsets: Meta Quest now, Meta VR Glasses later.

**The agent decides what; the headset decides where and how.** An agent creates a surface with a `spatial` block that names an anchor (`user`, `table`, `wall`, `floor`, a target id, `hand`, or `{ "beside": surfaceId }`) and, when it matters, whether it is the main surface there (`primary: true`) and its `orientation`. The headset works out the position, orientation and motion, keeps every surface comfortable, and falls back to placing it in front of the user when the target is missing.

## How it is built

`FreesailXR` is an `XRHost` from [`@freesail/xr`](../xr) with an IWSDK platform. The host does everything that isn't drawing: the gateway connection, surfaces, placement and comfort, the environment block, the spatial model, pointing at the room, gestures to actions, and the conversation. See that package for the full list. This package is the IWSDK side:

- **Surfaces as entities.** Each surface is a root transform entity that the host places, holding a content entity the renderer walk mounts components under. Entities carry a `FreesailId` component that maps them back to their A2UI component.
- **Reading the device.** The viewer's pose comes from the camera, the session's features from the `XRSession`, and the room from IWSDK scene understanding (`XRPlane`, `XRMesh`). Photos come from IWSDK's camera feature. IWSDK runs in any WebXR browser, so the device is taken to be a Meta one (Quest 3S, Quest 3, Meta VR Glasses) only in Meta's browser; elsewhere it is `generic`. An app that knows its device passes `device`, and `roomLabels` for a headset with other semantic labels.
- **Input.** Presses (`Pressed`: poke, ray pinch, gaze + pinch) and grabs (`OneHandGrabbable` within reach, `DistanceGrabbable` beyond) are reported as gestures. Tokens snap to slots, and a pinch at the room is passed to the host as a point.
- **Drawing.** It draws the grab bar on agent surfaces, a clear pointer ray from each hand, and a ring where the user pointed.
- **Talk controls.** `registerTalkTarget` makes any entity a talk control (hold to talk, or press to toggle) for the `Conversation`. Ready-made assistants are in `@freesail/assistant-iwsdk`.

## Usage

```ts
import { World } from '@iwsdk/core';
import { FreesailXR } from '@freesail/iwsdk';
import { XRCatalog } from '@freesail/xr-catalog-iwsdk';
import { deskMicAssistant } from '@freesail/assistant-iwsdk';

const world = await World.create(container, options);
const freesail = new FreesailXR({
  world,
  gateway: '',
  catalogs: [XRCatalog],
  // Optional. Speech is the browser's own by default; `voice` takes other speech input and output,
  // or a direct voice `channel` to the agent (such as Freesail Pro's voice relay client).
  // voice: { channel: ({ environment }) => new VoiceRelayClient({ url: '/voice', mic: new BrowserMicCapture(), environment }) },
  // Optional: an assistant, yours or a starter.
  assistant: { component: deskMicAssistant(), spatial: { anchor: 'table' } },
});
freesail.start();
```

## Writing spatial components

A spatial component is a factory `(props) => SpatialNode`, @freesail/xr's `XRNode` with IWSDK's `Entity` and `Object3D`. The renderer calls `mount(ctx, parent)` once, then `update(props)` on every change, then `dispose()`. Spatial components declare a gesture contract (`{ near, far }` or `'display-only'`); registration fails without one.

## Trademarks

Meta, Meta Quest and Immersive Web SDK (IWSDK) are trademarks of Meta Platforms, Inc. Freesail is an independent project and is not affiliated with, sponsored by or endorsed by Meta.
