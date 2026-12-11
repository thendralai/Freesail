# @freesail/xr

The platform-neutral foundation of Freesail XR: everything an XR renderer does that isn't drawing. Headset renderers such as [`@freesail/iwsdk`](../iwsdk) and the gateway use it; 2D apps never need it.

It is TypeScript with no three.js, IWSDK or DOM-framework imports. It depends only on `@freesail/core` (the protocol) and `@freesail/voice` (the conversation), so a renderer for another platform builds on it instead of starting again.

## What it contains

- **`XRHost`.** The XR counterpart of `<freesail-provider>`. It owns the gateway connection and the surfaces, and:
  - places, sizes and moves every surface each frame, and lets the user carry a surface by its grab bar;
  - attaches the `environment` block to every action;
  - answers `get_spatial_model` within the user's permissions, and follows gaze while allowed;
  - turns a pinch at the room into a point (`point-1`, ...), with a photo taken at that moment;
  - passes gestures to the app's `onGesture` hook, and keeps the `Conversation` and the assistant's surfaces fed.
- **Placement.** Turns the agent's `anchor` and `role` into a pose: `user`, `table`, `wall`, `floor`, a target id, `hand`, `{ "beside": surfaceId }`, or a point the user picked.
- **Comfort and sizing.** Clamps distance, angle, scale, count and motion for each device profile. Semantic text and media roles (h1 to caption, icon to header) are sized in dmm, and every surface's view scale is decided once, at placement.
- **Device profiles.** Field of view, size factor, reach and comfort limits per device. The renderer says which device it runs on (`XRPlatform.profile`): a preset from `DEVICE_PROFILES` (the devices Freesail has been tuned on) or its own made with `deviceProfile`; unknown devices get `generic`. The agent gets the profile id plus traits it can plan for on any device: `passthrough` and `narrow-view`.
- **The renderer walk.** `XRSurfaceRenderer` walks a surface's components and diffs nodes by instance key, so a data change never rebuilds the scene. The component contract (`XRNode`, `XRComponent`, `registerXRCatalog` with its gesture-contract check) is generic over the platform's entity and object types.
- **The room.** `roomFromReadings` turns plane and mesh readings (WebXR `XRPlane`/`XRMesh` or a native equivalent) into tables, walls and labelled objects. What semantic labels mean is a table (`WEBXR_LABELS`, as Quest reports them) that a platform extends with its own; unknown labels fall back to the plane's shape. `grantedFeatures` reads what a WebXR session granted.
- **The spatial model and points.** The snapshot the agent reads, described relative to the user, never as coordinates; temporary point targets.
- **Gestures.** The gesture log and the `onGesture` hook that turns gestures into ordinary actions.
- **Photos.** `projectToPhoto` (where a pointed spot appears in a photo) and `encodePhoto` (a 1024 px JPEG with the spot ringed).
- **Interaction rules.** Near or far grab with hysteresis, what counts as a tap, where tokens dock in a slot and how they settle, how the pointer ray looks, where the grab bar sits, hold-to-talk and toggle, and ignoring presses as a session starts.
- **Validation.** Checks the `spatial` block on `createSurface`.

The wire format (the `spatial` block, the `environment` block, `SPATIAL_SURFACE` and the `getSpatialModel` message) belongs to [`@freesail/core`](../core). This package re-exports those types.

## Writing a renderer for another platform

Implement `XRPlatform` and pass it to `XRHost`, or subclass `XRHost` as `FreesailXR` does:

```ts
interface XRPlatform {
  start(host: XRHost): void;        // register catalogs and input; call host.frame(dt) every frame,
                                    // and host.pointAt(origin, direction) on a pinch at the room
  stop(): void;
  viewer(): ViewerPose;             // head, forward, orientation
  features(): GrantedFeatures | null;
  profile?(features: GrantedFeatures): DeviceProfile;            // which device; default generic
  room(): { surfaces: SceneSurface[]; objects: SceneObject[] };   // see roomFromReadings
  createSurfaceView(surface, options): SurfaceView;               // render, content, setPose, handle
  readonly camera?: PhotoCamera;
  showPoint?(at: Vec3, eye: Vec3): void;
}
```

Render components with `XRSurfaceRenderer<YourEntity, YourObject>`, and apply the interaction rules to your platform's input. Everything the agent sees, and every rule about what leaves the headset, is then the same on every platform.

Outside a browser, pass `storage` (where permissions and surfaces are kept), and `voice` with your own speech input, output and relay microphone; the defaults are the browser's storage, Web Speech and microphone. `encodePhoto` needs a canvas; a platform without one encodes its own photos in `PhotoCamera.capture`.

## Licence

MIT. Freesail is not affiliated with or endorsed by Meta.
