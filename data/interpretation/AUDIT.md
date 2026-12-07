# Interpretation audit

Read-only measurement on 2026-12-06. Open chains are `evaluateSlice` cuts at y = 4, 12, and 24 ft, counted in memory. A manifold mesh has every edge on exactly two triangles. Floor contact is the 1 ft column test from `run-chunk.ts`. Face counts below are the wall components. Floor faces are separate. Dates are file mtimes in UTC (local evening was 2026-11-30).

## Inputs

| Input | Where | What is there |
| --- | --- | --- |
| Assembly A07 | data/skill5/cluster-assemblies.json | Selected assembly. 54 clusters, 33 zones (10 workspace, 11 lobby, 12 gathering). Updated 2026-11-26T20:47:45.192Z. |
| A07 faces | data/interpretation/smoothed-parts | 54 part files, 8,425,080 faces. |
| Void shell | data/skill5/.enclosure-cache/habitable-void-mesh-v1.json | 176,670 triangles, 4,235,759 bytes, 2026-11-29. |
| Atlas void | data/interpretation/decision-atlas.json | `building.voidOuterShell.standing` is `missing`. The cache is not an Atlas input. |
| Rooms | data/interpretation/room-locations.json | 12 confirmed rooms. Zone lists are in AUDIT.json. z38 is in none of them. z18 and z19 are claimed by two rooms and hold no cluster. |
| Enclosure outline | data/interpretation/enclosure-reference/v1/exterior.bin | 97,968 triangles, provisional, not approved. |
| Enclosure skin | data/interpretation/enclosure-reference/v1/primary.bin | 3,492,104 triangles, 63,532,424 bytes, 2026-11-29. |
| Circulation | data/interpretation/circulation-paths.json | 28 paths. No doors array. Calibration records 11 matched doors. |
| Partition | data/interpretation/building-partition.json | Studio block S2g-final-v2 plus five chunks. Counts: zone-z20 10, public-lobby-03 7, public-lobby-01 2, public-lobby-02 2, zone-z38 2. |
| Recipe | data/interpretation/chunk-recipe.json | Preset B. Hash of the run-chunk body is 8780586af5ef2b2d. |

S2b is not on disk. The 54 cluster ids are the 30 in S2g-fuse-interior-v3-joined, the five partition chunks, and occ-z33--d.

## Geometry

Wall faces exclude floor.obj. Recipe column is the components.json parameter hash, or the mesh hash when the folder has no parameters. FROZEN-v2 content hash is 2a9c6b2909907547. The campaign recipe hash 8780586af5ef2b2d is the one stored in building-report.json for zone-z20-z22-z25-z27 and studio-block-uniform. Lobby parameter hash aca5555845f75f50 is not that recipe.

| Set | Clusters | Faces | Floor faces | Manifold | Floor % | Chains 4/12/24 | Recipe or hash | Date UTC | Tunnels | Doors | Planar | Flares |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| S2 | 30 | 1,067,702 | 2,532 | yes | 95.6 | 0/0/0 | e80be9a63b470ab8 | 2026-11-30 | no | no | no | no |
| S2a | 30 | 1,046,774 | 2,532 | yes | 95.6 | 0/1/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2c | 30 | 1,095,822 | 2,532 | yes | 95.4 | 0/0/0 | abc59a95ecbf3c70 | 2026-11-30 | no | no | no | no |
| S2d | 30 | 1,095,798 | 2,532 | yes | 95.4 | 0/0/0 | abc59a95ecbf3c70 | 2026-11-30 | no | no | no | no |
| S2e | 30 | 1,088,808 | 2,532 | yes | 96.6 | 0/0/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2f | 30 | 1,120,742 | 2,532 | yes | 95.2 | 0/1/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2g | 30 | 1,118,440 | 2,532 | yes | 95.2 | 0/1/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2e-fuse | 30 | 1,093,254 | 2,532 | yes | 96.6 | 0/0/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2f-fuse | 30 | 1,122,082 | 2,532 | yes | 95.2 | 0/0/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2g-fuse | 30 | 1,121,496 | 2,532 | yes | 95.2 | 0/0/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2g-interior-v3 | 30 | 1,118,440 | 2,532 | yes | 95.3 | 0/1/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2g-fuse-interior-v3 | 30 | 1,121,496 | 2,532 | yes | 95.1 | 0/0/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| S2g-fuse-interior-v3-joined | 30 | 1,332,156 | 2,532 | yes | 83.9 | 0/0/0 | f5cb515329fcae1e | 2026-11-30 | no | no | no | no |
| FROZEN-v1 | 28 | 1,092,910 | 2,532 | yes | 95.4 | 0/0/0 | 1ba7d3387981a939 | 2026-11-30 | yes | no | no | yes |
| FROZEN-v2 | 30 | 1,292,294 | 2,532 | yes | 84.1 | 0/0/0 | 2a9c6b2909907547 | 2026-12-01 | yes | no | no | yes |
| zone-z20-z22-z25-z27 | 10 | 446,092 | 2,532 | yes | 87.5 | 0/0/0 | 62b490232e77b704 | 2026-12-01 | no | no | no | yes |
| public-lobby-01 | 2 | 110,312 | 2,532 | yes | 59.2 | 0/0/0 | aca5555845f75f50 | 2026-12-01 | no | no | no | yes |
| public-lobby-02 | 2 | 110,362 | 2,632 | yes | 66.2 | 0/0/0 | aca5555845f75f50 | 2026-12-01 | no | no | no | no |
| public-lobby-03 | 7 | 164,068 | 2,532 | yes | 85.8 | 0/0/0 | aca5555845f75f50 | 2026-12-01 | no | no | no | yes |
| zone-z38 | 2 | 141,612 | 2,532 | yes | 39 | 0/0/0 | 62b490232e77b704 | 2026-12-01 | no | no | no | yes |
| occ-z33--d | 1 | 59,954 | 0 | yes | 19 | 0/0/0 | d492edb8bf5783f8 | 2026-12-01 | no | no | no | no |
| studio-block-uniform | 8 | 326,168 | 2,532 | yes | 96.3 | 0/0/0 | 62b490232e77b704 | 2026-12-01 | no | no | no | no |
| BUILDING | 0 | 1,684,850 | 245,678 | no | 56 | 0/0/0 | 7c42b1608b3da0aa | 2026-12-01 | no | no | no | no |
| floor-F0 | 0 | 1,332 | 1,332 | yes |  | 0/0/0 | 1df8b08514498392 | 2026-11-30 | no | no | yes | no |
| floor-F1 | 0 | 2,632 | 2,632 | yes |  | 0/0/0 | e1f99f44518c5df0 | 2026-11-30 | no | no | yes | no |
| floor-F3 | 0 | 3,840 | 3,840 | yes |  | 0/0/0 | a1cdc7a5ce1b385a | 2026-11-30 | no | no | yes | no |
| floor-F5a | 0 | 2,632 | 2,632 | yes |  | 0/0/0 | 060991b231360d5b | 2026-11-30 | no | no | yes | no |
| floor-F5b | 0 | 15,264 | 15,264 | yes |  | 0/0/0 | e8b50085fb1c1136 | 2026-11-30 | no | no | yes | no |

S2g-interior-v3 matches S2g (5c8c2c3b72146cf8). S2g-fuse-interior-v3 matches S2g-fuse (c7c2aa0a1f5d2ad2). FROZEN-v1's own report omits component-02, so occ-z16--1q and occ-z16--1r are not in that mesh. studio-block-uniform's published root is components 02, 03, and 04 only (8 clusters). base/component-01.obj exists and was not copied up. Component 05 was never written. BUILDING wall boundary edges are 5,734, and floor.obj adds 491,356. Per component: 01 has 2,903 boundary and 41 non-manifold edges, 02 has 1,373 and 4, 03 has 456, 04 has 392, 05 has 396, 06 has 176, 07 has 38. view.json still says component-01 has 399,928 faces and component-02 has 399,766. Measured counts are 244,455 and 261,937.

## Coverage

Best version is the newest closed mesh that contains the cluster. FROZEN-v2 contains the 30 studio clusters. The published chunk contains each partition cluster. occ-z33--d/B contains the orphan. Underhang is `yes` only where a fills.json row names that cluster as filled. `partial` means the row kept an opening and filled the rest. Component-level fill volumes exist for the other studio and chunk components, and those rows do not name a cluster.

| Cluster | Room | Zone | Elevation ft | Best version | Underhang filled |
| --- | --- | --- | --- | --- | --- |
| occ-z15--1 | private-staff-lobby | z15 | 0 | FROZEN-v2 | no |
| occ-z15--1h | private-staff-lobby | z15 | 0 | FROZEN-v2 | no |
| occ-z15--3 | private-staff-lobby | z15 | 0 | FROZEN-v2 | no |
| occ-z15--5 | private-staff-lobby | z15 | 0 | FROZEN-v2 | no |
| occ-z16--1q | biological-research-lab | z16 | 22.47 | FROZEN-v2 | no |
| occ-z16--1r | biological-research-lab | z16 | 22.47 | FROZEN-v2 | no |
| occ-z16--1u | biological-research-lab | z16 | 9.05 | FROZEN-v2 | no |
| occ-z16--1y | biological-research-lab | z16 | 22.47 | FROZEN-v2 | no |
| occ-z16--1z | biological-research-lab | z16 | 22.47 | FROZEN-v2 | no |
| occ-z16--21 | biological-research-lab | z16 | 19.05 | FROZEN-v2 | yes — S2g fill: filled, not a circulation opening |
| occ-z16--22 | biological-research-lab | z16 | 19.05 | FROZEN-v2 | yes — S2g fill: filled, not a circulation opening |
| occ-z16--23 | biological-research-lab | z16 | 9.05 | FROZEN-v2 | no |
| occ-z17--26 | biological-research-lab | z17 | 7.97 | FROZEN-v2 | no |
| occ-z17--27 | biological-research-lab | z17 | 7.97 | FROZEN-v2 | no |
| occ-z17--29 | biological-research-lab | z17 | 7.97 | FROZEN-v2 | no |
| occ-z17--2b | biological-research-lab | z17 | 7.97 | FROZEN-v2 | no |
| occ-z17--2c | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z17--2e | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z17--2f | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z17--2g | biological-research-lab | z17 | 7.97 | FROZEN-v2 | no |
| occ-z17--2h | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z17--2i | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z17--2j | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z17--2k | biological-research-lab | z17 | 0 | FROZEN-v2 | no |
| occ-z20--1 | public-exhibition-gallery | z20 | -10 | zone-z20-z22-z25-z27 | no |
| occ-z20--5 | public-exhibition-gallery | z20 | -10 | zone-z20-z22-z25-z27 | no |
| occ-z20--i | public-exhibition-gallery | z20 | 0 | zone-z20-z22-z25-z27 | no |
| occ-z20--n | public-exhibition-gallery | z20 | 0 | zone-z20-z22-z25-z27 | no |
| occ-z22--p | secondary-public-lobby | z22 | 52.72 | zone-z20-z22-z25-z27 | no |
| occ-z22--r | secondary-public-lobby | z22 | 52.72 | zone-z20-z22-z25-z27 | no |
| occ-z25--x | waterfront-gathering | z25 | 0 | zone-z20-z22-z25-z27 | no |
| occ-z25--y | waterfront-gathering | z25 | 0 | zone-z20-z22-z25-z27 | no |
| occ-z27--13 | public-exhibition-gallery | z27 | 21.64 | zone-z20-z22-z25-z27 | no |
| occ-z27--14 | public-exhibition-gallery | z27 | 21.64 | zone-z20-z22-z25-z27 | no |
| occ-z27--15 | public-exhibition-gallery | z27 | 0 | FROZEN-v2 | no |
| occ-z27--16 | public-exhibition-gallery | z27 | 0 | FROZEN-v2 | no |
| occ-z30--3n | public-lobby | z30 | 52.29 | public-lobby-01 | no |
| occ-z30--3o | public-lobby | z30 | 52.29 | public-lobby-01 | no |
| occ-z30--3p | public-lobby | z30 | 52.29 | public-lobby-02 | no |
| occ-z30--3q | public-lobby | z30 | 52.29 | public-lobby-02 | no |
| occ-z30--4 | public-lobby | z30 | 52.29 | public-lobby-03 | no |
| occ-z30--g | public-lobby | z30 | 45.32 | FROZEN-v2 | partial — S2g fill: circulation kept, other parts filled |
| occ-z30--i | public-lobby | z30 | 0 | FROZEN-v2 | no |
| occ-z30--n | public-lobby | z30 | 52.29 | public-lobby-03 | no |
| occ-z33--1a | public-lobby | z33 | 0 | public-lobby-03 | no |
| occ-z33--1b | public-lobby | z33 | 0 | public-lobby-03 | no |
| occ-z33--1g | public-lobby | z33 | 0 | public-lobby-03 | no |
| occ-z33--1i | public-lobby | z33 | 0 | public-lobby-03 | no |
| occ-z33--1j | public-lobby | z33 | 0 | public-lobby-03 | no |
| occ-z33--d | public-lobby | z33 | 0 | occ-z33--d/B | no |
| occ-z38--i | none | z38 | 42.83 | zone-z38 | partial — zone-z38 fill: high arch kept, narrow parts filled |
| occ-z38--n | none | z38 | 0 | zone-z38 | no |
| occ-z43--b | prototyping-fabrication-lab | z43 | 15.55 | FROZEN-v2 | yes — S2g fill: filled, not a circulation opening |
| occ-z43--i | prototyping-fabrication-lab | z43 | 0 | FROZEN-v2 | no |

## Scripts

| Script | Last run | Error |
| --- | --- | --- |
| run-chunk.ts | never finished | progress.md ends on "studio-block-uniform base attempt 2" with no result line. |
| reform-chunk.ts | never finished | That same attempt wrote base/component-01.obj at 21:38 local and did not write component-05. No stderr was saved. |
| fuse-attach.ts | succeeded | Last completed run is zone-z20-z22-z25-z27 roof, chains 0/0/0, 77 extensions kept, 2 dropped. Earlier crash, recorded in progress.md: roof listing ENOENT on roof-list/component-01.obj (dump mode ran the voxel proof without copying the meshes). The studio-block-uniform roof pass was rejected before it listed any wall. |
| slice-final.ts | succeeded | Last recorded cuts are the zone-z20 flares plans, chains 0/0/0. This audit cut the saved meshes again in memory and did not write review files. |
| interior-pass.ts | succeeded | Last recorded run is zone-z38 interior, chains 0/0/0. S2g-interior-v3 and S2g-fuse-interior-v3 match the hashes of S2g and S2g-fuse, so those interior folders did not change the meshes. |
| apply-flares.ts | succeeded | Last recorded run is zone-z20 flares, chains 0/0/0. |
| find-joins.ts | succeeded | Last recorded joins run is zone-z38, chains 0/0/0. The later zone-z20 publish stopped at flares and did not run joins. |
| organic-joins.ts | succeeded | Same zone-z38 joins run. |
| assemble-building-view.ts | succeeded | Wrote reformed/building/BUILDING and view.json. The written components are not closed manifolds. |
| assemble-final-building.ts | never finished | data/interpretation/final/building/building.obj is not on disk. |
| integrate-v2.ts | succeeded | FROZEN-v2 final-report and integration-log are present. Order recorded there: U01, flares, tunnels. |
| integrate-final.ts | succeeded | FROZEN-v1 final-report is present. It lists every component except component-02. |
| partition-chunks.ts | succeeded | building-partition.json is present. |
| trace-circulation-sketch.ts | succeeded | circulation-paths.json is present, 28 paths, no doors array. |
| studio-block-stages.ts | succeeded | S2 through S2g canonical components are on disk. No exit log. |
| studio-block-floor.ts | succeeded | Floor meshes with 2,532 faces are on the studio variants. No exit log. |
| s2a-supports.ts | succeeded | S2a is on disk. Open chains 0/1/0. No exit log. |
| s2c-finish.ts | succeeded | S2c is on disk, chains 0/0/0. No exit log. |
| s2d.ts | succeeded | S2d is on disk, chains 0/0/0. No exit log. |

The roof crash, from data/interpretation/final/building/progress.md: `roof listing ENOENT on roof-list/component-01.obj (dump mode ran the voxel proof without copying the meshes)`. `fuse-attach.ts` with `--dump` does not copy the source meshes into the output folder, and the listing then reads `roof-list/component-01.obj`. That failure rejected the roof pass before a wall was listed. The later zone-z20 roof run did list walls and kept 77.

| Script | Last run | Error |
| --- | --- | --- |
| _fillet-span.js | no exit log | Not named in progress.md. No stderr was saved. |
| _inspect-contact-tmp.ts | no exit log | Not named in progress.md. No stderr was saved. |
| angularity.ts | no exit log | Not named in progress.md. No stderr was saved. |
| apply-joins-batch.ts | no exit log | Not named in progress.md. No stderr was saved. |
| apply-unions.ts | no exit log | Not named in progress.md. No stderr was saved. |
| assemble-final.ts | no exit log | Not named in progress.md. No stderr was saved. |
| assess-trial-pieces.ts | no exit log | Not named in progress.md. No stderr was saved. |
| attach-skin.ts | no exit log | Not named in progress.md. No stderr was saved. |
| auto-unions.ts | no exit log | Not named in progress.md. No stderr was saved. |
| bridge-tunnels.ts | no exit log | Not named in progress.md. No stderr was saved. |
| building-floor-slab.ts | no exit log | Not named in progress.md. No stderr was saved. |
| cache-a07-presentation.ts | no exit log | Not named in progress.md. No stderr was saved. |
| carve-doors.ts | no exit log | Not named in progress.md. No stderr was saved. |
| carve-paths.ts | no exit log | Not named in progress.md. No stderr was saved. |
| check-floor-contact.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-cluster-union.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-form-aggressive.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-form-organic.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-form-reconstruct.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-form-simplify.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-form-steps.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-wall-connector.ts | no exit log | Not named in progress.md. No stderr was saved. |
| chunk-wall-growth.ts | no exit log | Not named in progress.md. No stderr was saved. |
| circulation-connectors.ts | no exit log | Not named in progress.md. No stderr was saved. |
| circulation-pass2.ts | no exit log | Not named in progress.md. No stderr was saved. |
| circulation-plan.ts | no exit log | Not named in progress.md. No stderr was saved. |
| classify-void-boundary.ts | no exit log | Not named in progress.md. No stderr was saved. |
| clean-surface-shells.ts | no exit log | Not named in progress.md. No stderr was saved. |
| cluster-plan.ts | no exit log | Not named in progress.md. No stderr was saved. |
| consolidate-openings.ts | no exit log | Not named in progress.md. No stderr was saved. |
| diagnose-surface.ts | no exit log | Not named in progress.md. No stderr was saved. |
| export-print-envelope.ts | no exit log | Not named in progress.md. No stderr was saved. |
| extract-enclosure-reference.ts | no exit log | Not named in progress.md. No stderr was saved. |
| facet-pass.ts | no exit log | Not named in progress.md. No stderr was saved. |
| facet-variant.ts | no exit log | Not named in progress.md. No stderr was saved. |
| facet-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| finish-architecture.ts | no exit log | Not named in progress.md. No stderr was saved. |
| floor-join-loft.ts | no exit log | Not named in progress.md. No stderr was saved. |
| interior-compare.ts | no exit log | Not named in progress.md. No stderr was saved. |
| interior-v3-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| joins-contact.ts | no exit log | Not named in progress.md. No stderr was saved. |
| junction-profile.ts | no exit log | Not named in progress.md. No stderr was saved. |
| laplacian-reformation.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-connect-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-connect.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-extend-volume.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-fusion.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-hub-trial.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-junction-trial.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-multi-profile.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-void-emergence.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-void-enclosure.ts | no exit log | Not named in progress.md. No stderr was saved. |
| lobby-volumetric.ts | no exit log | Not named in progress.md. No stderr was saved. |
| local-geometry-b.ts | no exit log | Not named in progress.md. No stderr was saved. |
| make-writeup-assets.ts | no exit log | Not named in progress.md. No stderr was saved. |
| organic-opening.ts | no exit log | Not named in progress.md. No stderr was saved. |
| pack-context-display.ts | no exit log | Not named in progress.md. No stderr was saved. |
| pack-finish-bins.ts | no exit log | Not named in progress.md. No stderr was saved. |
| probe-void-lobby.ts | no exit log | Not named in progress.md. No stderr was saved. |
| publish-reformed.ts | no exit log | Not named in progress.md. No stderr was saved. |
| reconstruct-openings.ts | no exit log | Not named in progress.md. No stderr was saved. |
| recover-voids.ts | no exit log | Not named in progress.md. No stderr was saved. |
| refine-opening-edges.ts | no exit log | Not named in progress.md. No stderr was saved. |
| refine-voids.ts | no exit log | Not named in progress.md. No stderr was saved. |
| reform-component-b.ts | no exit log | Not named in progress.md. No stderr was saved. |
| reform-one-b.ts | no exit log | Not named in progress.md. No stderr was saved. |
| regularize-walls.ts | no exit log | Not named in progress.md. No stderr was saved. |
| render-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| s2f-check.ts | no exit log | Not named in progress.md. No stderr was saved. |
| s2g-check.ts | no exit log | Not named in progress.md. No stderr was saved. |
| set-door-status.ts | no exit log | Not named in progress.md. No stderr was saved. |
| slit-planar.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft-volume.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft2-pass.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft2-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft3-03-fix.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft3-fix-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft3-pass.ts | no exit log | Not named in progress.md. No stderr was saved. |
| soft3-views.ts | no exit log | Not named in progress.md. No stderr was saved. |
| south-reference-cuts.ts | no exit log | Not named in progress.md. No stderr was saved. |
| three-room-configuration.ts | no exit log | Not named in progress.md. No stderr was saved. |
| three-room-floor.ts | no exit log | Not named in progress.md. No stderr was saved. |
| three-room-trial-geometry.ts | no exit log | Not named in progress.md. No stderr was saved. |
| use-existing-openings.ts | no exit log | Not named in progress.md. No stderr was saved. |
| v3-soft2-sheet.ts | no exit log | Not named in progress.md. No stderr was saved. |
| v3b.ts | no exit log | Not named in progress.md. No stderr was saved. |
| verify-a07-selection.ts | no exit log | Not named in progress.md. No stderr was saved. |
| verify-cluster-assembly-checkpoint.ts | no exit log | Not named in progress.md. No stderr was saved. |
| verify-computational-workflow.ts | no exit log | Not named in progress.md. No stderr was saved. |
| verify-downstream-pipeline.ts | no exit log | Not named in progress.md. No stderr was saved. |
| verify-interpretation-phase1.ts | no exit log | Not named in progress.md. No stderr was saved. |
| verify-lab-contracts.ts | no exit log | Not named in progress.md. No stderr was saved. |
| wrap-cut-noise.ts | no exit log | Not named in progress.md. No stderr was saved. |
| write-a07-presentation-manifest.ts | no exit log | Not named in progress.md. No stderr was saved. |
| write-architectural-dna.ts | no exit log | Not named in progress.md. No stderr was saved. |
| write-cluster-plan-svg.ts | no exit log | Not named in progress.md. No stderr was saved. |
| z15-lobby-check.ts | no exit log | Not named in progress.md. No stderr was saved. |
| z15-lobby-cuts.ts | no exit log | Not named in progress.md. No stderr was saved. |
| z16-z17-cuts.ts | no exit log | Not named in progress.md. No stderr was saved. |
| z17-2g-cuts.ts | no exit log | Not named in progress.md. No stderr was saved. |
| z20-floor-flare.ts | no exit log | Not named in progress.md. No stderr was saved. |

## Downstream

| Model | Viewer | Slicing tab |
| --- | --- | --- |
| FROZEN-v2 | 404 on reformed/studio-block/FROZEN-v2/component-01.obj. The final/ file parses. | Tab loader does not open it. evaluateSlice on the saved mesh: chains 0/0/0. |
| BUILDING | 404 on reformed/studio-block/BUILDING/component-01.obj. The building/BUILDING files parse and are not closed. | Tab loader does not open it. evaluateSlice: chains 0/0/0. |
| building.obj | ENOENT. File not on disk. | ENOENT. File not on disk. |

The slicing tab itself loaded. `cachedPreview` returned A07, 85 elements, source revision `preview:A07:2026-11-26T20:47:45.192Z:smoothed:ab6c0884aa:slab:29309`, final enclosed revision null.

## Safety

| Item | Value |
| --- | --- |
| Commit | 504dc6c2 2026-12-06 16:40:42 -0500 Merge branch 'main' of https://github.com/mariaecalonso/livingmorphologies |
| Working tree | Not clean. 5 modified, 15 deleted, 122 untracked. |
| FROZEN-v1 | Untracked. 21 files. sha256 1c44415be7e795147b31511a01e422a913d30a3ba1190f8ab63df8c94a61e4b5 |
| FROZEN-v2 | Untracked. 22 files. sha256 873a8146cd5f8a62c411dd7e276d2190dc540cc7751af9db513ff294e3d639fe |

Per-file hashes are in AUDIT.json. Git has no blob for these folders, so the hashes above are the fingerprint of the files as they are now.

## Usable

| Item | Condition |
| --- | --- |
| A07 smoothed parts | 54 clusters, 8,425,080 faces, loaded by the slicing tab |
| FROZEN-v2 | Closed, chains 0/0/0, floor contact 84.1%, 30 clusters, flares and tunnels included |
| zone-z20-z22-z25-z27 | Closed, chains 0/0/0, floor contact 87.5%, flares, recipe 8780586af5ef2b2d |
| public-lobby-01 | Closed, chains 0/0/0, floor contact 59.2% |
| public-lobby-02 | Closed, chains 0/0/0, floor contact 66.2%, published from base, roof dropped |
| public-lobby-03 | Closed, chains 0/0/0, floor contact 85.8%, flares |
| zone-z38 | Closed, chains 0/0/0, floor contact 39.0%, flares |
| occ-z33--d/B | Closed, chains 0/0/0, floor contact 19%, no floor mesh |
| S2, S2c, S2d, S2e, the three fuse sets, S2g-fuse-interior-v3, joined | Closed, chains 0/0/0 |
| floor-F0, F1, F3, F5a, F5b | Closed planar plates, chains 0/0/0 |

## Broken

| Item | Condition |
| --- | --- |
| BUILDING | Open edges on every component and on the floor. view.json face counts do not match the files. |
| S2a, S2f, S2g, S2g-interior-v3 | One open chain at y = 12. The interior v3 copy matches S2g. |
| S2g-fuse-interior-v3 | Matches S2g-fuse. The interior pass did not change it. |
| FROZEN-v1 | component-02 is absent. occ-z16--1q and occ-z16--1r are not in it. |
| studio-block-uniform | Published root lacks components 01 and 05. Roof rejected before any wall was listed. The later base attempt did not finish. |
| Atlas void shell | Standing missing. |

## Missing

| Item |
| --- |
| building.obj |
| S2b |
| FROZEN-v1 component-02 |
| studio-block-uniform component-05, and component-01 on the published root |
| doors array on circulation-paths.json |
| a viewer path or slicing-tab loader for FROZEN-v2, BUILDING, and building.obj |
| a git blob for either FROZEN folder |
