# Operating both export systems

The research exporter and the academic packager stay separate. They share surface discovery, capture planning, graphic classification, the output registry, recording profiles, and the privacy review.

The project is still changing. These commands prepare and check the machinery. They do not produce the final archive.

## Research export

From the repository:

```
npx --yes tsx scripts/export/cli.mjs registry
npx --yes tsx scripts/export/cli.mjs audit
npx --yes tsx scripts/export/cli.mjs selective --id <id>
npx --yes tsx scripts/export/cli.mjs selective --id <id> --execute
```

`registry` prints the live Workflow sheets and Designer's Notes pages. `audit` classifies the research ledger and does not write media. `selective` without `--execute` only plans. `--execute` stages one asset under `exports/scratch`. The Documents Workflow archive and `exports/workflow` are not promotion targets.

## Shared discovery

```
npx --yes tsx scripts/academic/verify-infrastructure.mjs
```

That command discovers the current Home, Workflow, Lab, and withdrawn Designer's Notes surfaces, builds capture plans, and runs the fixture checks. Adding a chapter or an `app/lab/**/page.tsx` changes the next discovery. Counts are not stored as a fixed list.

Website capture plans name Workflow, Lab, and the academic website. Designer's Notes is withdrawn from those members. Its source file and previous academic captures stay in the project for the professor's package. Planning does not render the archive.

## Academic package

The professor's `init.mjs` and `check.mjs` are used unchanged.

```
node <skill>/scripts/init.mjs --out <folder outside the repo> --year 2026 --title "Living Morphologies" --authors "Name Surname, Name Surname"
node <skill>/scripts/check.mjs <package folder>
```

`contact-sheet.mjs` imports Playwright. Playwright is installed in the parent of the skill folder, so the skill source is unchanged and the script can find the package. Research sheet capture still uses the project's Puppeteer path.

`scripts/academic/orchestrate.mjs` calls those two. `resumePackage` is the way back into an existing folder: run the checker and continue from its FAIL lines. Do not start a second tree.

`process-record.mjs` copies agent instruction text, phase reports, and the git timeline into `06_process`. It writes `decision_candidates.json` with empty student reasoning. It does not write `statement.md` or `ai_use.md`. Provisional website essays stay in the project file.

Chat history is imported only from a folder of files the team exported. If that folder is absent, `chat/NOT_AVAILABLE.md` is written. `reviewTree` flags keys in text files and in nested zip archives before those files are treated as ready.

A milestone record reads `lib/site-map.ts` and `app/lab/**/page.tsx` from the named commit. It does not build a worktree unless `--isolate` is added later. The current registry is not applied to that commit.

`source-assessment.mjs` classifies one commit with the professor's bulk rules plus paths the source actually names. It records restore folders and does not write `source.zip`. A built site over 1 GB is omitted with `DIST_NOT_INCLUDED.md`, which is the professor's own condition. Offline Lab computation is not claimed.

## Recording

Frame profiles are `panoramic` (3840 × 1120, 30 fps, 24:7), `classroom` (1920 × 560, 30 fps, 24:7), and `broadcast1080` (1920 × 1080, 30 fps). Quality profiles remain archival, submission, presentation, and preview. The walkthrough plan uses each sheet's authored hold. It does not apply one six-second dwell.

The fixture recorder writes a short local movie with a section change, a canvas simulation, and a moving shape. It is not the website walkthrough.

## Commands verified on 13 December 2026

On the computer that verified these commands, Playwright was installed in the parent of the D7 skill folder (`Downloads\D7_ProjectPackage_Skill\node_modules`). The skill folder itself was not changed. Node resolves `playwright` by walking up from `scripts/lib`. Set `LM_D7_SKILL` when that folder is somewhere else.

```
node <skill>/scripts/contact-sheet.mjs --in <scratch>/contact-in --out <scratch>/contact_sheet.pdf --title "Living Morphologies"
npx --yes tsx scripts/academic/capture-samples.mjs --out <scratch>/capture
npx --yes tsx scripts/academic/capture-lab.mjs --out <scratch>/lab
npx --yes tsx scripts/academic/export-samples.mjs --out <scratch>/assets
npx --yes tsx scripts/academic/assemble-sample.mjs --out <scratch>/packages --diag <scratch>
npx --yes tsx scripts/academic/capture-published-revision.mjs
```

The diagnostic folder for that run was the system temp directory `lm-diag`. `capture-published-revision.mjs` now uses `os.tmpdir()`.

`capture-lab.mjs` opens Physarum Logic and Slicing at `?wall=1&frame=1` without forcing the workflow stylesheet over the Lab. Designer's Notes is not a website capture target. `export-samples.mjs` hashes the enclosure OBJ, writes a GLB of its first 240 vertices, and copies one excluded GIF to prove restoration. `assemble-sample.mjs` calls the professor's init and check. It does not write `statement.md` or `ai_use.md`.

## What is still not operational

- The Lab PDF from the first capture pass is not a usable Lab sheet. The verified Lab outputs are the two PNGs and the navigation movie.
- The GLB contains the first 240 vertices of the enclosure OBJ. The full face list was not converted. No 3DM file is in the project.
- Filament rasters used for the contact sheet are 160 × 160. They do not meet the 2000-pixel academic image rule.
- The twelve PowerPoint producers were not recorded.
- A Next.js offline build was not made. A static server can serve an extracted drawing.
- An older assignment deployment was not captured. The published homepage was.
- The academic checker stays failed until the students write the statement, the AI-use statement, and the decision reasoning.
