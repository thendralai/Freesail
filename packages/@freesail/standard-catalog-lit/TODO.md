# To do

## `List` never scrolls, and ignores `direction` and `align`

**Problem.** The schema says `List` is "a scrollable list that lays out children vertically or horizontally". The renderer in `src/components/components.ts` (`export const List`) does something else:

- It scrolls only when the component has a `maxHeight`. `maxHeight` is not in the `List` schema or in `ComponentCommon`, and the schema sets `unevaluatedProperties: false`, so the gateway rejects any `List` that has one. The result is that a `List` grows to fit everything and never scrolls.
- It always lays out as a column (`flexDirection: 'column'`), so `direction: "horizontal"` does nothing.
- It never reads `align`.

The React catalog (`@freesail/standard-catalog`, `List` in `src/components/components.tsx`) has the same code, so fix both together and keep them the same.

**What the fix should do.** The agent decides what goes in the list; the renderer decides how long the list is. Freesail XR does it this way (`@freesail/xr`, `src/scroll.ts`).

- Give the list a renderer-chosen maximum length, for example a CSS token like `--freesail-list-max-height`, rather than an agent property. It scrolls (`overflow-y: auto`, or `overflow-x` when horizontal) only when its content is longer than that.
- Honour `direction`: `row` for `horizontal`, `column` for `vertical` (the default).
- Map `align` to `align-items`: `start` → `flex-start`, `center` → `center`, `end` → `flex-end`, `stretch` → `stretch`.
- Remove the `maxHeight` read, unless the schema gains it on purpose. If it does, add it to the standard catalog's schema so all renderers agree.

**Check first.** This changes how existing 2D apps look: lists that are long today will start to scroll. Confirm that with whoever owns the Lit and React renderers before changing either one (CLAUDE.md, rule 6).

Found 31 Oct 2026 while building the XR `List`.
