# Drawing Lab phases 5–8

Handoff for the work added on top of the revision 5 drawing sheets. This file is the continuation note. It does not replace the slice or drawing contracts.

## Continue on another computer

1. Use this repository. Do not regenerate D01, D02, or D04 unless a change in `buildDrawingSheet` is supposed to write a new revision. r1–r5 stay. D03 stays r1. S05 stays ungenerated.
2. `npm install` then `npm run dev`. The lab is `http://127.0.0.1:43141/lab/drawing`. Presentation mode is `http://127.0.0.1:43141/lab/drawing?mode=present`.
3. Checks that belong to this pass:
   - `npx tsx lib/drawing/verify-scale.ts`
   - `npx tsx lib/drawing/verify-extensions.ts`
   - `npx tsx lib/drawing/verify-studio.ts`
   - `npx tsc --noEmit --pretty false`
4. The last typecheck in this pass reported 303 existing project errors and 0 errors under `lib/drawing`, `components/drawing`, `app/api/drawing`, and `app/lab/drawing`. Do not treat the 303 as part of this work.
5. Leave `data/skill5/evaluated-slices.json`, the D03 artifact, and S05 untouched. Do not regenerate them.

## What was implemented

Revision 5 behavior is unchanged: Clean Poché, scope profiles, graphic overrides, and separate screen pixels and export millimetres. Occupied, enclosure, and surface layers still draw nothing.

Verified geometry has a reader in `lib/drawing/verified-geometry.ts`. It returns empty enclosure curves, empty occupied regions, and empty surface faces, with the existing status strings `no-verified-enclosure`, `no-verified-occupation`, and `no-verified-surface`. `buildDrawingSheet` reads the enclosure and occupation statuses. A later source can fill the arrays. Until then the groups stay empty.

Furniture, equipment, and figures live in `lib/drawing/assets.ts`. Each asset has a stable id, a program, a category, width, depth, height, a center origin, and plan and section loops. Furniture and equipment are open linework. Figures are filled silhouettes in the existing context gray `#6a6a66`. The studio buttons show a small vector preview. Placed elements still use the overlay. An optional `assetId` selects the asset; otherwise the element kind does.

The studio still has the seven bands, one viewport, and a text Floor Plans / Sections catalogue. Placement, selection, move, rotate, duplicate, delete, group, lock, undo, redo, and numeric X / Y / rotation are wired to the overlay save. Snap and align are off until turned on, and that choice is stored separately from layer visibility. Shift-click adds to the selection. A group moves together. Locked elements are not moved or deleted. Guides stay in the side panel. They are not written into the SVG.

Layer controls sit in five collapsible groups: Architecture, Representation, Occupation, Documentation, and Research. Research notes are their own layer.

Annotations cover program labels, notes, dimensions with end ticks, circular section references, linear scale bars, and research notes. Type stays on Acumin through the existing graphic settings.

Presentation mode is `/lab/drawing?mode=present`, inside the same lab shell. The composed SVG is 7407 × 2160. The default composition is one drawing with a title on the left. Narrative adds the narrative line. Comparative places two drawings at one shared pixels-per-foot value. Fit, position, size, clip, and scale are edited in that screen and are written only by Save. Save appends a new snapshot. The page zoom is not stored. Studio pan and zoom do not write a presentation frame. Sequences store an ordered list of composition ids. The text catalogue on this screen is grouped by Whole Building, Selected Chunks, and Room Program, then the saved collections.

Export:

- Architectural SVG: `GET /api/drawing/export?drawingId=D01&scale=100`. `scale` is 50, 100, 200, or 500. The page size is paper millimetres. Sheet feet sit in the `model-feet` group, scaled into those millimetres. Stroke and type weights stay the millimetre values already stored at the 1:100 reference. `research=0` hides research notes without writing the overlay. Editing chrome is not in the file.
- Presentation SVG: `GET /api/drawing/export?kind=presentation&composition=c-…`. Same renderer as Presentation Mode.
- Presentation PNG: `kind=png`, and `raster=2` for a double-resolution raster of that same SVG. The route uses the runtime dependency `sharp`. It returns 501 if that raster step fails. The SVG route still works.

Geometry migration checks live in `lib/drawing/migration.ts` and come back with the sheet payload. A changed sheet frame or an older overlay revision is `conflict`. A cited drawing id that is not in the catalogue is `conflict`. Solid intersection and occupied-space tests are `unverified`. No check moves, deletes, or rescales an addition.

## Data

Overlay file, unchanged contract `skill5-drawing-overlay-v1`, optional fields:

- `elements[]`: existing fields, plus `assetId`, `groupId`, `locked`
- `editing`: `{ snap, snapFt, align }`
- `groups[]`: `{ id, name, locked }`

New element kinds: `bench`, `storage`, `person-seated`, `person-walking`, `scale-bar`, `research`. Older kinds still load.

Presentations, contract `skill5-drawing-presentation-v1`, file `data/skill5/drawing-presentations.json`. The file is created on the first save. A composition stores `kind`, `pixelsPerFoot`, `scaleGroupId`, `revisedFrom`, `title`, `narrative`, and items. Each item stores `drawingId`, `sliceId`, `revision`, `drawingType`, `scope`, `sourceView`, `elements`, `visibility`, `representation`, `frame`, and `caption`. `frame` is `{ slot, view, pixelsPerFoot, scaleGroupId }`. `slot` is canvas pixels. `view` is the clipped sheet window in page feet. A scale group is `{ id, name, scope, pixelsPerFoot }` and is the default for new work in that scope. Changing a group does not rewrite older compositions. A sequence stores `compositionIds` in order.

Drawing revisions, source revisions, and overlays stay independent. Presentation compositions are a fourth store.

## Technical architecture

The authoritative input is one evaluated slice, contract `skill5-drawing-evaluated-slice-v1`. `generateDrawing` in `lib/drawing/compose.ts` writes the next drawing revision under `data/skill5/drawing-artifacts` and updates `data/skill5/drawings.json`. It does not recut the slice.

`composeSheet` paints that stored SVG with the overlay. The studio then uses screen pixels. Architectural export runs `physicalSvg` on the export-foot SVG. Presentation Mode and the presentation SVG and PNG routes both call `renderPresentationSvg` on the screen SVG, clipped by the saved frame.

Four stores stay independent:

- `data/skill5/evaluated-slices.json` is the slice catalogue.
- `data/skill5/drawings.json` plus `drawing-artifacts/{id}-r{revision}.json` are drawing revisions.
- `data/skill5/drawing-overlays/{drawingId}.json` is the editable overlay.
- `data/skill5/drawing-presentations.json` is created on the first Save. If it is absent, `readPresentations` returns an empty catalogue.

A presentation snapshot copies the drawing revision, elements, visibility, graphics, scale, and frame. Later overlay edits do not rewrite it. Saving again appends a new composition.

## Provisional parameters

- Paper scales: 1:50, 1:100, 1:200, 1:500. Stored sheets stay at the 1:100 reference.
- Millimetres per foot: 304.8.
- Presentation canvas: 7407 × 2160.
- Scope pixels per foot before a saved group: Whole Building 6, Selected Chunks 14, Room Program 28. The allowed range is 0.25 to 400.
- Single and narrative content slot: x 640, y 100, 6600 × 1960. Comparative slots: 3200 × 1880 at x 640 and x 4000, y 120.
- Figure fill: `#6a6a66`. Furniture and equipment use the existing secondary line.
- Snap starts off. The snap step is 1 ft. Alignment uses an axis within 0.5 ft.
- Type stays on Acumin, weight 400, tracking 1, scale 1, until a graphic override says otherwise.

## On the other computer

```
git fetch origin
git checkout feature/drawing-lab
npm install
npx tsx lib/drawing/verify-scale.ts
npx tsx lib/drawing/verify-extensions.ts
npx tsx lib/drawing/verify-studio.ts
npm run dev
```

Open `http://127.0.0.1:43141/lab/drawing`. Presentation mode is the same path with `?mode=present`. The first presentation Save creates `data/skill5/drawing-presentations.json`.

## Integration

- Studio: `components/drawing/drawing-studio.tsx`
- Presentation: `components/drawing/drawing-presentation.tsx` from `app/lab/drawing/page.tsx` when `mode=present`
- Sheet and overlay APIs are the existing routes. The overlay route now keeps editing, groups, and the extra element fields.
- Presentation API: `app/api/drawing/presentation/route.ts`
- Export API: `app/api/drawing/export/route.ts`
- Shared draw path: `composeSheet` in `lib/drawing/compose.ts`, used by the studio, the architectural export, and `sheetForItem` for a pinned revision.

## Files touched

- `lib/drawing/verified-geometry.ts` (new)
- `lib/drawing/assets.ts` (new)
- `lib/drawing/edit.ts` (new)
- `lib/drawing/migration.ts` (new)
- `lib/drawing/presentations.ts` (new)
- `lib/drawing/presentation-sheet.ts` (new)
- `lib/drawing/framing.ts` (new)
- `lib/drawing/physical-svg.ts` (new)
- `lib/drawing/verify-extensions.ts` (new)
- `lib/drawing/verify-scale.ts` (new)
- `lib/drawing/symbols.ts`
- `lib/drawing/overlays.ts`
- `lib/drawing/layers.ts`
- `lib/drawing/document.ts`
- `lib/drawing/compose.ts`
- `app/api/drawing/overlay/route.ts`
- `app/api/drawing/export/route.ts`
- `app/api/drawing/presentation/route.ts` (new)
- `app/lab/drawing/page.tsx`
- `components/drawing/drawing-studio.tsx`
- `components/drawing/drawing-presentation.tsx` (new)
- `components/drawing/drawing-studio.module.css`
- this file

## Known limitations

- Enclosure, occupied space, and visible surfaces have interfaces and empty results. Nothing is invented from holes or cut outlines.
- Source gaps in the slice and breaks in projected lines are unchanged.
- Asset drawings are provisional. They are consistent plan and section symbols, not a finished illustration set.
- Figure silhouettes use the existing context gray. That color choice is provisional.
- Paper scale and presentation scale are separate. Paper scale is 1:50, 1:100, 1:200, or 1:500. Presentation scale is pixels per model foot on the 7407 × 2160 canvas.
- A comparative composition shows two drawings at one pixels-per-foot value. A narrative composition shows one drawing plus the narrative line.
- The page zoom in Presentation Mode is not part of the saved frame. Fit is a local edit until Save.
- Solid intersection and occupied-space checks stay unverified until those tests have geometry to compare against.
- PNG depends on `sharp` reading the presentation SVG. Very large sheets can fail that step; the SVG export remains the vector file. `sharp` is a runtime dependency so `npm install` provides it.
- D01–D04 were not regenerated. S05 was not generated. No slice file was rewritten.

## Deferred

- Filling enclosure, occupied, and surface layers when verified geometry exists
- Bridging source gaps or welding occlusion breaks
- A larger asset library and any change to the approved line weights
- PDF and DXF
- Screenshots, visual calibration, and production optimization

## Approved design

Stored drawing sheets stay in sheet feet. Their stroke attributes stay at the 1:100 reference (`data-export-scale="100"`). Nothing in this pass rewrites r1–r5, D03, S05, or `evaluated-slices.json`.

Architectural SVG, chosen in the studio as 1:50, 1:100, 1:200, or 1:500:

- Page width and height are millimetres: model feet × 304.8 / scale.
- Coordinates remain sheet feet inside `g#model-feet`. That group’s scale turns one foot into `304.8 / scale` millimetres.
- Before that scale is applied, stroke width, font size, and letter spacing are multiplied by `chosen scale / 100`, so a millimetre weight prints as the same millimetre at every paper scale.
- Assets stay in model feet, so a 5 ft desk is 5 × 304.8 / scale millimetres wide.
- Layer visibility and the hidden computational boundary are copied through.

Presentation scale:

- One model foot is a stored number of presentation pixels. The default before a scope group is saved is 6 for Whole Building, 14 for Selected Chunks, and 28 for Room Program.
- A scale group (`sg-whole-building`, `sg-selected-chunks`, `sg-room-program`) replaces that default for new compositions of that scope. It does not edit old snapshots.
- A comparative composition forces every drawing onto one pixels-per-foot value. A larger slot shows more of the model. It does not enlarge the model.
- Slot width / view width equals slot height / view height equals pixels per foot. The nested SVG uses `preserveAspectRatio="none"` because those ratios already match.
- Screen strokes use `vector-effect="non-scaling-stroke"`. Changing the frame does not change their pixel weight.
- The paper scale is not read while composing the presentation.

Framing:

- Each item stores slot position and size on the 7407 × 2160 canvas, the clipped sheet window, and the pixels per foot.
- Fit sets the window to the whole saved sheet and picks one pixels-per-foot value that fits every selected drawing in its content slot.
- An explicit scale keeps the slot and recenters the clip.
- Position, size, and clip origin are editable. Dragging the sheet moves the slot.
- Reset restores the snapshot that was opened, or Fit when nothing has been saved.
- Save always appends. `revisedFrom` names the snapshot it was copied from. Elements, visibility, graphics, and the drawing revision come from that snapshot when one is open, and from the live overlay when the composition is new.
- The studio Fit control and its pan stay in component state.

Presentation SVG and PNG call `renderPresentationSvg` with `sheetForItem`. That is the same composition the Update and Save preview uses. PNG is that SVG at 7407 × 2160, or twice that when `raster=2`.

## Git, dependencies, and data

`npm install` from `package-lock.json` is required. `sharp` `^0.34.4` is a runtime dependency because presentation PNG imports it. `puppeteer-core` stays a devDependency and is only the website PDF script. No Drawing Lab path uses a machine-specific directory. The dev server address `127.0.0.1:43141` is the port in `package.json`.

`node_modules` and `.next` are gitignored. Drawing data is not. These files have to travel with the project:

- `data/skill5/evaluated-slices.json` (includes S05; do not regenerate it)
- `data/skill5/drawings.json`
- `data/skill5/drawing-artifacts/D01-r1.json` through `D01-r5.json`, and the same for D02 and D04
- `data/skill5/drawing-artifacts/D03-r1.json`
- `data/skill5/drawing-overlays/` once it has been saved

`drawing-presentations.json` is not in the repository. A checkout without that file is valid: `readPresentations` returns an empty catalogue, and the first Save creates the file. D03 and `evaluated-slices.json` are the copies already on the branch. This pass does not modify them.

The dev server is `npm run dev` on port 43141. Paths assume the repository root as the process working directory.

## Remaining tasks, in order

1. Calibrate the three scope defaults for pixels per foot once the sheets are reviewed at 7407 × 2160. The numbers 6, 14, and 28 only keep the scopes distinct.
2. Decide whether path coordinates in the architectural SVG should be rewritten into millimetres. They are millimetres on the page through the group scale; the path data is still sheet feet.
3. Fill enclosure, occupied-space, and surface layers when verified geometry exists.
4. Add PDF or DXF only if a later pass asks for them.
5. Review asset drawings. The current set is the functional library, not a finished plate.
6. Do not merge this branch into main unless that is a separate decision.
