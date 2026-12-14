# Integration log — 14 December 2026

Rollback point: `0159117d2f07a60b1bc7633f2d1e6f1b8d3eae83` (`origin/main`, 13 December 2026, 18:01 -0500). Local tag `rollback/integration-2026-12-14-base` points at that commit. The existing `main` worktree was not moved.

Worktree: `C:\Users\User\Desktop\lm-integration-2026-12-14`  
Branch: `integration/reconciled-2026-12-14`  
Upstream: none. This branch is local until an authorized push.

Local commits on top of the rollback point:

1. `dd6be1f4` — portable Chrome, Workflow archive, and Skill 2 publish paths. Publisher refuses without `LM_PUBLISH_CONFIRM=1`.
2. `5911548d` — Designer's Notes website section and export split. Pilot catalog excluded.
3. The documentation commit that adds this folder.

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

## Not done in this branch

- No push, no deploy, no deletion, no `git clean`, no garbage collection, no reset of `main`.
- `scripts/verify-envelope-handoff.ts` was not run. It writes the handoff manifest.
- The full A07 interpretation analysis was not run.
- The 6 December Workflow PDF was not regenerated and was not overwritten.
