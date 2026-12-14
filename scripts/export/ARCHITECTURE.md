# Export system

The working tree is the source of truth. An export is current only when the artifact file is present, its SHA-256 matches the receipt, the dependency fingerprints match, and the parameters match. A declared path with no file is missing. Modification times and Git commits are not used, because the tree may contain uncommitted work.

Sealed evidence stays in `exports/verify`. Finished PDF and PNG archives stay where they already are (`exports/workflow`, `exports/workflow/png`, and `WORKFLOW_EXPORT_DIR`). Historical snapshots stay in `exports/snapshots/<label>`. The current ledger and the latest audit stay in `exports/current`. A mode never overwrites a snapshot, the sealed evidence, or those archives.

## Commands

From the repository root:

```
npx --yes tsx scripts/export/cli.mjs audit
npx --yes tsx scripts/export/cli.mjs selective --page Rendering
npx --yes tsx scripts/export/cli.mjs selective --id media:08-renders
npx --yes tsx scripts/export/cli.mjs selective --family png
npx --yes tsx scripts/export/cli.mjs incremental
npx --yes tsx scripts/export/cli.mjs regenerate
npx --yes tsx scripts/export/cli.mjs selective --id media:08-renders --execute
npx --yes tsx scripts/export/cli.mjs selective --id <id> --execute --promote
npx --yes tsx scripts/export/cli.mjs snapshot --label <new-name>
npx --yes tsx scripts/export/cli.mjs registry
npx --yes tsx scripts/export/system/check-ledger.mjs
npx --yes tsx scripts/export/system/check-execute.mjs
npx --yes tsx scripts/export/system/check-connect.mjs
npx --yes tsx scripts/export/system/verify-sheets.mjs
npx --yes tsx scripts/export/system/sample-timelines.mjs
npx --yes tsx scripts/export/system/check-lifecycle.mjs
npx --yes tsx scripts/export/system/verify-mixed-pptx.mjs
```

`audit` writes `exports/current/audit.json` and updates `exports/current/ledger.json`. It does not write media.

`selective` plans one page, one id, or one family. `incremental` plans assets that are outdated, missing, added, or uncertain. `regenerate` plans every asset that is not unsupported. All three report unsupported records. Without `--execute` they do not launch a producer. `--write` is the same flag as `--execute`.

`--execute` stages the selected work under `exports/scratch/<label>`. A sheet or compiled document run is limited to one asset unless `--allow-bulk` is also set. Verification runs before a receipt is written. The receipt in the stage is provisional.

`--promote` copies a verified staged file into `exports/current/artifacts` and then updates the ledger. A failed verification does not replace an accepted file. `exports/workflow`, `exports/verify`, `exports/snapshots`, and `WORKFLOW_EXPORT_DIR` are not promotion destinations.

`snapshot` copies the ledger and the audit into a new folder. If that label already exists, the command stops and the existing folder is left as it is. A snapshot is not a media archive.

`registry` prints the live chapter sheets and the Final View spreads discovered from `components/final-morphology-catalogue.tsx`.

## Modes

| Mode | Result |
|---|---|
| audit | Classify every catalogued asset. |
| selective | Plan one selection. |
| incremental | Plan only assets whose validity failed, plus uncertain coverage. |
| complete regeneration | Plan every asset that is not unsupported. `--execute` stages that plan and refuses more than one sheet or compiled document unless `--allow-bulk` is set. |
| versioned snapshot | Freeze the ledger and the audit under a new label. |

An asset is `current` only when its coverage is complete, every dependency file is present, the artifact file is present, the artifact hash and every dependency fingerprint match the receipt, and the parameters match. A missing artifact is `missing`, not current. A hash or parameter mismatch is `outdated`. Incomplete coverage is `uncertain`. `uncertain` is not treated as current.

`added` means the id was not in the previous ledger. `removed` means the previous ledger had an id the catalogue no longer has. Removed files are not deleted.

`unsupported` means the record has no producer, or its type or method is not one this system knows. Those records are listed. They are not omitted and they are not described as unchanged.

## What is discovered dynamically

- Sheets come from `lib/demo-workflow/chapters.ts` through `scripts/export/registry.mjs`. A chapter, page, or hold change changes the chapter fingerprint.
- Designer's Notes come from `content/designers-notes/notes.source.json` through `scripts/export/designers-notes-registry.mjs`. The compiled notes document is the statement plus one capture per decision. Those captures are not members of the Workflow PDF or the Workflow deck. `npx --yes tsx scripts/export/verify-designers-notes.mjs` checks that split without capturing a sheet.
- Sheet hold times come from `scripts/export/playback.mjs` and from `holdMs` on the chapter pages.
- The rendering sequence comes from `public/rendering/catalogue.json` and the beat list in `components/demo-workflow/rendering-playback.tsx`. The number of renders is not stored in the exporter. `scripts/export/targets/rendering-sequence.mjs` walks the current catalogue.
- Final View spreads come from the `ROWS` list in `components/final-morphology-catalogue.tsx`. Each discovered row is a PDF asset and a PNG asset, with that file, `data/skill3/final-selection.json`, and the derived row list as dependencies. A parse failure adds an explicit uncertain asset.
- Presentation records come from `exports/assets/inventory.json` `presentationMedia.items`. A kind or export method that is not already known is reported as unsupported.

A graphic that exists only in a component, and is not in that inventory, is outside the catalogue. The audit states that limit. It does not pretend the inventory is a complete DOM scan.

## Producer status

`verified` means the producer method passed an isolated check, or a sealed presentation method was accepted. That status is not an artifact receipt. `implemented` means the runner can call it and a page-level capture has not been verified. `bound` means a workflow record uses a shared producer and has not itself been recorded. `unsupported` means the portable media record names a blocker, or no runner is claimed.

| Producer | Status | What it does |
|---|---|---|
| `workflow-pdfs`, `workflow-pngs` | implemented | Existing sheet capture. `--execute` sets `WORKFLOW_EXPORT_DIR` to the stage. A spread id also sets `WORKFLOW_EXPORT_SPREADS` and `WORKFLOW_EXPORT_SPREAD_ONLY`. |
| `compile-pdf` | verified | Copies pages in order. Page size, vector operators, image streams, and bookmarks stay. The workflow file is not written while any member is not current. |
| `compile-pptx` | verified gate | Uses `assembleDeck` in sheet order. An unverified background or media record stops the build before PowerPoint runs. The workflow deck was not assembled. |
| `embed-gif`, `mp4-final-hold`, `image-sequence` | verified | Sealed presentation behavior below. `--execute` reuses the sealed file. |
| `retrieve-original` | verified | Copies one GIF, MP4, or WebM and checks the hash. |
| `record-canvas` | verified | Canvas frames, and an SVG print that stays vector. |
| `record-webgl` | verified | WebGL drawing-buffer readback. |
| `record-simulation` | verified | Deterministic seeded frames. |
| `record-interactive` | verified | Deterministic control sequence and held result. |
| `physarum-sequence` | implemented | Reads the clip list, delays, and film end from `app/lab/physarum-video/physarum-video-stage.tsx` and `physarum-video-graphics.tsx`. It does not encode the movie. |

A shared producer that passes on a fixture does not verify a workflow record. `probe-media.mjs` opens the live workflow, samples the element inside that record's inventory box, and writes `exports/current/component-checks.json`. The catalogue marks a record verified only when that file says the mounted component was moving and its hold is a loop. A failed or unfinished check is `unsupported`. Binding alone stays `bound` only when no component check exists yet.

## Verified presentation records

These remain the sealed presentation behaviors.

| Record | Behavior | Evidence |
|---|---|---|
| `wf-film-research`, `wf-film-generative` | Original GIF bytes, embedded, looping, 24:7 slide, clean plate, background bytes restored | `exports/verify/workflow-overview-slide` |
| `06-placement` | Archival H.264, two synchronized views, no loop, final-frame still held after the film | `exports/verify/cluster-placement-hold` |
| `08-renders` | Original catalogue images, authored beat order and timing, contain framing, final image held, playback restarts on return | `exports/verify/rendering-slide` |

Quality profiles for new MP4 recordings live in `scripts/export/targets/video-quality.mjs`. Archival is the default. Submission, presentation, and preview are defined and are not encoded unless a caller selects them.

Slide geometry lives in `scripts/export/targets/presentation.mjs`. The sheet is 1920 × 560, 24:7. Overlay boxes are measured live. Inventory coordinates are an audit, not placement. Media is embedded. PowerPoint may compress a PNG on insert. The package writer puts the original bytes back and checks width, height, and hash.

One-shot video holds the last frame with a still placed above the film. Stopping or hiding the film covers that still. The rendering sequence uses PowerPoint appear and exit effects on the original pictures. It is not converted to MP4.

The compiled workflow PDF becomes current only when every member sheet is current. Until then `--execute` on `compiled:workflow-pdf` writes a failure report and no PDF. `compiled:workflow-pptx` uses the same rule for PNG backgrounds and media, then calls the existing slide assembler. The full deck was not assembled.

## Dependency coverage

Each of the 43 sheets fingerprints `chapters.ts`, the hold table, the page component, and every file path named by that page in `exports/assets/inventory.json`. A Final View spread also fingerprints `components/final-morphology-catalogue.tsx`, `data/skill3/final-selection.json`, and the solidified mesh for each mounted selection in that row. A missing file keeps the sheet uncertain. A complete list still needs a verified export and `--promote` before the sheet is current.

## Promotion

1. Run one asset with `--execute`. The file stays in `exports/scratch`.
2. Read the staged verification. A failure stops here.
3. Run the same asset with `--execute --promote` only when that verification passed.
4. The runner copies the staged bytes into `exports/current/artifacts`, checks the hash, and only then writes the ledger receipt.
5. If the copy or the ledger write fails, the previous accepted file is put back.

## Timeline checks

`sample-timelines.mjs` is the local diagnostic for presentation records that are not sealed. It waits until the workflow header has hydrated, then steps a page clock (`requestAnimationFrame`, and timers of 32ms or more) to authored marks. It measures the visible sheet, not the inventory box. Its scratch output is `exports/current/timeline-checks.json` and is not required to classify the catalogue.

The portable record is `scripts/export/system/known-media.json`. Producer method status is `scripts/export/system/producers.mjs`. Both travel with the source. Neither stores generated media or a machine path. A checkout without `exports/verify` still reports the known blockers.

Three facts stay separate:

- `componentReadiness` — the component mounted, or it did not. This comes from the portable record.
- `playbackVerification` — `initial-intermediate-final` when the mounted component changed across the marks and the last mark reached the authored duration. Anything short of that is named. This comes from the portable record.
- `artifactValidity` — `sealed-file` only when the artifact file is present and its hash matches the receipt. A declared file that is absent is `missing`. A timeline change is `no-deliverable`. A receipt without a file and a hash is not kept.

`navigation.mjs` waits for hydration before the first chapter click. The Video circle does nothing until that fiber exists.

## Physarum sequence

`video-physarum` is not one media file. `loadPhysarumFilm` reads the authored clip list. The current source is eight clips — network, detail, record-c, recording, front, record-b, project, record-a — ending at 24.72 seconds, with no loop and a last-frame hold. On the hydrated Video page the stepped clock opened 0, then 3, then 6, then all 8 windows at those marks. The source videos had not decoded a frame (`videoWidth` 0). No movie was encoded.

## Regeneration and the incremental lifecycle

`check-lifecycle.mjs` builds a temporary fixture. It does not touch research files, `exports/verify`, or the finished archives. It covers the four accepted producer kinds with stand-in bytes: `embed-gif` twice, `mp4-final-hold`, and `image-sequence`. Each starts current. Changing that fixture's bytes makes only that receipt outdated. An untouched fixture stays reusable. One changed fixture is regenerated, verified, and promoted, and the ledger updates after the copy. The other changed fixtures stay outdated. A compiled presentation that still contains an outdated member is refused and the assembler is not called. After every member is current, assembly runs.

The sealed files in `exports/verify` remain the accepted artifacts where they exist. `--execute` reuses one only when the audit classified it current, which requires the file and a matching hash. `check-execute.mjs` proves reuse and refusal with a temporary fixture. Reading a real sealed file is optional and does not decide that check.

## Mixed presentation

`verify-mixed-pptx.mjs` writes four slides under `exports/scratch/mixed-pptx`. Slideshow playback is `scripts/export/targets/play-workflow-slide.ps1`. The player waits about 800ms before the first capture, so holds and sequence cuts have to be longer than that warmup.

Confirmed in a windowed slideshow: the static plate, both GIFs on one slide, both placement MP4s playing, the image sequence changing from the first still to the held still. At 4.5 seconds the left film was covered by its hold still and the right film was still showing. PrintWindow did not show the GIFs change frame between captures. This is not the workflow deck.

## Sheet verification

`verify-sheets.mjs` runs the PDF and PNG producers for the Client page and the first discovered Final View spread. Those files stay in `exports/scratch/client-pdf`, `client-png`, `spread-pdf`, and `spread-png`. They are not promoted.

## Receipts

Each sealed receipt stores the artifact path, the artifact SHA-256, the manifest path, the producer, the parameters, the quality profile when one applies, the dependency hashes, and `verification.status`. The ledger contract is `living-morphologies-export-ledger-v1`.

Dependency roles include `media`, `component`, `geometry`, `chapter-structure`, `hold`, `beat-list`, `data-revision`, `framing`, `animation-parameters`, `quality`, and `derived`. A derived fingerprint is a hash of a computed value, such as the rendering span list. It is not a file date.

## Configuration

- `EXPORT_BASE` — dev server for a capture. Default `http://127.0.0.1:43141`.
- `WORKFLOW_EXPORT_DIR` — finished PDF and PNG archive outside the repo. The mode runner does not write there.
- `EXPORT_DPR` and `CHROME_PATH` — capture session in `scripts/export/capture.mjs`.
- `WORKFLOW_EXPORT_TITLES`, `WORKFLOW_EXPORT_SPREADS`, `WORKFLOW_EXPORT_SPREAD_ONLY` — sheet-producer filters. `--execute` sets them for one staged sheet. The finished archive path is not used.

## Procedure for a later change

1. Run `audit`.
2. Read `unsupported` before planning media. A new type is named there. Known playback blockers are in `scripts/export/system/known-media.json`. A short component probe does not clear one.
3. Read `uncertain` and `requiresRegeneration`. Do not publish an asset from those lists as current.
4. Reuse `reusable` ids. Their sealed files stay where they are.
5. For one changed asset, run `selective --id <id> --execute`. A current verified record is reused. A sheet is staged and verified. Add `--promote` only after that verification passes. Do not replace a snapshot or a sealed file.
6. Run `snapshot --label <new-name>` when the ledger should be kept. Pick a new label.

## Modules

- `system/fingerprint.mjs` — content hashes
- `system/catalog.mjs` — live catalogue, spreads, and producer names
- `system/ledger.mjs` — receipts and the current / outdated / missing / uncertain / unsupported decision
- `system/modes.mjs` — the five modes
- `system/execute.mjs` — staged execution, reuse, and failure reports
- `system/stage.mjs` — scratch directories and the promotion gate
- `system/sheets.mjs` — the PDF and PNG producer environment
- `system/compile-pdf.mjs` — ordered PDF compilation
- `system/compile-pptx.mjs` — deck gate over the existing slide assembler
- `system/sheet-dependencies.mjs` — sheet component, data, and geometry fingerprints
- `system/bind-media.mjs` — shared-producer binding for presentation records
- `system/check-connect.mjs` — binding, deck refusal, and promotion fixtures
- `system/verify-sheets.mjs` — one regular sheet and one Final View spread
- `system/record.mjs` — shared canvas, SVG, WebGL, simulation, and interactive recorders
- `system/producers.mjs` — producer method status. A verified method is not an artifact receipt
- `system/known-media.json` — portable component readiness, playback verification, and known blockers
- `system/spreads.mjs` — Final View row discovery
- `system/check-ledger.mjs` — fixture checks, including snapshot refusal
- `system/check-execute.mjs` — fixture checks for staging, compilation, retrieval, and the shared recorders
- `system/physarum-film.mjs` — authored Physarum clip order and film end
- `system/sample-timelines.mjs` — authored-clock samples of unsealed presentation records
- `system/check-lifecycle.mjs` — fixture regeneration, promotion, and compiled-document refusal
- `system/verify-mixed-pptx.mjs` — four-slide mixed presentation
- `registry.mjs`, `names.mjs`, `navigate.mjs`, `playback.mjs`, `measure.mjs`, `capture.mjs` — shared sheet capture
- `targets/presentation.mjs`, `targets/presentation-package.mjs`, `targets/video-quality.mjs`, `targets/rendering-sequence.mjs` — verified presentation behavior

## Limitations

- A sheet whose inventory text names no file stays incomplete until that path can be resolved. Coverage does not treat a prose description as a fingerprint.
- The inventory can lag a component that has not been audited.
- A timeline change does not make a media file current. Current requires the artifact file, its hash, matching dependencies, and a valid receipt.
- `video-physarum` opened all eight windows on the stepped clock. The clip videos had not decoded, and no movie file was written.
- Records that stayed still, or whose authored end was past the stepped marks, stay unsupported. Those findings are in `scripts/export/system/known-media.json`.
- The mixed slideshow showed the right film's hold still underneath the playing video.
- `--allow-bulk` is required before more than one sheet or compiled document runs. The full PowerPoint was not assembled.
- Snapshots and the finished PDF and PNG archives are not promotion destinations.
