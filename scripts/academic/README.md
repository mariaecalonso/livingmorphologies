# Academic packaging

This is the Design 7 package path. The research exporter in `scripts/export` stays the system for the Workflow archive.

Shared pieces already in the research exporter: workflow page discovery, sheet paths, dependency reading, the Designer's Notes page list, and Chrome capture. This folder adds the academic audit, the Lab capture registry, the 3840 × 1120 walkthrough probe, and the staging script.

The package itself is written outside the repository. Planning scripts do not write `exports/workflow`, the Documents archive, or the research ledger.

```
npx --yes tsx scripts/academic/stage-package.mjs
npx --yes tsx scripts/academic/audit-sheets.mjs --out <package>/02_site/sheet-audit.json
npx --yes tsx scripts/academic/lab-capture-registry.mjs --out <package>/02_site/lab-capture-registry.json
npx --yes tsx scripts/academic/video-probe.mjs --out <package>/04_movies --ffmpeg <ffmpeg>
```

3840 × 1120 at 30 fps is 24:7 and 1120 pixels tall. Conventional 1080p is 1920 × 1080. The academic movie does not use the PowerPoint producers and does not pad the frame with black.
