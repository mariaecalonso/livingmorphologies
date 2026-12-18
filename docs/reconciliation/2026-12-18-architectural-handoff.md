# Architectural handoff — 18 December 2026

Computer 3 consolidated the architectural development onto the authoritative integration branch. This record is the commit that publishes the handoff. The content commits below are its parents.

## Checkpoint

- Repository: `https://github.com/mariaecalonso/livingmorphologies.git`
- Authoritative branch: `integration/reconciled-2026-12-14`
- Previous authoritative commit: `132d576bcdfee636155640e8987108dc6f43b219` ("Track the finished Enclosure shell for the next computer.")
- Development sat on `interp-on-authoritative-2026-12-17` at that same commit, with no local commits of its own. The work was committed directly onto `integration/reconciled-2026-12-14`.
- `main` was not updated.

Content commits, oldest first:

1. `5a7b2fff1064c438f9b656d831a15071607d7113` — Architectural Interpretation chunk lab and scripts.
2. `baae79aeaea951a4c03c9a2e56a06a813b4f3e6c` — Selected chunk geometry and the stand-in envelope.
3. `ac8bac805c267a7c3501a8d7549c4a8bae8a7488` — Chunk plans, sections, slicing, and drawing.
4. `8f4d97db0a739a9c88779448f87f4b90e6fa6ccd` — Building footprints for the chunk site map.

## What was completed

Three chunks are registered in `data/interpretation/lab/chunks.json`. The lab shows chunk 1, chunk 2, and chunk 3. Legacy chunk ids stay in the file and are hidden.

The envelope is the stand-in v1 membrane, not the recovered Enclosure shell. `data/interpretation/lab/boundary-config.json` says `version: v1-reference`, `status: stand-in`, and points at `data/interpretation/enclosure-reference/v1/primary.bin`. SHA-256 of that file on this computer is `7b9d279630560c743444798701e0e74a3272e310dd33caf56e8dba8df4a726d2`. Every live stage records that hash. The recovered Enclosure display shell from `132d576b` is unchanged at `data/skill5/.enclosure-cache/final-display-shell-v1/`.

There is no single integrated building mesh. Each chunk is its own model. Slicing reads `data/interpretation/lab/chunk-N-final/manifest.json` when that file exists. Those manifests are present, so slicing uses the manifest pieces and does not fall back to A07. `sourceKind` stays `preview`. The final enclosed revision stays null.

Assembly A07, its placement records, and the earlier research catalogues were not edited. S01, S02, S04, and S05 match `132d576b`. S03 was already absent. Drawings D01–D04 match `132d576b`.

## Selected geometry

The interpretation lab shows the stage named in `chunks.json`. The slicer shows the manifest pieces.

| Chunk | Lab stages | Selected files |
| --- | --- | --- |
| chunk-1 | enclosure, clusters, smooth, connect, floor, fit, openings, glass, complete | Connect `stage-3b-connect-v3-repaired.obj`. Floor `stage-4-floor-v6.obj`. Complete `stage-8-complete-v9.obj` |
| chunk-2 | clusters, smooth, connect, floor, fit, openings, glass, complete | Connect `stage-4-connect-repaired.obj`. Floor `stage-4-floor-v8.obj`. Complete `stage-8-complete-v9.obj` |
| chunk-3 | clusters, smooth, connect, floor, fit, openings, glass, complete | Connect `stage-4-connect.obj`. Floor `stage-4-floor-v7.obj`. Complete `stage-8-complete-v8.obj` |

Paths are under `data/interpretation/lab/chunk-N-v4/`.

Floor, fit, and the openings stage are the same closed solid for each chunk. The opening cut did not survive the manifold gate, so the passages were not carved into the mesh. The schedules remain:

- `data/interpretation/lab/chunk-1-v4/openings-v7.json`
- `data/interpretation/lab/chunk-2-v4/openings-v8.json`
- `data/interpretation/lab/chunk-3-v4/openings-v7.json`

Fit does not move vertices. It is a copy of the floor mesh.

Glass ribbons, kept separate from the stage solid:

- Chunk 1: `glass-v7.obj` and roof `roof-v7.obj`. The Glass stage mesh is the floor solid. The manifest glass piece is the ribbon.
- Chunk 2: `glass-v8.obj` and `roof-v8.obj`. The Glass stage mesh is the floor solid. The manifest glass piece is the ribbon. The outline is tagged entirely as glass because the close was measured inside a tight grid.
- Chunk 3: the Glass stage `stage-7-glass-v7.obj` is the union of the solid and the ribbon. `glass-v7.obj` and `roof-v7.obj` are the manifest pieces. Some glass runs are shorter than a real pane.

Sealed completes:

- Chunk 1 `stage-8-complete-v9.obj` — 1 ft level set, smoothed, one closed component. 33.4 MiB.
- Chunk 2 `stage-8-complete-v9.obj` — same method. 23.9 MiB.
- Chunk 3 `stage-8-complete-v8.obj` — 1 ft level set, quadric kept. 4.9 MiB.

The decision log is `data/interpretation/lab/overnight-STATUS.md`.

## Plans, sections, slicing, drawing

| Slice | Name | Drawing |
| --- | --- | --- |
| `chunk-1-01` | Chunk 1 plan 4.01 | D05, stored revision 7 |
| `chunk-1-02` | Section A-A | D06, stored revision 6 |
| `chunk-1-03` | Chunk 1 plan 24.01 | no separate drawing |
| `chunk-1-04` | Chunk 1 transverse | no separate drawing |
| `chunk-2-01` | Chunk 2 plan 4.01 | D07, revision 3 |
| `chunk-2-02` | Chunk 2 section A-A | D08, revision 3 |
| `chunk-3-01` | Chunk 3 plan 4.01 | D09, revision 2 |
| `chunk-3-02` | Chunk 3 section A-A | D10, revision 2 |

All eight slices are `sourceKind: preview`. D05–D10 are stored as `stale-preview`. Their artifacts and overlays are in `data/skill5/drawing-artifacts/` and `data/skill5/drawing-overlays/`. Opening the drawing catalogue may refresh the standing against the chunk slice. It does not recut the slice.

## Routes

- Interpretation: `/lab/interpretation`
- Slicing: `/lab/slicing?model=chunk:chunk-1`, `chunk:chunk-2`, `chunk:chunk-3`
- Drawing: `/lab/drawing`
- Dev server: `npm run dev` on `0.0.0.0:43141`

## Checksums

Git blob ids below do not depend on line endings. On Computer 2, `git rev-parse <tip>:<path>` must match. SHA-256 values are the working-tree bytes on Computer 3 with `core.autocrlf=true`. OBJ and JSON are stored in git as LF. A checkout with `core.autocrlf=false` will not match those SHA-256 values. `primary.bin` is binary and will match either way.

| Path | Git blob | SHA-256 |
| --- | --- | --- |
| `data/interpretation/enclosure-reference/v1/primary.bin` | `b54050387dc450af766abeeeb49207107f997b35` | `7b9d279630560c743444798701e0e74a3272e310dd33caf56e8dba8df4a726d2` |
| `data/interpretation/lab/chunks.json` | `e0c97eb01165eb1418f3558b436a85d090e4402c` | `8ed052e5eec3deef5d5c23c3e78222a8ce9d4006d74e24a11f07be4a565648c9` |
| `data/interpretation/lab/chunk-1-final/manifest.json` | `34f88d711431ff11d882cb4cba459782aa47556a` | `9d10e9130bfecf32a868e12978e661f7db08a88bfe6b0255a08af418fd238a69` |
| `data/interpretation/lab/chunk-2-final/manifest.json` | `ab2f822182e707510b8671d6ccdd1058fd9a115d` | `46bb26b88e6d076172d52fd1bcfda9fd29ec29d40b0dbc62ae2a815cbfb11a82` |
| `data/interpretation/lab/chunk-3-final/manifest.json` | `b28b691e2dd9981192b5a4c200cac6583b2681f1` | `9e29b7d0f957fc1d76c674add0251d91174e3f6ffbc8821505efb53ac61127b5` |
| `data/interpretation/lab/chunk-1-v4/stage-4-floor-v6.obj` | `a98d6518915bf372c014f52c400b7a2ad39adbc9` | `7b247d2b63d20e0d0630d6c8928abc7c03acbef33966aa0e191f939e3a96dd9f` |
| `data/interpretation/lab/chunk-1-v4/stage-8-complete-v9.obj` | `61848d196e26cf413a8f5d24558d5c62413fb3f3` | `c34a67a129af87faea168a98fb55f1096fc22431e44756e114b7e6edacbe7ffb` |
| `data/interpretation/lab/chunk-1-v4/glass-v7.obj` | `8ebe653f22ebd764172f563b1adec820e15c59b1` | `2af61e95cb299d3dbf640248ae4bb22f969f51b0ee3e072fe80fd9866173c067` |
| `data/interpretation/lab/chunk-1-v4/roof-v7.obj` | `853a10bcbe488cf82841d6643203c2f7c49ffd5d` | `5eb1e8f070ac5269f1daf0b3ab04a234e6d0a14941c3e633866528e1ed70a741` |
| `data/interpretation/lab/chunk-2-v4/stage-8-complete-v9.obj` | `6152ee2a58fc9f961b93b654cbce71c2c1bc8f81` | `2163c7d2c9bcdf12c577b83fb01ae0dd476ec3775b4e5cdf2402bb6e2560c075` |
| `data/interpretation/lab/chunk-3-v4/stage-8-complete-v8.obj` | `9c63c616cb91985a454b4c426d1ac0fcb39f32f3` | `06939dae6d0c6de8fce945069314142ba55f63a36766f347b950599dc97f8af5` |

Chunk 1 floor, fit, openings stage, and glass stage share SHA-256 `7b247d2b63d20e0d0630d6c8928abc7c03acbef33966aa0e191f939e3a96dd9f`. Chunk 2 floor, fit, openings stage, and glass stage share `54ae1b9e9d80f872dc253a88c4d9bda761446e5eea74130cb20b2b99a55692ba`. Chunk 3 floor, fit, and openings stage share `f9cf83ad9ee9a8122ac200561ed845018fef218033ca5193286488e65abcf560`.

## Ignored assets and restoration

No new `.gitignore` exception was required. The selected geometry is tracked.

`public/enclosure-final-v1/` stays ignored. It is the gzip of the Enclosure shell already tracked at `data/skill5/.enclosure-cache/final-display-shell-v1/`. If that public folder is missing, Enclosure loads through the API from the tracked shell. Do not treat the gzip as the architectural model.

`npm ci` restores dependencies. The dev server does not need the local study meshes.

## Left on Computer 3

Superseded studies stay on disk and were not committed: `chunks.backup-*.json`, earlier smooth and connect meshes, `data/interpretation/reformed/`, `data/interpretation/presentation/cache/`, `data/interpretation/backup-2026-12-06/`, and `data/interpretation/final/`. Several of those files are over GitHub's 100 MiB limit, including the retired chunk 1 mesh `stage-7-complete-closed.obj` (115.9 MiB). The registered completes replaced it. Generated viewer bundles with a machine-specific esbuild path were also left out.

## Limitations

- The envelope is the stand-in. It is not the recovered Enclosure.
- Passages, windows, and the lab niche are scheduled in JSON and are not cut into the solids.
- Chunk 2 glass follows an outline that is entirely tagged glass.
- Chunk 3 Connect is still the unrepaired mesh: open edges and many components remain. The floor onward does not use that mesh as its solid.
- Cove fillets at 3, 4, and 5 ft failed the crease or volume gate. Chunk 1 floor stayed on v6.
- Chunk 2 and 3 slabs are about 0.5 to 1 ft, depending on the pass. Chunk 2's kept floor is the v8 plate.
- Drawings D05–D10 are provisional and marked stale. They are not production sheets.
- This is not the Final Enclosed Model, and it is not a replacement for A07.
- Academic packaging, research export, storage cleanup, and deployment stay deferred. Do not regenerate the sealed exports on this computer.

## Verification on Computer 3

`/lab/interpretation`, `/lab/slicing?model=chunk:chunk-1`, and `/lab/drawing` returned HTTP 200. The interpretation API returned the chunk catalogue. In the lab, chunk 1, chunk 2, and chunk 3 were listed, and chunk 1 finished loading its stage mesh (the reading state cleared, and the site map showed 20 clusters and 28,150 sq ft). The homepage request timed out once while the catalogue was being read. It was not changed in these commits.
