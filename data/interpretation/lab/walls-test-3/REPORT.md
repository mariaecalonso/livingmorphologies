# Walls test 3 — bump smoothing on L1

Built only under `data/interpretation/lab/walls-test-3/` and `lib/interpretation/lab/walls-test-3/`. L1 meshes are read from walls-test-2 and are not modified. No chunk rebuild.

## What was in the folder before this rebuild

Checked 12 Dec 2026, about 6:02 PM, before the distance-field rebuild. Nothing was deleted. The variant files below were a complete pass of the earlier mesh smoother (repeated neighborhood passes). They were not partial. That method is the one that folded SMOOTH-10. This run overwrote those variant OBJs, sheet images, `metrics.csv`, and `viewer-pack.json`.

| File | Written | What it was |
| --- | --- | --- |
| `occ-z17--26-speckle-closeup.png`, `speckle.json` | 5:51 PM | Speckle measurement on L1. Real result. |
| `occ-z17--26-S3/S6/S10/S6L.obj` and six `occ-z17--26-mid-*.png` | 5:53 PM | All four variants, mesh-pass method. |
| `occ-z15--3-S3/S6/S10/S6L.obj` and six `occ-z15--3-mid-*.png` | 5:57 PM | All four variants, same method. |
| `occ-z16--1u+occ-z16--21-S3/S6/S10/S6L.obj` and six mid pngs | 6:01 PM | All four variants, same method. |
| `metrics.csv` | 6:01 PM | Metrics for that mesh-pass. |
| `viewer-pack.json` | 6:02 PM | Display pack for that pass, 87 MB. No `viewer.html` yet. |

There was no `REPORT.md` and no `viewer-check-*.png`.

## Step 0 — the plan speckle

On occ-z17--26 L1 the fine plan dots are the 0.25 ft surface-net facets under flat shading, plus real surface relief. They are not z-fighting.

- RMS of height against a 1 ft neighborhood: 0.652 ft. Much of that is the wall's own curvature, not a field of sub-foot dots.
- Share of samples more than 0.35 ft off that neighborhood: 0.244.
- Coincident opposed shells: 0 of 172 samples. No overlapping shell, no back-face pair.

Plate: `occ-z17--26-speckle-closeup.png` (FLAT, upward faces only, Gouraud). The new stills use Gouraud shading. The viewer uses smooth vertex normals and does not merge opposite normals when it decimates. The new meshes are extracted from a blurred distance field, so that 0.25 ft facet grain is not rebuilt. The SMOOTH-10 close-up is one continuous face: no dotted speckle and no stair-step silhouette.

## Why the previous SMOOTH-10 turned into noise

It was the mesh, not a shading alias, not ringing, and not decimation. Each vertex was moved toward the centroid of a multi-foot neighborhood. On a curved wall that centroid sits inside the curvature, and on a thin part the neighborhood normal flips from one pass to the next. The vertices were then pushed to the wrong side, so the surface folded into nodules. The OBJ itself was the cloud.

The replacement blurs the signed distance on a 0.5 ft grid and extracts one zero level set. A level set of a single scalar field does not fold into a double-valued cloud. Confirmed on `occ-z17--26-s10-closeup.png` and in `viewer-check-s10.png`.

## Method

For each cluster, one 0.5 ft signed distance of the L1 mesh, then a separable Gaussian with sigma = cutoff / 4 (0.75, 1.5, and 2.5 ft). The zero level is shifted so the voxel solid matches L1's volume, then surface nets, then two Taubin passes. Cells more than 1 ft outside and connected to the exterior stay outside, so a wide gap is not filled by the iso shift. Cores that were at least 0.75 ft inside are not allowed to go positive. SMOOTH-6-LEAN shears the SMOOTH-6 surface along its length, varying between a flared base and a slight top taper.

The distance field and the three blurs are timed below. Each variant is under two seconds. The field itself is under one second.

| Cluster | Field | SMOOTH-3 | SMOOTH-6 | SMOOTH-10 |
| --- | --- | --- | --- | --- |
| occ-z17--26 | 0.4 s | 0.5 s | 0.8 s | 1.0 s |
| occ-z15--3 | 0.7 s | 0.9 s | 1.6 s | 1.4 s |
| occ-z16--1u+occ-z16--21 | 0.5 s | 0.8 s | 1.1 s | 1.5 s |

## Metrics

Noise is the RMS of the surface against a 3 ft box and a 6 ft box, as a percent of L1. That window is dominated by the wall's own curvature, so it only falls into the low 90s. Bump count (local peaks over 0.5 ft, per 1000 sq ft) does not fall as the cutoff grows. Open chains at 4, 12, and 24 ft are 0 for every row. The sheet-pair original volume is 0 because the two posed meshes are not one closed solid; compare variants to L1.

Full table: `metrics.csv`.

| Cluster | Level | Noise <3 ft | Noise <6 ft | Bumps | Thick mean Δ | Volume Δ | Lean 0–5° | Planar vertical | Orig within 2 ft | Result within 2 ft | Feature shift | Openings |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| occ-z17--26 | original | 102% | 95% | 111 | — | -42% | 24% | 3.1% | 100% | 100% | 0 | 1 · 25.3 ft |
| occ-z17--26 | L1 | 100% | 100% | 110 | 0 | 0 | 27% | 1.6% | 100% | 73% | 0.57 | 0 |
| occ-z17--26 | SMOOTH-3 | 98% | 99% | 114 | +6% | -0.4% | 22% | 1.7% | 100% | 77% | 0.85 | 0 |
| occ-z17--26 | SMOOTH-6 | 94% | 97% | 112 | +21% | -1.3% | 16% | 1.1% | 100% | 84% | 1.43 | 0 |
| occ-z17--26 | SMOOTH-10 | 93% | 96% | 107 | +22% | +16% | 17% | 0.2% | 100% | 84% | 1.58 | 0 |
| occ-z17--26 | SMOOTH-6-LEAN | 94% | 97% | 116 | +21% | -0.8% | 15% | 1.0% | 100% | 83% | 1.28 | 0 |
| occ-z15--3 | original | 100% | 99% | 107 | — | -47% | 16% | 1.6% | 100% | 100% | 0 | 2 · 62.3 ft |
| occ-z15--3 | L1 | 100% | 100% | 101 | 0 | 0 | 39% | 0.9% | 100% | 59% | 0.63 | 4 · 26.0 ft |
| occ-z15--3 | SMOOTH-3 | 98% | 100% | 108 | +7% | +0.5% | 33% | 2.5% | 100% | 62% | 0.92 | 0 |
| occ-z15--3 | SMOOTH-6 | 96% | 99% | 106 | +24% | +10% | 24% | 0.4% | 100% | 65% | 1.35 | 0 |
| occ-z15--3 | SMOOTH-10 | 96% | 98% | 102 | +27% | +45% | 29% | 0.5% | 100% | 67% | 1.42 | 0 |
| occ-z15--3 | SMOOTH-6-LEAN | 96% | 97% | 103 | +17% | +1.7% | 23% | 0.4% | 100% | 66% | 1.42 | 0 |
| sheet pair | original | 104% | 101% | 99 | — | n/a | 17% | 1.2% | 100% | 100% | 0 | 1 · 27.3 ft |
| sheet pair | L1 | 100% | 100% | 106 | 0 | 0 | 18% | 1.4% | 100% | 83% | 0.71 | 0 |
| sheet pair | SMOOTH-3 | 99% | 100% | 113 | +3% | +0.5% | 13% | 0.4% | 100% | 86% | 1.04 | 0 |
| sheet pair | SMOOTH-6 | 95% | 100% | 108 | +9% | +3.8% | 11% | 0.3% | 100% | 90% | 1.48 | 0 |
| sheet pair | SMOOTH-10 | 94% | 100% | 103 | +11% | +37% | 16% | 0.1% | 100% | 89% | 1.53 | 0 |
| sheet pair | SMOOTH-6-LEAN | 96% | 101% | 108 | +7% | -0.3% | 12% | 0.3% | 100% | 90% | 1.65 | 0 |

Clearance to the inner skin, report only: occ-z17--26 about 1.6–1.8 ft, occ-z15--3 about 1.0–1.3 ft, sheet pair about 0.04–0.19 ft on the variants (L1 was already 0.05 ft).

Checks that the numbers miss:

- SMOOTH-10 volume is 16%, 45%, and 37% above L1. The iso shift restores the voxel solid after the blur shrinks convex parts, and the mesh volume still overshoots because concave bays fill in.
- Mean thickness on SMOOTH-6 and SMOOTH-10 rises past 10% of L1 on occ-z17--26 and occ-z15--3.
- Feature shift passes 1 ft from SMOOTH-6 upward (about 1.3–1.6 ft).
- occ-z15--3 L1 has 4 measured openings, 26 ft total, narrowest 3.8 ft. Every smoothed level measures 0. The plan valley is still there. No new openings were counted.
- Minimum thickness moves with the 0.5 ft grid. It is not held within 10% of L1.

## What each variant reads as

- SMOOTH-3 reads as L1 with the fine grain softened. The mass, the notch, and the split between lobes stay. It does not read as a straight wall. Volume stays within 1% of L1. The measured bump count does not drop.
- SMOOTH-6 reads as a softer wall of the same cluster. Faces are calmer and the silhouette is still recognisable. It is thicker than L1, and on occ-z15--3 the volume is 10% high. It is not vertical and not a slab.
- SMOOTH-10 reads as the calmest surface: one soft curved face, no speckle, no stair-steps, lobes still recognisable. It also swells. The notch and the gap between masses round off, and the volume check fails. It is not a primitive arch or a flat wall.
- SMOOTH-6-LEAN reads as SMOOTH-6 with the base rolling out and the lean changing along the wall. Volume stays near L1. A large share of the surface is still more than 30° off vertical, from the cluster's own overhangs, and almost none of it is both vertical and planar. It does not read as a constant batter or a flat plane.

## Images and viewer

Same camera across Original, L1, SMOOTH-3, SMOOTH-6, SMOOTH-10, SMOOTH-6-LEAN. Solid shaded, ground plane, no ghost on the main sheets.

- `occ-z17--26-mid-perspective.png`, `-mid-plan.png`, `-mid-elevation.png`, `-mid-interior.png`, `-mid-closeup.png`, `-mid-ghost.png`
- `occ-z15--3-mid-perspective.png`, `-mid-plan.png`, `-mid-elevation.png`, `-mid-interior.png`, `-mid-closeup.png`, `-mid-ghost.png`
- `occ-z16--1u+occ-z16--21-mid-perspective.png`, `-mid-plan.png`, `-mid-elevation.png`, `-mid-interior.png`, `-mid-closeup.png`, `-mid-ghost.png`
- SMOOTH-10 close-up: `occ-z17--26-s10-closeup.png` and each `*-mid-closeup.png`

OBJs: `<cluster>-S3.obj`, `-S6.obj`, `-S10.obj`, `-S6L.obj`.

Viewer: `data/interpretation/lab/walls-test-3/viewer.html` (13.4 MB). Double-click, no server. Keys 1–6 and left/right arrows. Compare, ghost, plan, elevation, perspective, walk. Headless Chrome: `viewer-check-original.png`, `viewer-check-l1.png`, `viewer-check-s3.png`, `viewer-check-s6.png`, `viewer-check-s10.png`, `viewer-check-s6l.png`, `viewer-check-compare.png`. Console errors: none.

No winner was chosen.
