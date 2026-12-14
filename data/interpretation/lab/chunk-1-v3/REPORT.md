# Chunk 1 v3

Stage 2 is the accepted SMOOTH-6, kept separate from the skin trim.

## Verification (stage 2)

Symmetric Hausdorff and mean distance, in feet, against `walls-test-3/{name}-S6.obj`. All three are under 0.25 ft.

| cluster | Hausdorff | mean | what was smoothed |
| --- | ---: | ---: | --- |
| occ-z15--3 | 0.0008 | 0.0005 | saved walls-test-2 L1, then the same `smoothField` |
| occ-z17--26 | 0.159 | 0.0027 | L1 rebuilt here, then the same `smoothField` |
| occ-z16--1u+occ-z16--21 | 0.0008 | 0.0005 | saved walls-test-2 L1, then the same `smoothField` |

A freshly extracted L1 for occ-z15--3 and the pair sat 0.272 ft and 0.264 ft off the accepted mesh (mean still about 0.002 ft). Those two use the saved L1 file that walls-test-3 actually smoothed. occ-z17--26's rebuilt L1 stayed at 0.159 ft. Side by side: `smooth-verify.png` (accepted on the left, stage 2 on the right).

Accepted thickness versus L1, from the walls-test-3 metrics, left as measured:

| cluster | mean thickness vs L1 | volume vs L1 |
| --- | ---: | ---: |
| occ-z17--26 | +21.0% (7.48 to 9.05 ft) | −1.3% |
| occ-z15--3 | +23.6% | +10.0% |
| occ-z16--1u+occ-z16--21 | +9.0% | +3.8% |

## Stages

Boundary on every stage: version `v1-reference`, hash `7b9d279630560c743444798701e0e74a3272e310dd33caf56e8dba8df4a726d2`, status `stand-in`. Open chains at 4.01, 12.01, and 24.01 ft are 0/0/0 on every stage.

| stage | volume cu ft | notes |
| --- | ---: | --- |
| 1 Clusters | 175,939 | copy of chunk-1-v2 stage 1 |
| 2 Smooth | 249,167 | L1 then SMOOTH-6. Pieces that touch are concatenated, not re-extracted |
| 3 Fit to skin | 217,822 | cut first, then the same blur in a 3 ft band |
| 4 Openings | 267,233 | 16 passages, 12 niches, 17 windows, 81 closed |
| 5 Floor | 428,481 | top at y = 0, 2.5 ft thick, 27,123 sq ft |

occ-z16--1r and occ-z16--1q use the same 0.25 ft voxelize with the cell cap raised to 40 million. The mesh was not scaled. `walls-test-2/field.ts` was not edited.

## Fit, volume change

A positive number is the band blur adding volume. A cut that removes more than 10% has an image.

| cluster | change |
| --- | ---: |
| occ-z15--3 | +11.8% |
| occ-z17--2b | +8.9% |
| occ-z15--1h | −4.5% |
| occ-z17--27 | −0.2% |
| occ-z17--26 | +10.7% |
| occ-z15--5 | +8.7% |
| occ-z15--1 | −26.4% (`fit-cut-occ-z15--1.png`) |
| occ-z17--2g | +16.2% |
| occ-z17--2f | +24.5% |
| occ-z16--1r | −17.5% (`fit-cut-occ-z16--1r.png`) |
| occ-z16--1q | −33.5% (`fit-cut-occ-z16--1q.png`) |
| occ-z17--2i | −23.0% (`fit-cut-occ-z17--2i.png`) |
| occ-z17--2h | −31.8% (`fit-cut-occ-z17--2h.png`) |
| occ-z16--22 | −16.0% (`fit-cut-occ-z16--22.png`) |
| occ-z16--23 | −11.5% (`fit-cut-occ-z16--23.png`) |
| occ-z16--1u+occ-z16--21 | −4.9% |

## Floor area

Chunk 1 v2 stage 5 was 529 sq ft because the skin test used plan distance only. An inner-skin vertex overhead, at the same x and z, deleted the slab under it.

This plate uses 3D distance from (x, 0, z) to inner-skin vertices whose y is between −8 and 12 ft, after a 12 ft dilate and a 3 ft opening of the wall footprint. Before that clearance the plate was 33,011 sq ft. After it, 27,123 sq ft. Plan with the walls on the plate: `floor-with-walls-plan.png`.

The 45,729 sq ft plate is `chunk-1/chunk-1-floor-v2.obj`, the older 24-cluster floor. This plate is the 17-cluster wall footprint, so it is smaller, and the plan shows a separate small piece as well as the main plate.

## Openings

Passages come from the massing network `batch-mwwzqgz2-tip-pocket-22010011` (416 branches) plus 3 straight links between the Private Staff Lobby, the Interdisciplinary Collaboration Hub, and the Biological Research Lab. Architecture Design Studio has no zone polygon in the catalogue (z42, z44, z45 are missing), so it is not a link endpoint. A floor gap within 15 ft of a branch or a link can be a passage. Anything under 4 ft wide or 7 ft tall on a route was closed, not widened. The narrowest passage that remains is 12.5 ft by 8 ft on occ-z17--2i. 81 closed openings, including 3 niches that would have left 0.5 ft of material behind them, are in `openings.json`. No niche pair was closer than 3 ft.

Biological Research Lab: 8 niches, 0 windows, 0 passages. Two floor openings that sat on the network (occ-z17--27, and occ-z17--26 where the lab meets the hub) were kept as niches.

Niches by room: Biological Research Lab 8, Private Staff Lobby 3, Interdisciplinary Collaboration Hub 1, unassigned 2. A niche on a shared edge is counted in each room.

Slivers and fragments: one loose piece of 0.3 cu ft on occ-z16--22 was removed. No separate solid under 2 ft wide was found, so the thin posts, if they are still part of a larger solid, were not thickened.

| cluster | room | class | size | reason |
| --- | --- | --- | --- | --- |
| occ-z15--3 | Private Staff Lobby / Interdisciplinary Collaboration Hub | passage | 39.5 x 18.0 | network branch 55, 3.8 ft |
| occ-z15--3 | Biological Research Lab | niche | 5.5 x 8.0 | lab is enclosed |
| occ-z15--3 | Biological Research Lab / Private Staff Lobby | niche | 2.1 x 10.0 | lab is enclosed |
| occ-z15--3 | Interdisciplinary Collaboration Hub | window | 10.0 x 11.5 | above the floor |
| occ-z17--2b | Interdisciplinary Collaboration Hub | passage | 20.0 x 8.0 | network branch 43, 3.6 ft |
| occ-z15--1h | Private Staff Lobby | passage | 27.5 x 18.5 | network branch 12, 8.0 ft |
| occ-z15--1h | Private Staff Lobby | window | 11.0 x 12.0 | above the floor |
| occ-z17--27 | Biological Research Lab | niche | 19.5 x 8.5 | lab has no through-holes |
| occ-z17--26 | Biological Research Lab / Interdisciplinary Collaboration Hub | niche | 23.5 x 11.5 | lab has no through-holes |
| occ-z15--5 | Interdisciplinary Collaboration Hub / Private Staff Lobby | passage | 43.0 x 18.0 | network branch 122, 8.1 ft |
| occ-z15--5 | Private Staff Lobby | window | 5.5 x 8.5 | above the floor |
| occ-z15--5 | Private Staff Lobby | niche | 2.0 x 9.5 | blind pocket |
| occ-z15--5 | Interdisciplinary Collaboration Hub | window | 7.5 x 11.5 | above the floor |
| occ-z15--1 | Private Staff Lobby | passage | 35.5 x 18.5 | network branch 78, 6.6 ft |
| occ-z15--1 | Private Staff Lobby | window | 9.0 x 11.0 | above the floor |
| occ-z15--1 | Private Staff Lobby | niche | 2.0 x 9.0 | blind pocket |
| occ-z15--1 | Private Staff Lobby | window | 6.0 x 9.0 | above the floor |
| occ-z17--2g | unassigned | passage | 14.0 x 9.5 | network branch 126, 2.1 ft |
| occ-z17--2f | Interdisciplinary Collaboration Hub | passage | 13.5 x 19.5 | network branch 105, 1.6 ft |
| occ-z17--2f | unassigned | window | 7.5 x 10.5 | above the floor |
| occ-z17--2f | Interdisciplinary Collaboration Hub | window | 9.0 x 15.5 | above the floor |
| occ-z16--1r | unassigned | passage | 39.5 x 39.0 | network branch 138, 2.2 ft |
| occ-z16--1r | unassigned | niche | 2.0 x 16.0 | blind pocket |
| occ-z16--1r | unassigned | window | 20.0 x 30.0 | above the floor |
| occ-z16--1r | unassigned | window | 8.0 x 24.5 | above the floor |
| occ-z16--1q | unassigned | passage | 39.5 x 38.5 | network branch 125, 5.3 ft |
| occ-z16--1q | unassigned | window | 17.5 x 31.0 | above the floor |
| occ-z16--1q | unassigned | window | 8.5 x 24.0 | above the floor |
| occ-z17--2i | unassigned | passage | 23.0 x 20.0 | network branch 83, 3.0 ft |
| occ-z17--2i | unassigned | passage | 12.5 x 20.0 | network branch 99, 6.1 ft |
| occ-z17--2i | unassigned | window | 5.7 x 11.0 | above the floor |
| occ-z17--2i | unassigned | window | 6.0 x 12.5 | above the floor |
| occ-z17--2h | unassigned | passage | 14.5 x 19.5 | network branch 67, 2.2 ft |
| occ-z17--2h | unassigned | passage | 21.0 x 18.5 | network branch 77, 1.1 ft |
| occ-z17--2h | unassigned | window | 6.2 x 12.0 | above the floor |
| occ-z17--2h | unassigned | window | 6.5 x 12.0 | above the floor |
| occ-z17--2h | unassigned | niche | 2.1 x 12.5 | blind pocket |
| occ-z16--22 | unassigned | passage | 30.7 x 23.0 | network branch 27, 7.7 ft |
| occ-z16--23 | unassigned | passage | 27.5 x 12.0 | network branch 26, 8.5 ft |
| occ-z16--1u+occ-z16--21 | unassigned | passage | 27.2 x 25.0 | network branch 24, 4.1 ft |
| occ-z16--1u+occ-z16--21 | unassigned | window | 11.5 x 20.5 | above the floor |
| occ-z16--1u+occ-z16--21 | Biological Research Lab | niche | 1.9 x 14.5 | lab is enclosed |
| occ-z16--1u+occ-z16--21 | Biological Research Lab | niche | 5.8 x 12.5 | lab is enclosed |
| occ-z16--1u+occ-z16--21 | Biological Research Lab | niche | 5.4 x 12.0 | lab is enclosed |
| occ-z16--1u+occ-z16--21 | Biological Research Lab | niche | 2.8 x 10.0 | lab is enclosed |

## Images

Each stage: `{clusters,smooth,fit,openings,floor}-{perspective,plan,interior}.png`. Also `smooth-verify.png`, `floor-with-walls-plan.png`, and the fit-cut images named above.

## Catalogue

`chunks.json`: `chunk-1` now has these five stages. The previous chunk-1 record is `chunk-1-v2-legacy` and still points at `chunk-1-v2`. `chunk-1` and `chunk-1-v2` files were not rewritten. The Chunks page reads stage labels from the JSON. Count is still 5. Ids and labels are `clusters` / Clusters, `smooth` / Smooth, `fit` / Fit to skin, `openings` / Openings, `floor` / Floor. Floor is last, so the slicer cuts the floor.

## What did not hold

- Rebuilt L1 for two of the three checks was 0.26–0.27 ft off. The delivered stage 2 for those two starts from the saved L1.
- Touching SMOOTH-6 pieces are concatenated. They are not welded.
- Route openings under 4 by 7 ft were closed. None were widened.
- No separate sliver under 2 ft wide was found. The thin posts were not thickened.
- No niche pair was closer than 3 ft.
- Measured skin clearance was not computed. The panel says the 3 ft target.
- The floor is 27,123 sq ft, not the older 45,729 sq ft plate, and it is not a single island.
- Several clusters sit outside every room polygon, so their openings are unassigned. The studio has no zone polygon here.
