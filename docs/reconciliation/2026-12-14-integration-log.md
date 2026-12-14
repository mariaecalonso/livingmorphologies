# Integration log — 14 December 2026

Rollback point: `0159117d2f07a60b1bc7633f2d1e6f1b8d3eae83` (`origin/main`, 13 December 2026, 18:01 -0500). Local tag `rollback/integration-2026-12-14-base` points at that commit. The existing `main` worktree was not moved.

Worktree: `C:\Users\User\Desktop\lm-integration-2026-12-14`  
Branch: `integration/reconciled-2026-12-14`  
Upstream: `origin/integration/reconciled-2026-12-14` at `3c01045c`. Later commits stay local until a separate push is authorized.

Local commits on top of the rollback point:

1. `dd6be1f4` — portable Chrome, Workflow archive, and Skill 2 publish paths. Publisher refuses without `LM_PUBLISH_CONFIRM=1`.
2. `5911548d` — Designer's Notes website section and export split. Pilot catalog excluded.
3. `f76a8e62` — this reconciliation record.
4. `e6377c25` — TypeScript 5.9 buffer types in the cinematic loader and display-shell writer. Mesh values unchanged.
5. The commit that adds the verification table also removes `__readFinalForTest` from `app/api/enclosure/final-shell/route.ts`. Next.js rejected that extra route export. It had no callers.

## Decisions

| Source | Commit | What happened | Verification |
| --- | --- | --- | --- |
| `origin/main` | `0159117d` | Integration base. Drawing overlays D02 and D03, exploded view, `lib/enclosure/envelope-handoff.ts`, and `scripts/verify-envelope-handoff.ts` are already here. | `git merge-base --is-ancestor` of the Computer 1 handoff is 0. `lib/enclosure/primary-enclosure.ts` blob `6106f751` matches the handoff tip. |
| `handoff/computer-1/2026-12-10` | `b3bdc4a1` | Contained in main. Not merged again. The only enclosure code that differs from this tip to main is the 13 December handoff restoration. | Blob compare of Primary Enclosure. |
| `experiment/crawl-capsules` | `c5b5bb25` | Left isolated. Crawl, centerline, and capsule generators are not on the integration branch. | The branch is one commit ahead of `b3bdc4a1` and one behind main. |
| Envelope mesh on that same commit | `c5b5bb25` | Not copied. `data/envelope/handoff/envelope-handoff.json` is provisional, source `work-in-progress`, checks `fail` (non-manifold, self-intersection, parcel samples). The OBJ is about 62 MB. | Read from the branch. Not checked out. |
| `origin/feature/drawing-lab` | `06de39b9` | Not merged. Main already has the later Drawing studio, including furniture geometry, the test model, and drawing revision 6. The branch would remove that later code. | `git diff --stat origin/main origin/feature/drawing-lab` on drawing paths. |
| Local `feature/drawing-lab` | `0e0e697f` | Not merged. It publishes an older website workflow and deletes `moo-combined.tsx`, which main added in `b3bdc4a1`. | Commit stat. |
| `docs/drawing-lab-phases-5-8.md` | `06de39b9` | Copied as a historical method note. It does not replace the current studio. | File present. See `drawing-lab-phases-5-8-provenance.md`. |
| This computer, uncommitted | working tree on `4cfd9bcc` | Designer's Notes section, export registry split, and academic capture scripts were copied. The files were not touched by `4cfd9bcc..0159117d`. | Patch applied cleanly. `data/skill4/final-clusters-pilot` (about 48 MB) was left untracked on the old checkout. |
| October recovery and skill branches | various | Not merged. Unique files are older catalogs, plates, and routes. Main is the later implementation. | Ahead/behind counts and a sample of recovery-only paths. |
| Skill 2 publisher | `scripts/publish-lobby-catalog.ts` | Still commits and pushes when called. It now refuses unless `LM_PUBLISH_CONFIRM=1`. The default worktree is `Desktop\lm-skill2-publish` under the current user profile. The publisher was not run. | Code inspection. |

## Verification on 14 December 2026

| Check | Result |
| --- | --- |
| Designer's Notes registry | Pass. Nine captures. Workflow compile excludes them. |
| `npx tsc --noEmit --incremental false` | Pass after `e6377c25`. TypeScript 5.9.3. |
| `npm run build` with an 8 GB Node heap | Pass. Next.js 16.3.5, webpack. Compiled in 39.6s, TypeScript in 6.7s, 59 static pages. First attempt failed because the final-shell route exported a test helper. |
| Serverless traces | `/api/vertical/[[...path]]`, `/api/vertical/z0`, `/api/skill4/handoff`, and `/lab/vertical` each list all 15 solidified meshes and `semantic-runs/vertical-void/z0/351.bin`. `/api/rendering/catalogue` lists `public/rendering/catalogue.json`. |
| Deletions versus `0159117d` | None. Primary Enclosure blob remains `6106f751`. |
| Dirty `main` checkout | Still `4cfd9bcc`, still modified. Not reset. |
| Publisher | Not run. |
| Envelope handoff verifier | Not run. It writes the manifest. |
| Full A07 interpretation | Not run. |
| Browser walkthrough of the labs | Not run. |
| Workflow PDF regeneration | Not run. The 6 December PDF was not overwritten. |

Hosting is still unverified. The traces include the required meshes, and they also pull large historical preview archives into some vertical functions. That size is a deploy question, not a missing-geometry failure.

## Not done in this branch

- No push, no deploy, no deletion, no `git clean`, no garbage collection, no reset of `main`.
- `scripts/verify-envelope-handoff.ts` was not run. It writes the handoff manifest.
- The full A07 interpretation analysis was not run.
- The 6 December Workflow PDF was not regenerated and was not overwritten.

## Release organization — later on 14 December 2026

Published remote tip remains `3c01045c`. Further commits are local until a separate push is authorized.

| Function | Before | After |
| --- | --- | --- |
| `/api/vertical/[[...path]]` | 1,798 MB | 150 MB |
| `/api/vertical/z0` | 1,728 MB | 335 MB |
| `/lab/vertical` | 1,729 MB | 335 MB |
| carved-mass dataset route | inside the catch-all | 250 MB, on its own route |

The catch-all keeps the 15 solidified meshes, their 15 pose `run.json` files, Pareto propagation files, and the process replay. It no longer carries the 712 MB of unselected Pareto drawings, the pose archive PNGs, or the experimental carved-mass set. The z0 route and the vertical lab page keep the 15 selected drawings, `catalog.json`, and the semantic z0 snapshots. A copy of the catch-all data files outside this worktree opened `vertical-void-351-N24.json` with positions and normals. `lm-view-pack-v1` was not substituted for that JSON.

Presentation manifest: `2026-12-14-presentations.md`. Branch retirement proposal: the end of `2026-12-14-branches.md`. Neither was executed.
