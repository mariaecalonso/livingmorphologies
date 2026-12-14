# Presentation revision manifest — 14 December 2026

Nothing in this list was overwritten or deleted. The newest file is not the complete presentation.

## Latest complete presentation

`C:\Users\User\Documents\Living Morphologies\Workflow\compiled\Living_Morphologies_Complete_Workflow.pdf`

- Written 6 December 2026, 3:53 AM
- About 335 MB
- Manifest `Workflow\manifest.json` says identified 43, exported 43, generated 2026-12-06T06:32:33.610Z
- Chapter folders `00` through `08`, plus `png\`

## Why the registry says 40 and the archive says 43

The live registry (`scripts/export/registry.mjs`, checked again this session) lists 40 sheets. The 6 December archive has the same 40, plus three catalogue spreads inserted after Vertical Propagation “Final View”:

- `04a Final View — Lobby`
- `04b Final View — Workspace`
- `04c Final View — Gathering`

Those three are not registered sheets. `scripts/export/registry.mjs` says their labels come from the mounted catalogue at capture time. `scripts/export/system/spreads.mjs` still discovers them. Clustering Refinement is omitted from both counts because `CLUSTERING_REFINEMENT_ARCHIVED` is true.

40 registered sheets + 3 discovered Final View spreads = the 43-page archive. No chapter was dropped.

## Latest approved components

The 9 December ledger (`living morphologies\exports\current\ledger.json`) seals four media receipts. The file hashes match the files on disk.

| Component | File | Sealed SHA-256 prefix | Date |
| --- | --- | --- | --- |
| Workflow overview | `exports\verify\workflow-overview-slide\workflow-overview.pptx` | `4100283dc2a3a84b` | 7 December 2026, 2:35 PM. Manifest generated 2026-12-07T17:39:25Z. Status verified. |
| Rendering sequence | `exports\verify\rendering-slide\rendering.pptx` | `ac02c8f670b429ca` | 7 December 2026, 6:19 PM. Catalogue sequence, 20 images, 18 beats, not a new video. Status verified. |
| Cluster placement, final hold | `exports\verify\cluster-placement-hold\cluster-placement.pptx` | `af0edb389edf4039` | 7 December 2026, 5:29 PM. Plan and perspective play once for 30 seconds, then a final-frame still. Status verified. |
| Plan film | `exports\verify\cluster-placement-slide\plan.mp4` | `43cfb60172e0f974` | 7 December 2026, 4:41 PM. Same hash as `exports\scratch\mixed-pptx\plan.mp4`. |
| Perspective film | `exports\verify\cluster-placement-slide\perspective.mp4` | `aa4d89b68bd2f7a7` | 7 December 2026, 4:41 PM. Same hash as the scratch copy. |

The hold deck is the approved placement presentation. Two earlier decks are not replacements:

- `exports\verify\cluster-placement-slide\cluster-placement.pptx` (`395ec26ee2f680a0`, 4:53 PM) is the source the hold deck was built from.
- `exports\verify\cluster-placement-hold\poster-test.pptx` (`3099ff8a48fd8c58`, 5:06 PM) is a poster test.

## Scratch decks, not a complete presentation

`exports\scratch\mixed-pptx\` on 8 December 2026, 8:37–8:38 PM:

- `slide-01.pptx` — 32,709 bytes
- `slide-02.pptx` — 3.4 MB
- `slide-03.pptx` — 141 MB (`d1a4c4f5eaa19b7e`)
- `slide-04.pptx` — 34,239 bytes

These are single-slide compiler tests. Slide 01 is newer than the complete PDF and is not a full deck.

## Where presentations are not

No PowerPoint files were in the integration worktree `exports\`, `Documents\Living Morphologies\Workflow`, the Academic Package, or `lm-cleanup-review`. `exports\current` and `exports\snapshots` hold the 8–9 December ledger and audit, not decks. The Academic Package has `04_movies\000_probe_walkthrough.mp4` (13 December, 903 KB), a probe, not the Workflow film.

## Why the compiler wrote no new deck

`compile-pptx.mjs` writes nothing unless every slide background and every media item is `current`. The 9 December audit says `compiled:workflow-pptx` is uncertain because 113 member assets are not current, and `compiled:workflow-pdf` because 43 member sheets have no receipt. The four sealed media items above are current. The sheet PDFs exist in the Documents archive, but the ledger has no receipts for them, so the compiler correctly refused. No candidate deck was written on top of the approved files.

A new full deck still needs receipts for the 40 sheets plus the three Final View spreads, and recordings for the media the 9 December audit marked unsupported or uncertain (inactive playback, the enclosure sheet that stayed on “loading the building,” and the Physarum sequence whose videos did not decode).
