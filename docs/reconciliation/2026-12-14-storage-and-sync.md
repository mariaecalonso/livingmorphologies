# Storage and Computer 3 synchronization — 14 December 2026

Reuse the 6–8 December cleanup review at `C:\Users\User\Desktop\lm-cleanup-review`. Its `decisions.json` does not authorize deletion. Preservation packages were left in place. No semantic-runs directory was overwritten with a set-aside.

## Where things are

| Class | Location | Treatment |
| --- | --- | --- |
| Active project | `lm-integration-2026-12-14` on this computer. Dirty previous checkout: `Desktop\living morphologies`. | Develop in the integration worktree after the branch is published. Do not pull into the dirty checkout. |
| Authoritative research data | Tracked `data/skill3/final-selection.json`, `data/skill5/cluster-assemblies.json`, `data/skill5/evaluated-slices.json`, `data/skill5/drawings.json`, `data/skill5/herald-site.json`, `data/skill5/site-inputs-v1.json`, solidified meshes for the fifteen selections, semantic catalogs. | In Git on the integration branch. |
| Historical research archive | `Desktop\livingmorphologies-local-data-archive-2026-10-08`, `Desktop\living-morphologies-set-aside`, `lm-skill2-publish` (detached at `e2f72fa1`), October recovery branches. | Do not copy over live `data/semantic-runs`. |
| Reproducible visualization | Derived from the JSON meshes. `next.config.ts` traces the fifteen meshes and their `z0` pairs. | Do not replace the JSON with a packed viewer asset. |
| Presentation exports | `Documents\Living Morphologies\Workflow`. Complete PDF is `compiled\Living_Morphologies_Complete_Workflow.pdf` (6 December 2026, about 335 MB). Approved component decks are under the old checkout `exports\verify\`. See `2026-12-14-presentations.md`. | Do not overwrite. |
| Fabrication | Named in the cleanup review as further review (massing, aperture, Rhino). | Not moved. |
| Temporary caches and tests | `Documents\Living Morphologies\deploy-test-2026-12-07`, `deploy-package-2026-12-07`, `audit`. | Not a source of geometry. Safe to ignore for development. Do not delete in this pass. |
| Recovery backups | `Documents\Living Morphologies\recovery-2026-12-06`. Cleanup preservation: `lm-cleanup-review\preservation\drawing-lab` (verified, 12 files), `baseline-evaluation` (verified), `low-variation` (verified, entries match blobs). | Do not modify. |
| Academic package | `Desktop\Living Morphologies Academic Package`. | Outside Git. Required only for academic capture and ffmpeg. |
| Untracked pilot | `living morphologies\data\skill4\final-clusters-pilot` (16 files, about 48 MB). | Not on the integration branch. It is not the Final Cluster catalog. |
| Crawl handoff mesh | Git object on `experiment/crawl-capsules` only. | Provisional, checks fail. Not copied. |

Worktrees left in place: `living-morphologies-drawing`, `lm-low-variation`, `lm-skill2-baseline-audit`, `lm-skill2-publish`, and the dirty `living morphologies` checkout.

## What Computer 3 needs beyond Git

1. Published checkpoint `origin/integration/reconciled-2026-12-14` at `3c01045c`. Later local commits on that branch are not on the remote until a separate push is authorized. Computer 3 should branch from the published tip, not commit on the integration branch.
2. `npm ci` in that checkout. Node and the lockfile are enough for the app. Puppeteer-core needs Chrome, or `CHROME_PATH`.
3. The Workflow export folder, if presentation files are needed. It is not in Git. Copy it or set `WORKFLOW_EXPORT_DIR`. A full duplicate is hundreds of megabytes; do not make a second copy on this machine.
4. Optional: the Academic Package and `FFMPEG` / `LM_ACADEMIC_PACKAGE` / `LM_D7_SKILL` for academic scripts.
5. Optional: `LM_PUBLISH_WORKTREE` pointing at a clean Skill 2 publishing checkout. Do not run `--publish` without `LM_PUBLISH_CONFIRM=1`.
6. Not required for tonight: the crawl OBJ, the final-clusters pilot, the December deploy-test folders, or the October set-aside.

## Path variables

| Variable | Role | Default if unset |
| --- | --- | --- |
| `WORKFLOW_EXPORT_DIR` | Finished Workflow PDF and PNG archive | `<user>\Documents\Living Morphologies\Workflow` |
| `CHROME_PATH` | Export browser | Standard Chrome install, then the per-user Chrome install |
| `EXPORT_BASE` | Dev server for capture | `http://127.0.0.1:43141` |
| `LM_PUBLISH_WORKTREE` | Skill 2 publisher checkout | `<user>\Desktop\lm-skill2-publish` |
| `LM_PUBLISH_CONFIRM` | Must be `1` before the publisher commits and pushes | unset, so the publisher refuses |
| `FFMPEG` | Academic movie tools | ffmpeg-static inside the Academic Package |
| `LM_ACADEMIC_PACKAGE` | Academic folder | the Authors Unconfirmed package on the Desktop |
| `LM_D7_SKILL` | Professor package scripts | `Downloads\D7_ProjectPackage_Skill\D7_ProjectPackage_Skill` |
| `LM_NEXT_DIST_DIR` | Isolated Next output | `.next` |

`EXPORT_BASE` already defaulted to localhost. The other defaults now use the current user profile instead of `C:\Users\User`.
