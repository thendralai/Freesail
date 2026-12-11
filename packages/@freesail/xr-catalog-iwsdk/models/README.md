# The catalog's models

3D models that draw parts of the catalog (a `Slot` tray, a `Piece` marble), loaded on the headset. The agent never names them; it sends the same JSON as without them. Until a part's model has loaded, or if it is missing or fails, the part keeps its built shape.

## Adding one

Put the file here and add a line to `CATALOG_MODELS` in `src/models.ts`, for example
`'slot.tray': { url: new URL('../models/slot-tray.glb', import.meta.url).href }`.

Names: `slot-<variant>.glb` (`tray`, `pot`, `bottle`) and `piece-<variant>.glb` (`ball`, `ballSmall`, `marble`, `block`, `coin`, `peg`, `capsule`).

## What a model must be

Three kinds of rule: what the loader can read (break one and the model doesn't load or draws wrong), what this catalog's code assumes (break one and the model is fitted or tinted wrong), and budgets (our own allocation of the headset's frame time and memory; IWSDK sets no per-model limit).

**What the loader can read** (IWSDK's AssetManager, which uses three.js's GLTFLoader)
- glTF 2.0. Textures in KTX2 (`KHR_texture_basisu`): ETC1S for base colour, UASTC for normal maps. KTX2 texture sides must be multiples of 4.
- Geometry uncompressed, or Draco (`KHR_draco_mesh_compression`). Not Meshopt: IWSDK sets up no Meshopt decoder (one could be added).
- Alpha opaque (preferred) or mask, not blend: blended surfaces are sorted by distance and can draw in the wrong order against panels. Prefer opaque over mask: a cut-out stops the GPU skipping hidden pixels, and extra triangles cost less.

**What this catalog assumes** (`src/models.ts`, `fitModel` in `@freesail/xr`)
- One self-contained `.glb`, no external `.bin` or images (one file per part, simpler to ship), that passes the Khronos glTF Validator.
- +Y up, front facing +Z (glTF's own convention). Any scale and any origin: each model is centred and fitted to its part's size.
- Lights and cameras in the file are dropped when it loads (a light in three.js lights the whole scene and costs every lit surface each frame). For a glow, use an emissive material.
- Moving parts: no catalog part moves yet, so animation clips and skins are ignored for now. When one does (a pot's lid), the code will move a named node whose origin is its pivot (a node `lid` at its hinge), or play a named clip; the name and pivot are agreed here first.
- Normals included, facing out; no holes the user can see through.
- No baked shadows on the ground (the model sits on real and virtual surfaces); baked ambient occlusion is fine.
- Pieces are tinted with their colour (the colour means something to the agent): the material's colour is replaced and multiplies the texture. Make a piece's texture light and neutral (white to light grey) so every colour reads true.
- **Tray:** open top, flat inside floor about 15% of the way up (or say the fraction in its `floor` setting), rim even all round. A tray is stretched to cover what it holds, so keep it plain: no handles or carving that would look wrong when stretched.
- **Pot, bottle:** mouth at the top, hollow inside. They keep their proportions; a bottle's neck should be narrow enough to read as a bottle at 13 cm tall.
- **Piece:** fills its bounding cube roughly evenly (it is fitted by its largest side); a peg points along +Z into its hole.

**Budgets** (ours, for a Quest 3S rendering passthrough, panels and many parts at full frame rate)

| Part | Triangles | File | Textures |
| --- | --- | --- | --- |
| Slot (tray, pot, bottle) | ≤ 20,000 | ≤ 2 MB | ≤ 1024 × 1024 |
| Piece (many may be on show) | ≤ 5,000 | ≤ 500 KB | ≤ 512 × 512 |

- One mesh and one material where possible: each material is a draw call, and draw calls cost more than triangles on Quest.
- PBR metallic-roughness. Avoid `KHR_materials_transmission`, `volume`, `clearcoat`, `sheen` and `iridescence`: three.js draws them, but they are costly on a mobile GPU (transmission renders the scene a second time). Fake glass with colour and roughness.

**Rights**
- The package is MIT-licensed and shipped to others: only include models you may redistribute, including the images or prompts they were generated from.
