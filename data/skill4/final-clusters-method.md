# Final Cluster production method

The production catalog holds 161 validated clusters: 23 in each of seven categories. Indexes 0–19 are the earlier 140. Indexes 20–22 are the validated Compact Growth assemblies, appended without regenerating geometry. Index 19 was appended after the first freeze. Geometry is not regenerated to tidy the record.

## Shared seating

Every stored cluster was seated by `growDirectCluster` in `lib/skill4/final-clusters.ts`.

- Connections are hybrid only. Compatibility, atlas poses, and the hybrid-connectable cache supply faces, orientations, and separation. They are not a second joint type.
- A second copy of one archetype is allowed. Its move score is multiplied by 0.42. A third copy is rejected.
- Occupied faces are not reused.
- The root stays upright. Its only rotation is a quarter-turn about world up.
- The search backtracks at most eight steps when a depth has no legal move.
- Linear, angular, branching, and vertical change the score of the next edge. They are not the saved classification. Realized growth is read from the seated poses and the tree.

The pseudorandom sequence is `seedFor(categoryId, catalogSlot * 1000 + retryAttempt + 17)`.

`seedFor` is FNV-1a over the text `categoryId:thatNumber:final-v3`, offset basis 2166136261, prime 16777619. The same slot and the same retry reproduce the same sequence. A different category, slot, or retry does not.

The soft preference is separate from that sequence. It is `(catalogSlot + shift) mod 4` over linear, angular, branching, vertical. `shift` is 0 until the retry counter passes 40, then `floor(retry / 20)`.

Hybrid connector generation and assembly validation run only after the tree has returned a complete seating. A failed connector or a failed validation discards that attempt. It does not edit the parents.

Separation stored on an edge is the registration-center distance in model units. One model unit is one foot. The registration cell is 20 units wide. The surface gap shrinks as compatibility strength rises.

## What was not the same

Indexes 0–14 and indexes 15–18 share the seating function above. They do not share one diversity rule, and the closing index does not share the earlier connector sample.

Indexes 0–14 were accepted while the diversity rule was still changing. Workspace + Workspace, Lobby + Workspace, Gathering + Gathering, and Mixed Program finished in the first parallel batch, when a non-small pool could reject a cluster for a repeated structure signature alone. Lobby + Lobby was completed after a small pool was allowed to keep a repeated structure if the seed differed. Lobby + Gathering and Workspace + Gathering were completed after the heterogeneous key also required a different archetype multiset and preference. Those three rules are not one experiment. The stored meshes were not rebuilt to make them match.

Indexes 15–18 used a geometric key: archetype, 1-unit position, and quarter-turn. A new seed alone was not enough. Connector selection still built the representative wave H01, H03, H05, H08, H13, H15, H18, H21, H23, H25, and opened the rest of the field only if that wave had no ready connector. On those 182 edges the extended wave was never opened. The scorer still preferred the center column, so the retained connectors were H08, H13, and H18.

Index 19 does not sample that ten-cell wave. Production selection is only H08, H13, and H18: equal parent influence, three transformation intensities. H12 and H14 are not production candidates. If none of the three is valid, the attempt is dropped and the pose is retried. The 5 × 5 field remains the research and manual field. It is not a trained map and it is not an optimization.

The target size for index 19 is the least common of 6, 7, and 8 already stored in that category. A tie uses the smaller size. In the frozen 133, every category had three 6-tile clusters and two each of 7 and 8, so the tie selected 7. The appended records are gathering-gathering:19, lobby-gathering:19, lobby-lobby:19, mixed:19, workspace-gathering:19, workspace-lobby:19, and workspace-workspace:19, each with 7 tiles. Append runtime was 138 seconds. A geometric near-match was flagged, not removed: lobby-lobby:15 and lobby-lobby:19. The designer reviewed that pair and approved retaining both. The geometric diversity assessment is passed. The acceptance is recorded in data/skill4/final-clusters-review.json. Archetype pressure still down-weights archetypes already used in the category. The new seating must not repeat a stored 1-unit pose key.

## Classification

Intended preference stays on the record as provenance. Realized primary and secondary growth are measured from geometry. They are not edited back onto indexes 0–18. Index 19 stores the realized primary in `character` and the preference in `intent`.

Indexes 20–22 keep `intent` and `character` as the assigned bias `compact`. Their realized class is still one of linear, angular, branching, or vertical. Future seating assigns bias by `(slot + shift) mod 5`, with compact as the fifth soft preference. The stored meshes of indexes 0–19 were not rebuilt. The Compact connector meshes were copied from the experimental catalog. Those records do not store an H08 / H13 / H18 selection id.
