# Chunk 1 v2

Stages for the Chunks page. The old chunk-1 meshes are unchanged. The previous chunk record is `chunk-1-legacy`.

## For the Chunks page

Stage count stays 5. The ids and labels changed, and Openings is no longer an empty last stage.

| Stage | Id | Label | Mesh |
| --- | --- | --- | --- |
| 1 | clusters | Clusters | stage-1-clusters.obj |
| 2 | grounded | Grounded | stage-2-grounded.obj |
| 3 | walls | Walls | stage-3-walls.obj |
| 4 | openings | Openings | stage-4-openings.obj |
| 5 | floor | Floor | stage-5-floor.obj |

Floor is the last stage with a mesh, so the slicer cuts the floor. Panel numbers use the existing fields. Passages, niches, and windows share the entrances line.

## What changed

1. Clusters. Seventeen original clusters, closed on a 0.5 ft field. All five partials stayed whole.
2. Grounded. Each cluster is carried to the floor on its own outline. Touching pieces are welded where one field can hold them. Four bridges were added, from 2.45 ft to 3.65 ft.
3. Walls. SMOOTH-6 on a 0.5 ft grid, sigma 1.5 ft. Base gaps under 3 ft are filled. The surface is held off the inner skin. Clearance is 3.3 ft. Volume is 22 percent under stage 2 because that cut removes material.
4. Openings. 21 passages, 40 niches, 10 windows, 13 filled. The Biological Research Lab has 2 passages and 6 niches, and no window.
5. Floor. One plate, top at y = 0, 2.5 ft thick, 529 sq ft, 3.6 ft from the inner skin. The plate is small because the skin sits close to the walls.

## Metrics

| Stage | Volume cu ft | Versus stage 2 | Bumps | Noise under 6 ft | Passages | Niches | Windows | Closed | Skin clearance |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | ---: |
| Clusters | 175938 | -40.8% | 63.9 | 104% |  |  |  | yes | 0.07 ft |
| Grounded | 297227 | 0 | 50.4 | 100% |  |  |  | yes | 0.04 ft |
| Walls | 232342 | -21.8% | 60.6 | 101% |  |  |  | yes | 3.33 ft |
| Openings | 262810 | -11.6% | 58.7 | 99% | 21 | 40 | 10 | yes | 3.57 ft |
| Floor | 529 sq ft |  |  |  | 21 | 40 | 10 | yes | 3.60 ft |

Open chains at 4.01, 12.01, and 24.01 ft are 0 on every stage. Boundary stamp is v1-reference, hash 7b9d27963056.

Narrowest passage: 3.5 ft, on occ-z15--5 in the Private Staff Lobby. The widen step ran and the measured width stayed under 4 ft.

Within 2 ft of the original clusters: Clusters 0.94 / 0.94, Grounded 0.63 / 0.52, Walls 0.59 / 0.55, Openings 0.54 / 0.48. The floor plate does not follow the cluster surface.

## Rooms and routes

`room-locations.json` has no room polygons. The room of an opening is the zone polygon already stored on the chunks. Architecture Design Studio is not marked enclosed, and none of its zones contained a detected opening.

Circulation uses the massing network `batch-mwwzqgz2-tip-pocket-22010011` plus a straight link between each pair of the four room centroids. A passage is a floor gap within 15 ft of one of those lines. Branch numbers past the network's own branches are those room links.

The Biological Research Lab openings are the six niches and two passages in the table below. No opening whose room is the lab was classed as a window. One window sits on occ-z16--22 with no room polygon under it. That cluster lies outside every room polygon, nearest the lab, so the enclosed rule did not apply.

## Partials kept whole

The red stroke in `user-picks-overlay.png` did not give a reliable named end for any of the five partials.

- occ-z15--1, north: 448 red pixels nearby, none on the north half.
- occ-z16--1q, east: the red span is 67 ft, which covers the cluster rather than an end.
- occ-z17--2h, west: 46 percent of the nearby red is on the named side.
- occ-z16--22 and occ-z16--23, west: no red pixels within 12 ft. The overlay transform does not land on them.

## Not reliable

- Wall volume is 22 percent under stage 2. The 5 percent band is missed because the skin cut takes material off.
- Mean thickness and the must-keep bend shift were not measured on the joined meshes.
- Six touching pairs did not fit in one 0.5 ft field, so those welds stopped at the largest subset that fit. occ-z16--1r and occ-z16--1q used a 0.5 ft grid for the skirt because the 0.25 ft grid was over 14 million cells.
- Clusters and Grounded still meet the inner skin. The clearance cut starts at Walls.
- The floor's 12 ft margin is mostly removed by the skin gap, leaving 529 sq ft.

## Images

Same camera, under this folder: `clusters`, `grounded`, `walls`, `openings`, and `floor`, each as `-perspective.png`, `-plan.png`, and `-interior.png`. Also `niche-closeup.png` and `openings-plan.png`. On the plan, the larger marks are passages and the smaller marks are niches.

Viewer: `data/interpretation/lab/chunk-1-v2/viewer.html`. Keys 1 to 5 step the stages without moving the camera. Ghost clusters, walk, plan, and orbit are in the bar.

## Openings
| Cluster | Room | Class | Size | Sill | Route | Reason |
| --- | --- | --- | --- | --- | --- | --- |
| occ-z17--27 | Biological Research Lab, Interdisciplinary Collaboration Hub | niche | 9.5 x 2.0 ft | sill 0.0 ft | branch 81 | Biological Research Lab is enclosed: through-holes and windows become niches |
| occ-z17--26 | Interdisciplinary Collaboration Hub | niche | 1.8 x 2.0 ft | sill 0.0 ft | branch 418 | kept as a blind pocket; it is not a passage |
| occ-z17--26 | Interdisciplinary Collaboration Hub | niche | 1.5 x 2.0 ft | sill 0.0 ft | branch 418 | kept as a blind pocket; it is not a passage |
| occ-z17--26 | Interdisciplinary Collaboration Hub | closed | 1.3 x 2.0 ft | sill 0.0 ft | branch 418 | does not meet passage, niche, or window tests |
| occ-z17--27 | Interdisciplinary Collaboration Hub | niche | 2.5 x 2.0 ft | sill 0.0 ft | branch 81 | kept as a blind pocket; it is not a passage |
| occ-z17--2f | Biological Research Lab | passage | 8.0 x 7.0 ft | sill 0.0 ft | branch 396 | floor opening on network branch 396, 0.5 ft away |
| occ-z17--2f | Biological Research Lab | niche | 2.0 x 4.0 ft | sill 0.0 ft | branch 93 | Biological Research Lab is enclosed: through-holes and windows become niches |
| occ-z17--2f | unassigned | niche | 7.0 x 4.5 ft | sill 0.0 ft | branch 93 | kept as a blind pocket; it is not a passage |
| occ-z17--27 | Interdisciplinary Collaboration Hub | niche | 1.8 x 2.0 ft | sill 0.0 ft | branch 89 | kept as a blind pocket; it is not a passage |
| occ-z17--27 | Interdisciplinary Collaboration Hub | closed | 1.2 x 2.0 ft | sill 0.0 ft | branch 81 | does not meet passage, niche, or window tests |
| occ-z17--2f | unassigned | niche | 2.2 x 5.5 ft | sill 0.0 ft | branch 95 | kept as a blind pocket; it is not a passage |
| occ-z17--2f | unassigned | niche | 4.0 x 2.5 ft | sill 0.0 ft | branch 93 | kept as a blind pocket; it is not a passage |
| occ-z17--2f | unassigned | closed | 1.4 x 3.0 ft | sill 0.0 ft | branch 93 | does not meet passage, niche, or window tests |
| occ-z17--2f | unassigned | closed | 1.4 x 5.0 ft | sill 0.0 ft | branch 93 | does not meet passage, niche, or window tests |
| occ-z17--2f | unassigned | niche | 2.2 x 4.5 ft | sill 0.0 ft | branch 105 | kept as a blind pocket; it is not a passage |
| occ-z17--2g | unassigned | niche | 1.5 x 6.5 ft | sill 0.0 ft | branch 115 | kept as a blind pocket; it is not a passage |
| occ-z17--2g | unassigned | passage | 9.5 x 7.5 ft | sill 0.0 ft | branch 126 | floor opening on network branch 126, 4.2 ft away |
| occ-z17--2g | Interdisciplinary Collaboration Hub | niche | 4.0 x 2.0 ft | sill 0.0 ft | branch 115 | kept as a blind pocket; it is not a passage |
| occ-z17--2g | Interdisciplinary Collaboration Hub | passage | 11.8 x 6.5 ft | sill 0.0 ft | branch 115 | floor opening on network branch 115, 1.9 ft away |
| occ-z17--2g | unassigned | niche | 1.6 x 2.5 ft | sill 0.0 ft | branch 125 | kept as a blind pocket; it is not a passage |
| occ-z16--1r | unassigned | passage | 26.0 x 33.0 ft | sill 0.0 ft | branch 138 | floor opening on network branch 138, 1.2 ft away |
| occ-z16--1r | unassigned | niche | 2.0 x 5.0 ft | sill 0.0 ft | branch 134 | kept as a blind pocket; it is not a passage |
| occ-z16--1r | unassigned | niche | 4.5 x 4.5 ft | sill 0.0 ft | branch 132 | kept as a blind pocket; it is not a passage |
| occ-z16--1r | unassigned | niche | 5.5 x 5.0 ft | sill 0.0 ft | branch 138 | kept as a blind pocket; it is not a passage |
| occ-z16--1r | unassigned | closed | 1.3 x 3.0 ft | sill 0.0 ft | branch 139 | does not meet passage, niche, or window tests |
| occ-z16--1r | unassigned | niche | 1.5 x 4.0 ft | sill 0.0 ft | branch 148 | kept as a blind pocket; it is not a passage |
| occ-z16--1r | unassigned | niche | 1.9 x 4.0 ft | sill 0.0 ft | branch 145 | kept as a blind pocket; it is not a passage |
| occ-z16--1r | unassigned | niche | 5.0 x 5.0 ft | sill 0.0 ft | branch 145 | kept as a blind pocket; it is not a passage |
| occ-z17--2f | unassigned | window | 6.5 x 10.0 ft | sill 7.5 ft | branch 93 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z17--2f | Interdisciplinary Collaboration Hub | closed | 1.3 x 4.5 ft | sill 15.0 ft | branch 105 | does not meet passage, niche, or window tests |
| occ-z16--1r | unassigned | window | 5.0 x 19.0 ft | sill 12.0 ft | branch 131 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z16--1r | unassigned | window | 24.0 x 31.0 ft | sill 6.0 ft | branch 145 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z15--1h | unassigned | niche | 3.0 x 15.0 ft | sill 0.0 ft | branch 13 | kept as a blind pocket; it is not a passage |
| occ-z16--1u | unassigned | closed | 1.4 x 13.5 ft | sill 0.0 ft | branch 15 | does not meet passage, niche, or window tests |
| occ-z16--1u | unassigned | closed | 1.4 x 26.5 ft | sill 0.0 ft | branch 15 | does not meet passage, niche, or window tests |
| occ-z16--1u | unassigned | passage | 5.0 x 25.0 ft | sill 0.0 ft | branch 15 | floor opening on network branch 15, 3.0 ft away |
| occ-z16--1u | unassigned | passage | 27.8 x 25.0 ft | sill 0.0 ft | branch 24 | floor opening on network branch 24, 3.4 ft away |
| occ-z15--1 | unassigned | niche | 1.9 x 9.5 ft | sill 0.0 ft | branch 86 | kept as a blind pocket; it is not a passage |
| occ-z15--5 | Interdisciplinary Collaboration Hub | passage | 4.5 x 12.5 ft | sill 0.0 ft | branch 103 | floor opening on network branch 103, 1.9 ft away |
| occ-z15--5 | Interdisciplinary Collaboration Hub, Private Staff Lobby | passage | 32.0 x 16.5 ft | sill 0.0 ft | branch 122 | floor opening on network branch 122, 8.6 ft away |
| occ-z15--5 | Interdisciplinary Collaboration Hub | niche | 1.9 x 18.5 ft | sill 0.0 ft | branch 104 | kept as a blind pocket; it is not a passage |
| occ-z15--5 | Interdisciplinary Collaboration Hub | closed | 1.2 x 3.0 ft | sill 0.0 ft | branch 112 | does not meet passage, niche, or window tests |
| occ-z15--5 | Private Staff Lobby | passage | 3.5 x 9.0 ft | sill 0.0 ft | branch 111 | floor opening on network branch 111, 4.6 ft away; widened toward 4 ft |
| occ-z15--5 | Interdisciplinary Collaboration Hub | niche | 2.0 x 4.0 ft | sill 0.0 ft | branch 112 | kept as a blind pocket; it is not a passage |
| occ-z15--5 | Private Staff Lobby | niche | 1.5 x 4.0 ft | sill 0.0 ft | branch 111 | kept as a blind pocket; it is not a passage |
| occ-z15--5 | Private Staff Lobby | passage | 8.5 x 13.0 ft | sill 0.0 ft | branch 122 | floor opening on network branch 122, 0.8 ft away |
| occ-z16--1q | Interdisciplinary Collaboration Hub | niche | 1.7 x 3.5 ft | sill 0.0 ft | branch 114 | kept as a blind pocket; it is not a passage |
| occ-z16--1q | Interdisciplinary Collaboration Hub | passage | 6.5 x 7.0 ft | sill 0.0 ft | branch 124 | floor opening on network branch 124, 3.3 ft away |
| occ-z16--1q | unassigned | passage | 28.0 x 34.0 ft | sill 0.0 ft | branch 125 | floor opening on network branch 125, 7.0 ft away |
| occ-z15--5 | unassigned | niche | 4.0 x 3.5 ft | sill 0.0 ft | branch 123 | kept as a blind pocket; it is not a passage |
| occ-z17--2g | Interdisciplinary Collaboration Hub | passage | 6.5 x 10.5 ft | sill 0.0 ft | branch 125 | floor opening on network branch 125, 5.5 ft away |
| occ-z16--1q | unassigned | niche | 5.5 x 6.0 ft | sill 0.0 ft | branch 114 | kept as a blind pocket; it is not a passage |
| occ-z15--5 | Private Staff Lobby | passage | 7.0 x 11.5 ft | sill 0.0 ft | branch 123 | floor opening on network branch 123, 0.3 ft away |
| occ-z17--2g | Interdisciplinary Collaboration Hub | niche | 2.0 x 6.5 ft | sill 0.0 ft | branch 131 | kept as a blind pocket; it is not a passage |
| occ-z17--2g | unassigned | passage | 11.5 x 28.5 ft | sill 0.0 ft | branch 131 | floor opening on network branch 131, 0.1 ft away |
| occ-z16--1q | unassigned | niche | 1.7 x 4.5 ft | sill 0.0 ft | branch 124 | kept as a blind pocket; it is not a passage |
| occ-z16--1q | unassigned | niche | 7.0 x 16.0 ft | sill 0.0 ft | none within 15 ft | kept as a blind pocket; it is not a passage |
| occ-z17--2g | unassigned | passage | 4.0 x 30.0 ft | sill 0.0 ft | branch 131 | floor opening on network branch 131, 3.8 ft away |
| occ-z16--1r | unassigned | passage | 11.5 x 24.5 ft | sill 0.0 ft | branch 132 | floor opening on network branch 132, 4.9 ft away |
| occ-z16--1q | unassigned | niche | 9.0 x 9.0 ft | sill 0.0 ft | none within 15 ft | kept as a blind pocket; it is not a passage |
| occ-z16--1u | unassigned | window | 10.8 x 21.5 ft | sill 4.0 ft | branch 15 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z15--1 | Private Staff Lobby | niche | 1.9 x 4.5 ft | sill 10.5 ft | branch 78 | kept as a blind pocket; it is not a passage |
| occ-z15--5 | Interdisciplinary Collaboration Hub | window | 6.6 x 10.0 ft | sill 5.5 ft | branch 113 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z16--1q | unassigned | window | 28.0 x 29.5 ft | sill 7.5 ft | branch 114 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z16--1q | Interdisciplinary Collaboration Hub | closed | 1.4 x 12.5 ft | sill 19.0 ft | branch 124 | does not meet passage, niche, or window tests |
| occ-z17--2h | unassigned | passage | 35.0 x 21.0 ft | sill 0.0 ft | branch 76 | floor opening on network branch 76, 3.5 ft away |
| occ-z17--2h | unassigned | niche | 1.5 x 11.5 ft | sill 0.0 ft | branch 67 | kept as a blind pocket; it is not a passage |
| occ-z17--2i | unassigned | niche | 3.1 x 7.5 ft | sill 0.0 ft | branch 84 | kept as a blind pocket; it is not a passage |
| occ-z17--2i | unassigned | closed | 1.4 x 4.0 ft | sill 0.0 ft | branch 84 | does not meet passage, niche, or window tests |
| occ-z17--2i | unassigned | passage | 12.5 x 20.5 ft | sill 0.0 ft | branch 99 | floor opening on network branch 99, 5.7 ft away |
| occ-z17--2i | unassigned | closed | 1.3 x 3.0 ft | sill 0.0 ft | branch 85 | does not meet passage, niche, or window tests |
| occ-z17--2h | unassigned | niche | 2.6 x 7.5 ft | sill 8.0 ft | branch 67 | kept as a blind pocket; it is not a passage |
| occ-z17--2h | unassigned | window | 7.5 x 13.0 ft | sill 8.0 ft | branch 77 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z17--2h | unassigned | closed | 1.2 x 5.0 ft | sill 8.5 ft | branch 76 | does not meet passage, niche, or window tests |
| occ-z17--2i | unassigned | niche | 2.2 x 8.5 ft | sill 9.5 ft | branch 77 | kept as a blind pocket; it is not a passage |
| occ-z17--2i | unassigned | window | 7.0 x 15.0 ft | sill 3.0 ft | branch 83 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z17--2i | unassigned | window | 8.0 x 14.5 ft | sill 3.0 ft | branch 99 | opening above the floor, wider than 3 ft, not in the enclosed lab |
| occ-z16--23 | unassigned | passage | 28.4 x 23.5 ft | sill 0.0 ft | branch 27 | floor opening on network branch 27, 8.2 ft away |
| occ-z16--23 | Biological Research Lab | niche | 2.6 x 7.0 ft | sill 0.0 ft | branch 18 | Biological Research Lab is enclosed: through-holes and windows become niches |
| occ-z16--23 | Biological Research Lab | passage | 4.1 x 10.0 ft | sill 0.0 ft | branch 18 | floor opening on network branch 18, 1.8 ft away |
| occ-z16--22 | Biological Research Lab | niche | 2.0 x 6.5 ft | sill 0.0 ft | branch 27 | Biological Research Lab is enclosed: through-holes and windows become niches |
| occ-z16--22 | Biological Research Lab | niche | 3.1 x 15.5 ft | sill 0.0 ft | branch 27 | Biological Research Lab is enclosed: through-holes and windows become niches |
| occ-z16--22 | Biological Research Lab | niche | 1.7 x 7.5 ft | sill 0.0 ft | branch 28 | Biological Research Lab is enclosed: through-holes and windows become niches |
| occ-z16--22 | unassigned | window | 3.5 x 20.0 ft | sill 3.5 ft | branch 29 | opening above the floor, wider than 3 ft, not in the enclosed lab |
