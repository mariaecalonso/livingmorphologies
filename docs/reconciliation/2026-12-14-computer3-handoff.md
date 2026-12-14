# Computer 3 handoff — 14 December 2026

Develop from `integration/reconciled-2026-12-14` after it is pushed. Do not pull that branch into a dirty or divergent checkout. Do not reset the checkout at `Desktop\living morphologies` on the computer that prepared this branch. That checkout is `main` at `4cfd9bcc` and still has local files that were intentionally left there.

## Checkpoint

- Repository: `https://github.com/mariaecalonso/livingmorphologies.git`
- Remote main, verified 14 December 2026: `0159117d2f07a60b1bc7633f2d1e6f1b8d3eae83`
- Integration branch: `integration/reconciled-2026-12-14`
- Rollback tag, local until pushed: `rollback/integration-2026-12-14-base` at `0159117d`
- Prepared in: `C:\Users\User\Desktop\lm-integration-2026-12-14`

Until the push below is authorized, Computer 3 cannot fetch this branch from GitHub.

## Safe arrival

Use a new directory. Do not run this inside an existing checkout that has uncommitted work.

```powershell
git clone https://github.com/mariaecalonso/livingmorphologies.git "C:\Users\User\Desktop\living-morphologies"
cd "C:\Users\User\Desktop\living-morphologies"
git fetch origin
git switch -c integration/reconciled-2026-12-14 origin/integration/reconciled-2026-12-14
npm ci
```

If a checkout already exists and `git status` is clean and the branch is `main` at `0159117d` or behind it with no local commits:

```powershell
git fetch origin
git switch -c integration/reconciled-2026-12-14 origin/integration/reconciled-2026-12-14
npm ci
```

If `git status` shows modifications, untracked research, or the branch is not `main`, stop. Copy that work to another folder or commit it on its own branch first. Then fetch into a new clone. Do not `git pull`, `git reset`, or `git clean`.

## Install and paths

Node dependencies come from `npm ci`. The app listens on `0.0.0.0:43141` (`npm run dev`, which uses webpack).

Set these when the defaults are wrong. Defaults are under the current user's profile.

```powershell
$env:WORKFLOW_EXPORT_DIR = "$env:USERPROFILE\Documents\Living Morphologies\Workflow"
$env:CHROME_PATH = "C:\Program Files\Google\Chrome\Application\chrome.exe"
$env:EXPORT_BASE = "http://127.0.0.1:43141"
```

Copy or point `WORKFLOW_EXPORT_DIR` at the existing Workflow archive if the presentation PDFs are needed. They are not in Git. The complete file there is `compiled\Living_Morphologies_Complete_Workflow.pdf` from 6 December 2026.

Do not copy `living-morphologies-set-aside` or the 8 October local-data archive over `data/semantic-runs`.

## What to work on

The skill registry is `docs/reconciliation/2026-12-14-skill-registry.md`. Current responsibilities that are actually open:

- Architectural Interpretation still does not emit the Current Integrated Architectural Model. Do not treat readings as that model. Stay inside the void outer shell.
- Enclosure's Final Enclosed Model checkpoint is not implemented. Primary Enclosure stays locked.
- The envelope handoff code is restored. The only committed mesh is the provisional OBJ on `experiment/crawl-capsules`, and its checks fail. Do not promote it.
- Drawing D03 is `missing-slice`. Do not recut S01–S04 to fix it.
- Designer's Notes is on the website and in the export registry. It is not part of the Workflow PDF.
- The 6 December Workflow PDF predates `0159117d` and Designer's Notes. Regenerating it is a separate export job. Write a new file. Do not overwrite the 6 December PDF.

## Leave alone

- `experiment/crawl-capsules` crawl, centerline, and capsule code.
- `feature/drawing-lab` and `stash@{3}` on the preparing computer.
- October recovery branches and the Skill 2 publisher's automatic push.
- `scripts/lobby-semantic-v1.ts --publish` unless `LM_PUBLISH_CONFIRM=1` and `LM_PUBLISH_WORKTREE` point at a checkout you mean to update.
- Hosted deployment. Local build readiness is not a Vercel deploy. Do not upload research data or change Vercel settings as part of arriving.

## Checks before editing

```powershell
git rev-parse HEAD
git status -sb
npx tsc --noEmit --pretty false --incremental false
```

`HEAD` should be the integration tip named in the integration log, not `4cfd9bcc`. `git status` should be clean. Then open the labs you are about to change. A page response of 200 is not a laboratory check.

## Publish this checkpoint

Run these on the preparing computer, from the integration worktree, only after authorization. They do not update `main`.

```powershell
cd "C:\Users\User\Desktop\lm-integration-2026-12-14"
git push -u origin integration/reconciled-2026-12-14
git push origin refs/tags/rollback/integration-2026-12-14-base
```
