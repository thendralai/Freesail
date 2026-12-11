# Prompts for the catalog's models

Prompts for making the catalog's parts with TRELLIS (or any text- or image-to-3D model). If your TRELLIS takes an image, make the image from the prompt first, then give TRELLIS the image. Kept here so that what each model came from is on record (see README, "Rights").

## How they are used

- **Moving parts are made separately**, so they can move: the button's cap, the lever's handle and the dial's knob are each their own model. The models come unrigged. Rigging adds the pivot nodes (`cap`, `handle` at its hinge, `knob` at its axle), joins the parts into one `.glb`, cuts the triangles to the budget, converts textures to KTX2 and checks the file with the glTF Validator.
- **Pieces are tinted** with the colour the agent gives, so they are made white or very light grey.
- **Tick marks, labels and numbers are drawn by the code** (they change with the agent's values), so no model has any.
- **Opaque only:** no glass you can see through (it would draw in the wrong order against panels). The bottle and marble look glassy through colour and shine, not transparency.

## The style, added to every prompt

> single object, centred, isolated on a plain white background, soft even studio lighting, no shadow on the ground, no text, no logo, no labels, clean simple shapes, smooth surfaces, physically based materials, high quality product render

The look: light oak and brushed brass, like well-kept fittings on a small boat. Calm and tactile, not ornate.

## Pieces (`piece-<variant>.glb`, ≤ 5,000 triangles)

| Variant | Prompt |
| --- | --- |
| `ball` | a smooth matte ball the size of a tennis ball, plain white, perfectly round, soft satin finish |
| `ballSmall` | a small smooth ball the size of a ping-pong ball, plain white, perfectly round, satin finish |
| `marble` | a single glass marble, milky white, glossy, perfectly round, a faint swirl inside, opaque |
| `block` | a toy wooden building block, a cube with softly rounded edges, painted plain white, matte |
| `coin` | a thick round wooden token like a game counter, plain white, flat faces, rounded rim, no markings |
| `peg` | a wooden peg, a short cylinder with a rounded top and a slightly tapered end, plain white, matte, lying along its length |
| `capsule` | a smooth capsule shape, a short cylinder with hemispherical ends, plain white, satin finish |

## Slots (`slot-<variant>.glb`, ≤ 20,000 triangles)

| Variant | Prompt |
| --- | --- |
| `tray` | a shallow rectangular serving tray made of light oak, low even rim all round, flat inside floor, no handles, no carving, simple and plain |
| `pot` | a small round ceramic pot, wide open mouth, hollow inside, glazed off-white with a thin oak-coloured band, no lid |
| `bottle` | a small glass bottle with a narrow neck and open mouth, sea-green tinted, glossy, opaque, no cork, no label |

## Socket (`socket.glb`, ≤ 5,000 triangles)

| Part | Prompt |
| --- | --- |
| rim | a round brushed brass ring set in a shallow oak disc, a holder with a recessed centre, seen from the front, flat back |

## Controls (each part separate; ≤ 20,000 triangles for the whole control)

| Control | Part | Prompt |
| --- | --- | --- |
| `PushButton` | base | a round brushed brass push-button housing, a short wide cylinder with a raised rim and an empty recessed centre, flat back, mounted on a thin oak plate |
| | cap | a round push-button cap, slightly domed, smooth, off-white enamel with a thin brass edge, short and wide |
| `Switch` | plate | a vertical rectangular oak plate with rounded corners and a narrow vertical slot down its centre lined with brushed brass, flat back |
| | handle | a short brushed brass lever, a thin straight rod with a round off-white ball knob on one end and a small hinge block on the other |
| `Dial` | plate | a round flat oak disc with a thin brushed brass ring around its edge, plain face, flat back |
| | knob | a round control knob, a short cylinder with fine knurled sides, brushed brass, a single raised pointer ridge across the top face from the centre to the edge |

## Optional: a desk bell for `PushButton`

If a `PushButton` should look like a calling bell (for example "Ring for Skipper"), the same `PushButton` can be drawn with this model instead; the agent still sends a plain `PushButton`.

| Part | Prompt |
| --- | --- |
| bell | a classic brass desk bell, polished brass dome on a round dark wooden base |
| plunger | the small brass plunger knob that sits on top of a desk bell, a short rod with a round cap |
