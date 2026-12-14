# Iteration 2 — Biological Research Lab

The carved mass follows the twenty clusters as separate shells. It does not read as one hall. It does not sit inside a closed plan of the primary sheet.

The outer limit is the inner surface of `primary.bin`. The habitable void is used only to aim routes. The enclosure file was not changed.

Smoothing was a box blur of 1.5 ft, two passes, a surface-nets extraction at iso 0.35, then eight laplacian passes held within 1.5 ft of that surface. Vertices closer than 0.5 ft to the inner skin, or on the outside of it, were moved back to 0.5 ft short of the skin.

## Before / after

| | Iteration 1 | Iteration 2 |
|---|---|---|
| Cluster surface within 3 ft of the result | 0.526 | 0.793 |
| Result within 3 ft of the clusters | 0.253 | 0.978 |
| Walkable floor | 7992 / 319.5 / 96.75 sq ft | 173 / 25 sq ft |
| Openings | 6 | 15 |
| Open chains at 4, 12, 24 ft | 0, 0, 0 | 0, 0, 0 |

The second fidelity number is above one half.

## Skin

The plan of the sheet at 1 ft has 1,243 section cells. Closing gaps up to 18 ft still left every cluster center outside it. 435 columns are enclosed somewhere else. The outline did not close.

Both plates were kept anyway, because a wall may keep a floor cell outside the line. All of that area is overflow: 754 sq ft at 5.75 ft (`occ-z16--23`, 173 sq ft of it walkable) and 749 sq ft at 22.25 ft (`occ-z16--22`, 25 sq ft walkable).

Seven clay cells passed through the inner skin and were removed, in five places: (237, 1, −511), (168, 1, −346), (162, 20, −346), (48, 40, −427), and (121, 42, −313). After smoothing, 776 vertices still crossed the skin. They were pulled back to the 0.5 ft gap, in 31 places. The largest are near (85, 15, −577), (175, 14, −502), (20, 11, −574), and (55, 38, −401).

After that trim, no remaining clay cell is within 1 ft of the inner skin. Skin contact is 0 ft of 714 ft of perimeter, and 0 of 83,681 sq ft of inner skin in the footprint. The contact that did exist is the crossing set above, now held at 0.5 ft.

## What failed

- The 1 ft plan never closed around the clusters, so the floor was not cut to a loop.
- The upper plate has 25 sq ft of headroom, not a 15 by 15 ft room.
- Clear width is the 8 ft opening, not a measured pinch along each route.
- Routes are straight lines that prefer the network. They are not a walked path through the void. Three room links (staff lobby, architecture studio, collaboration hub) leave the network entirely.
