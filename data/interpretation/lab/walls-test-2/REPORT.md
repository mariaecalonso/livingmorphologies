# Walls dial

Cell size **0.25 ft**. Each level is the original cluster, voxelised, edited as a solid, then taken off a signed-distance field (box blur, then surface nets) and Taubin-smoothed. L1 uses a 2-cell blur. L2 and L3 use a 3-cell blur after one plan-relax pass. Nothing was rebuilt from a centerline.

The original panel in the stills is the posed cluster mesh. L1, L2, and L3 are closed solids. Open chains at 4.01, 12.01, and 24.01 ft are 0 for every level. Clearance is distance to the stand-in inner skin (`loadBoundary`, v1). It is reported only.

Vertical share is the percent of surface area whose normal is within 25° of horizontal. Surface distance is the share of the original surface within 2 ft of the result, then the share of the result within 2 ft of the original.

| cluster | level | vertical share | original within 2 ft | result within 2 ft | mean / min thickness ft | floor-to-top | openings (total / narrowest ft) | feature shift ft | relief kept | clearance ft |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| occ-z17--26 | original | 43.3% | 100% | 100% | 7.32 / 2.00 | 0.0% | 0 | 0.00 | 100% | 2.06 |
| occ-z17--26 | L1 | 58.0% | 100% | 73.2% | 6.14 / 0.25 | 4.3% | 1 (22.5 / 22.5) | 0.26 | 106% | 1.69 |
| occ-z17--26 | L2 | 62.7% | 99.1% | 72.0% | 2.55 / 0.75 | 8.1% | 1 (21.5 / 21.5) | 0.34 | 103% | 2.21 |
| occ-z17--26 | L3 | 64.4% | 92.9% | 72.9% | 2.41 / 0.25 | 14.5% | 1 (21.5 / 21.5) | 0.26 | 103% | 2.33 |
| occ-z15--3 | original | 36.4% | 100% | 100% | 6.84 / 1.00 | 0.0% | 0 | 0.00 | 100% | 1.67 |
| occ-z15--3 | L1 | 62.2% | 100% | 59.1% | 5.01 / 0.25 | 17.2% | 3 (74.8 / 10.0) | 0.43 | 102% | 1.21 |
| occ-z15--3 | L2 | 67.6% | 98.5% | 58.1% | 2.70 / 0.25 | 15.3% | 4 (62.0 / 2.8) | 0.56 | 100% | 1.14 |
| occ-z15--3 | L3 | 70.5% | 85.4% | 57.8% | 2.70 / 0.75 | 23.9% | 4 (64.8 / 2.8) | 0.57 | 100% | 1.19 |
| occ-z16--1u+occ-z16--21 | original | 39.3% | 100% | 100% | 8.05 / 1.50 | 0.0% | 0 | 0.00 | 100% | 1.58 |
| occ-z16--1u+occ-z16--21 | L1 | 50.3% | 100% | 83.3% | 7.32 / 0.25 | 5.0% | 4 (49.5 / 5.5) | 0.56 | 99% | 0.07 |
| occ-z16--1u+occ-z16--21 | L2 | 60.5% | 96.9% | 81.7% | 2.35 / 0.25 | 5.8% | 3 (35.3 / 3.8) | 0.37 | 98% | 0.07 |
| occ-z16--1u+occ-z16--21 | L3 | 64.5% | 88.2% | 79.9% | 2.36 / 0.25 | 6.7% | 3 (36.8 / 5.3) | 0.61 | 97% | 0.09 |

Must-keep bends and lobes stay within 0.61 ft. Relief against a 6 ft smooth stays at the original's level. Mean thickness on L2 and L3 sits in the 1.5–3.5 ft band. A few lips still measure 0.25 ft. Floor-to-top stays low because the plan outline includes upper rims and the edges of openings, not only the outer face that reaches the ground. The sheet pair comes within 0.07 ft of the stand-in inner skin.

L1 — The cluster is still itself, carried down to the floor along its own outline, with the real undercroft left open. It reads as a grounded mass: thick, and only a short part of the outline is a continuous face up to 8 ft.

L2 — The thick body becomes a shell with an inside face, and more of the surface stands vertical, while the silhouette, bends, and relief remain. The floor-to-top run is still short, and some edges stay paper-thin.

L3 — The lean goes further and the plan simplifies, with the kept bends still within about 0.6 ft. It is the most upright of the three, and more of the original surface sits just outside the 2 ft band.

## Stills

Same camera across Original, L1, L2, L3. No ghost on the main sheets.

- `data/interpretation/lab/walls-test-2/occ-z17--26-dial-perspective.png`
- `data/interpretation/lab/walls-test-2/occ-z17--26-dial-plan.png`
- `data/interpretation/lab/walls-test-2/occ-z17--26-dial-elevation.png`
- `data/interpretation/lab/walls-test-2/occ-z17--26-dial-interior.png`
- `data/interpretation/lab/walls-test-2/occ-z17--26-dial-closeup.png`
- `data/interpretation/lab/walls-test-2/occ-z17--26-dial-ghost.png`
- `data/interpretation/lab/walls-test-2/occ-z15--3-dial-perspective.png`
- `data/interpretation/lab/walls-test-2/occ-z15--3-dial-plan.png`
- `data/interpretation/lab/walls-test-2/occ-z15--3-dial-elevation.png`
- `data/interpretation/lab/walls-test-2/occ-z15--3-dial-interior.png`
- `data/interpretation/lab/walls-test-2/occ-z15--3-dial-closeup.png`
- `data/interpretation/lab/walls-test-2/occ-z15--3-dial-ghost.png`
- `data/interpretation/lab/walls-test-2/occ-z16--1u+occ-z16--21-dial-perspective.png`
- `data/interpretation/lab/walls-test-2/occ-z16--1u+occ-z16--21-dial-plan.png`
- `data/interpretation/lab/walls-test-2/occ-z16--1u+occ-z16--21-dial-elevation.png`
- `data/interpretation/lab/walls-test-2/occ-z16--1u+occ-z16--21-dial-interior.png`
- `data/interpretation/lab/walls-test-2/occ-z16--1u+occ-z16--21-dial-closeup.png`
- `data/interpretation/lab/walls-test-2/occ-z16--1u+occ-z16--21-dial-ghost.png`

OBJ: `<cluster>-L1.obj`, `-L2.obj`, `-L3.obj` in the same folder. Numbers are in `metrics.csv`.

## Viewer

`data/interpretation/lab/walls-test-2/viewer.html` (18.2 MB). Double-click it. It opens from the file itself: three.js, OrbitControls, and the meshes are inside the file. No server.

Keys 1–4 select Original, L1, L2, L3. Left and right arrows step through them and leave the camera where it is. Double-click resets the view. Compare lays all four out in one scene. Ghost original draws the cluster in faint cyan. The ground is a 10 ft grid at y = 0, with a 6 ft figure. Walk stands at eye height 5.5 ft, 6 ft off the wall.

Headless Chrome opened that file, took a shot of each level and of compare, and reported no console errors: `viewer-check-original.png`, `viewer-check-l1.png`, `viewer-check-l2.png`, `viewer-check-l3.png`, `viewer-check-compare.png`.
