# Walls test, chunk 1

Recorded only, not applied: `data/interpretation/lab/chunk-1-v2-definition.json`. Rooms are Private Staff Lobby, Interdisciplinary Collaboration Hub, Biological Research Lab, and Architecture Design Studio, with the 17 picked clusters. Five are partial (north, east, or west end, plus a 6 ft margin). The stroke did not store a station, so no foot range was cut. The other ambiguities are listed in that file.

The test uses three original meshes, not the smoothed stage: occ-z15--3, the sheet pair occ-z16--1u + occ-z16--21 as one object, and occ-z17--26. The pair is the same finished mesh at the same plan point, seated at about y = 9 and y = 19. Open chains at 4.01, 12.01, and 24.01 ft are 0 for every variant. Every must-keep bend stays within 2 ft of the original centerline. Clearance is the minimum distance to the stand-in inner skin and is not used to fit anything. The resemblance pair is secondary: share of the original surface within 3 ft of the variant, then share of the variant within 3 ft of the original.

| Cluster | Variant | Wall share | Mean / min thickness ft | Centerline kept | Top match ft | Openings | Opening width ft | Narrowest ft | Clearance ft | Resemblance 3 ft |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| occ-z15--3 | A | 9.8% | 3.28 / 0.50 | 1.000 | 0.25 | 3 | 22.4 | 6.4 | 0.15 | 0.525 / 0.947 |
| occ-z15--3 | B | 80.7% | 3.17 / 0.50 | 0.926 | 5.83 | 3 | 38.9 | 5.6 | 1.10 | 0.646 / 0.693 |
| occ-z15--3 | C | 16.9% | 3.10 / 0.50 | 1.000 | 0.24 | 1 | 7.5 | 7.5 | 0.14 | 0.553 / 0.970 |
| occ-z16--1u+occ-z16--21 | A | 13.8% | 3.06 / 1.00 | 1.000 | 0.35 | 1 | 5.5 | 5.5 | 0.21 | 0.739 / 0.985 |
| occ-z16--1u+occ-z16--21 | B | 13.8% | 2.71 / 0.50 | 0.950 | 16.09 | 1 | 35.4 | 35.4 | 0.10 | 0.396 / 0.863 |
| occ-z16--1u+occ-z16--21 | C | 32.5% | 4.04 / 0.50 | 1.000 | 0.32 | 0 | 0 | 0 | 0.13 | 0.830 / 0.982 |
| occ-z17--26 | A | 30.7% | 2.64 / 0.50 | 1.000 | 0.49 | 2 | 12.1 | 5.1 | 0.55 | 0.782 / 0.979 |
| occ-z17--26 | B | 33.2% | 2.28 / 0.50 | 1.000 | 5.26 | 1 | 5.2 | 5.2 | 1.06 | 0.708 / 0.899 |
| occ-z17--26 | C | 44.0% | 2.85 / 0.50 | 1.000 | 0.39 | 0 | 0 | 0 | 0.32 | 0.826 / 0.978 |

Wall share is the percent of the original plan outline that has a variant wall at least 8 ft tall within 3 ft. Thickness is the thin dimension at the centerline. A 0.50 ft minimum is one voxel at a chamfered edge.

## What reads as a wall

- occ-z15--3 A: a ribbon along the tendril, tall at the kept bends, with three openings where the body lifts, and a low tail. It does not carry the full silhouette, so little of the outline is an 8 ft wall.
- occ-z15--3 B: a wide plinth under the cluster. Most of the outline is tall, and the original gaps stay open. It reads as a filled base, not a thin wall.
- occ-z15--3 C: walls and short piers on the same bends, with one opening on a canopy stretch. The low parts drop toward a ledge. Less of the outline is tall than in B.
- occ-z16--1u+occ-z16--21 A: a long band through the sheet, one opening, top within 0.4 ft of the original. The wide sheet silhouette is not the wall.
- occ-z16--1u+occ-z16--21 B: fill up to the underside, with the gap between the y ≈ 9 and y ≈ 19 sheets left open (one opening, 35 ft). The top is the underside, 16 ft off the sheet top, so it reads as a base under the sheets.
- occ-z16--1u+occ-z16--21 C: pier and wall stretches in one bar, no separate opening, mean thickness 4 ft where the piers widen. It reads as a continuous wall with thicker moments.
- occ-z17--26 A: the ribbon reads most clearly as a wall here, two openings, top within 0.5 ft, bends kept. Thin low parts fall to a ledge.
- occ-z17--26 B: a lower fill with one opening. The top sits 5 ft under the cluster top, so the cluster itself is not the wall.
- occ-z17--26 C: the highest wall share of the nine, walls and piers along the tendril, no counted opening. Canopy stretches are labeled in `roles.json` and blend into the wall.

Role labels: `data/interpretation/lab/walls-test/roles.json`. Centerlines and the kept peaks: `centerlines.json`.

## Images

- `data/interpretation/lab/walls-test/occ-z15--3-compare-perspective.png`
- `data/interpretation/lab/walls-test/occ-z15--3-compare-plan.png`
- `data/interpretation/lab/walls-test/occ-z15--3-compare-elevation.png`
- `data/interpretation/lab/walls-test/occ-z15--3-A-interior.png`
- `data/interpretation/lab/walls-test/occ-z15--3-B-interior.png`
- `data/interpretation/lab/walls-test/occ-z15--3-C-interior.png`
- `data/interpretation/lab/walls-test/occ-z16--1u+occ-z16--21-compare-perspective.png`
- `data/interpretation/lab/walls-test/occ-z16--1u+occ-z16--21-compare-plan.png`
- `data/interpretation/lab/walls-test/occ-z16--1u+occ-z16--21-compare-elevation.png`
- `data/interpretation/lab/walls-test/occ-z16--1u+occ-z16--21-A-interior.png`
- `data/interpretation/lab/walls-test/occ-z16--1u+occ-z16--21-B-interior.png`
- `data/interpretation/lab/walls-test/occ-z16--1u+occ-z16--21-C-interior.png`
- `data/interpretation/lab/walls-test/occ-z17--26-compare-perspective.png`
- `data/interpretation/lab/walls-test/occ-z17--26-compare-plan.png`
- `data/interpretation/lab/walls-test/occ-z17--26-compare-elevation.png`
- `data/interpretation/lab/walls-test/occ-z17--26-A-interior.png`
- `data/interpretation/lab/walls-test/occ-z17--26-B-interior.png`
- `data/interpretation/lab/walls-test/occ-z17--26-C-interior.png`

Meshes: `occ-z15--3-A.obj`, `occ-z15--3-B.obj`, `occ-z15--3-C.obj`, and the same A/B/C names for `occ-z16--1u+occ-z16--21` and `occ-z17--26`, in the same folder. The original cluster is the faint cyan ghost on A, B, and C. The same camera is used across the four panels of each compare sheet.
