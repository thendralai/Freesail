# @freesail/xr-catalog-iwsdk

The Freesail **XR catalog**, implemented for the Immersive Web SDK (IWSDK). Its components behave like physical objects and are operated with the hand gestures Quest recognises reliably, both within reach and from a distance:

| Component | What it is | Near | Far |
| --- | --- | --- | --- |
| `Note` | A card you pick up and drop on a `Slot` | Grab | Ray or gaze + pinch, then drag |
| `Slot` | Where cards go: a day on a week strip, a tray | (display only) | (display only) |
| `Group` | Holds components together on a surface (grid, row or column) | (display only) | (display only) |

The agent chooses components and data; it never sets positions or sizes. A card's `slot` property says which `Slot` it sits in. The user changes it by dropping the card, which sends one action naming the slot (never a pose), and the agent changes it by updating the bound data. The card visibly moves either way.

Every component must declare a gesture contract with both a near and a far gesture, or be display-only. Registration fails otherwise.

## Usage

```ts
import { World } from '@iwsdk/core';
import { FreesailXR } from '@freesail/iwsdk';
import { XRCatalog } from '@freesail/xr-catalog-iwsdk';

const world = await World.create(container, options);
new FreesailXR({ world, gateway: '', catalogs: [XRCatalog] }).start();
```

Agents create surfaces with this catalog and a `spatial` block, for example `create_surface({ surfaceId: "cards", catalogId, spatial: { anchor: "table", role: "primary" } })`.

## Development

```bash
npm run prepare:catalog   # regenerate xr-catalog.json from components.json / functions.json
npm run build
```

## Trademarks

Meta, Meta Quest and Immersive Web SDK (IWSDK) are trademarks of Meta Platforms, Inc. Freesail is an independent project and is not affiliated with, sponsored by or endorsed by Meta.
