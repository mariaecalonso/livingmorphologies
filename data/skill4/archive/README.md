# Skill 4 archive

Active production Final Clusters live in `data/skill4/final-clusters-pairs`, `data/skill4/final-clusters`, and `data/skill4/final-clusters-catalog.json` (generator `skill4-final-clusters-v5`).

## Legacy placement geometry (read-only for saved assemblies)

- `data/skill4/finished-programs/` — twelve-activity Client-ranked catalog. **Not used for new placements** after v5; occupancy ids still resolve here when needed.
- `data/skill4/finished/` — legacy shrink-wrap meshes for those programs.

## Superseded Final Cluster catalogs

Each `final-clusters-v4/<timestamp>/manifest.json` records a snapshot taken before a full `--fresh` v5 regeneration. Pair JSON and meshes from older generator ids may remain in the folders above until replaced.

## Research (still active)

- `data/skill6/compatibility.json` — Initial Cluster compatibility cache (informative input).
- `data/skill6/hybrid-connectable.json` — hybrid transition research cache.
- `data/skill6/atlas/v1.json` — validated pair poses (informative where compatibility is sparse).
- Browser Hybrid Lab catalog (`lm-skill4-catalog`) — exploratory only.