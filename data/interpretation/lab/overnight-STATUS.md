# Overnight status

Started 2026-12-18 03:16 Eastern. Unattended. Branch work stays local. No commit, no push.

## Decisions

- No stale mesh Node process was running. The dev server and editor processes were left alone.
- New files only. Existing objs, `floor-outline.json`, `openings.json`, and `glass-v4.json` are not overwritten.
- Chunk 1 Floor stays on v6 unless a v7 mesh passes the ring gate.
- Fit does not move vertices: it is a copy of the floor mesh under a new name.
- The envelope / skin is only a height reference for the roof and glass, not a shape to fit.


## Part 0 — base ring
- Decision: the ring is (b) folded faces along the v6 landing smooth. 5,834 edges below y = 2 have opposing normals (dot < -0.7). A 3–5 ft fillet on this perimeter would add more than 1% volume, so the fix is local face repair, not a new fillet.
- Flipped 0 faces. Creases 17545 -> 17545. Volume 151569 -> 151569 (0.00%). Open 0, non-manifold 0, parts 1, outward true. Gate pass. Vertices were not moved.
- Registered chunk 1 Floor on stage-4-floor-v7.obj.

## Part 0 continued — concave fillet
- The v7 face flip moved 0 vertices and was not a fillet. Chunk 1 Floor was pointed back at stage-4-floor-v6.obj. v7 stays on disk as that unchanged copy.
- Case (a): the ring is a sharp cove. Ring vertices on the exterior wall and the slab top, within 4 ft of the cluster base and below y = 3, move onto a circular fillet. Interior surfaces and everything outside that ring stay put. Tried radii: 3, then 4, then 5.
- v6 baseline under this count: creases 17545, opposed base edges 3959, volume 205078, open 0, non-manifold 0, parts 1.
- Radius 3 ft: moved 22873 (mean 0.31 ft), reverted 612. Creases 20032 (limit 17545). Opposed base edges 3959 -> 3369. Volume 205078 -> 208526 (1.68%). Outside-ring move 0.000 ft. Open 0, non-manifold 0, parts 1, outward true. Gate fail.
- Radius 4 ft: moved 31771 (mean 0.49 ft), reverted 1094. Creases 22082 (limit 17545). Opposed base edges 3959 -> 3407. Volume 205078 -> 211197 (2.98%). Outside-ring move 0.000 ft. Open 0, non-manifold 0, parts 1, outward true. Gate fail.
- Radius 5 ft: moved 35266 (mean 0.75 ft), reverted 8128. Creases 26133 (limit 17545). Opposed base edges 3959 -> 3598. Volume 205078 -> 213133 (3.93%). Outside-ring move 0.000 ft. Open 0, non-manifold 0, parts 1, outward true. Gate fail.
- All three radii failed the gate. Kept Floor v6. v8 was not written.

## Chunk 1
- Connect left on stage-3b-connect-v3-repaired.obj.
- Floor stays stage-4-floor-v6.obj. The 3, 4, and 5 ft coves failed volume and creases. The fillet function remains in this floor step for later chunks.
- Fit copies the floor. Nothing moved. data/interpretation/lab/chunk-1-v4/stage-5-fit-v7.obj.
- data/interpretation/lab/chunk-1-v4/stage-5-fit-v7.obj 55.2 MB.
- Fit: open 0, non-manifold 0, parts 1, outward true, volume 205078.
- Openings cut failed (Not manifold). Second try is the same cut once more.
- Openings cut failed again (Not manifold). Simplest valid mesh is the closed fit solid. Passages, windows, and the lab niche stay in openings-v7.json.
- data/interpretation/lab/chunk-1-v4/stage-6-openings-v7.obj 55.2 MB.
- Roof clear height on spans 9.0 ft. Cluster overlap 0.3 ft on 3346 cells. Cap 1.5 ft.
- Roof: open 0, non-manifold 0, parts 1, outward true, volume 17110.
- data/interpretation/lab/chunk-1-v4/roof-v7.obj 1.0 MB.
- data/interpretation/lab/chunk-1-v4/glass-v7.obj 0.1 MB.
- Glass union failed (Not manifold). Simplest valid file is the openings mesh plus the glass file kept separate in the manifest. Stage mesh copies the openings mesh.
- Complete seal is a 1.5 ft voxel union, dilated one cell so the roof overlap connects.
- Complete: open 29348, non-manifold 37, parts 1221, outward true, volume 175442.
- Voxel seal failed (Complete failed the closed-manifold gate). Second try unions the mass and the roof directly.
- Seal failed again (Not manifold). Simplest valid complete mesh is the closed openings solid.
- data/interpretation/lab/chunk-1-v4/stage-8-complete-v7.obj 55.2 MB.
- Registered chunk 1 Fit, Openings, Glass, and Complete.
- Wrote data/interpretation/lab/chunk-1-final/manifest.json. Mass is the openings mesh, glass is the ribbon, skin is the roof cap.
- Chunk 1 section plane stays x = 122.31 ft (offset 21.504, rotation 90 degrees). Cuts only.
- Saved chunk-1-01 offset 4.01 rotation 0.
- Saved chunk-1-02 offset 21.504 rotation 1.5707963267948966.
- Chunk 1 build finished.
- Seal grid 152x29x106 at 2 ft.
- Seal v8 open 0, non-manifold 0, parts 1, outward true, volume 718105.
- Registered chunk 1 Complete on stage-8-complete-v8.obj. v7 remains the unsealed copy.

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor outline 800 points, glass 800. Slab is one 1 ft cell; a 0.5 ft slab does not survive this grid.
- Floor fusion: open 0, non-manifold 0, parts 1, outward true, volume 180380.
- Floor fillet 3 ft: creases 6093 -> 6665, volume 0.30%, outside move 0.000. Gate fail.
- Floor fillet 4 ft: creases 6093 -> 7769, volume 0.52%, outside move 0.000. Gate fail.
- Floor fillet 5 ft: creases 6093 -> 8875, volume 0.68%, outside move 0.000. Gate fail.
- data/interpretation/lab/chunk-2-v4/stage-4-floor-v7.obj 19.7 MB.
- Fit copies the floor. Nothing moved. data/interpretation/lab/chunk-2-v4/stage-5-fit-v7.obj.
- data/interpretation/lab/chunk-2-v4/stage-5-fit-v7.obj 19.7 MB.
- Fit: open 0, non-manifold 0, parts 1, outward true, volume 180380.
- Openings cut failed (Non-finite vertex). Second try is the same cut once more.
- Openings cut failed again (Non-finite vertex). Simplest valid mesh is the closed fit solid. Passages, windows, and the lab niche stay in openings-v7.json.
- data/interpretation/lab/chunk-2-v4/stage-6-openings-v7.obj 19.7 MB.
- Roof clear height on spans 9.0 ft. Cluster overlap 0.3 ft on 1758 cells. Cap 1.5 ft.
- Roof: open 0, non-manifold 0, parts 1, outward true, volume 19536.
- data/interpretation/lab/chunk-2-v4/roof-v7.obj 1.2 MB.
- data/interpretation/lab/chunk-2-v4/glass-v7.obj 0.2 MB.
- Glass stage: open 0, non-manifold 0, parts 2, outward true, volume 187461.
- Glass union failed (Glass stage failed the closed-manifold gate). Simplest valid file is the openings mesh plus the glass file kept separate in the manifest. Stage mesh copies the openings mesh.
- Complete seal is a 2 ft level-set union, dilated one cell so the roof overlap connects.
- Complete: open 0, non-manifold 0, parts 1, outward true, volume 1010007.
- data/interpretation/lab/chunk-2-v4/stage-8-complete-v7.obj 9.5 MB.
- Registered chunk 2 Fit, Openings, Glass, and Complete.
- Wrote data/interpretation/lab/chunk-2-final/manifest.json. Mass is the openings mesh, glass is the ribbon, skin is the roof cap.
- Chunk 2 slices use the chunk section helper.
- Chunk 2 build finished.
- Chunk 2 outline is entirely tagged glass: the 90 ft close was measured inside a grid padded only 4 ft, so the boundary is the grid inset, not the cluster wall. Left as written. Chunk 3 uses a 96 ft pad and a cropped fusion grid.

## Chunk 3
- Connect chunk 3: repairing winding on data/interpretation/lab/chunk-3-v4/stage-4-connect.obj.
- Connect before repair: open 2517, non-manifold 19371, parts 40, outward true.
- Connect after repair: open 2517, non-manifold 19371, parts 40, outward true.
- data/interpretation/lab/chunk-3-v4/stage-4-connect-repaired-v7.obj 78.0 MB — over 60 MB.
- Floor outline 928 points, glass 800. Slab is one 1 ft cell; a 0.5 ft slab does not survive this grid.
- Floor fusion: open 0, non-manifold 0, parts 1, outward true, volume 156415.
- Floor fillet 3 ft: creases 5715 -> 6964, volume 0.57%, outside move 0.000. Gate fail.
- Floor fillet 4 ft: creases 5715 -> 8956, volume 1.00%, outside move 0.000. Gate fail.
- Floor fillet 5 ft: creases 5715 -> 10910, volume 1.34%, outside move 0.000. Gate fail.
- data/interpretation/lab/chunk-3-v4/stage-4-floor-v7.obj 25.0 MB.
- Fit copies the floor. Nothing moved. data/interpretation/lab/chunk-3-v4/stage-5-fit-v7.obj.
- data/interpretation/lab/chunk-3-v4/stage-5-fit-v7.obj 25.0 MB.
- Fit: open 0, non-manifold 0, parts 1, outward true, volume 156416.
- Chunk 3 stopped: Cannot read properties of undefined (reading 'flatMap')

## Chunk 3
- Connect for chunk 3 already has data/interpretation/lab/chunk-3-v4/stage-4-connect-repaired-v7.obj. Left it.
- data/interpretation/lab/chunk-3-v4/stage-5-fit-v7.obj already exists. Left it.
- data/interpretation/lab/chunk-3-v4/stage-5-fit-v7.obj 25.0 MB.
- Fit: open 0, non-manifold 0, parts 1, outward true, volume 156416.
- Openings: open 0, non-manifold 0, parts 8, outward true, volume 146088.
- Openings cut failed (Openings failed the closed-manifold gate). Second try is the same cut once more.
- Openings: open 0, non-manifold 0, parts 8, outward true, volume 146088.
- Openings cut failed again (Openings failed the closed-manifold gate). Simplest valid mesh is the closed fit solid. Passages, windows, and the lab niche stay in openings-v7.json.
- data/interpretation/lab/chunk-3-v4/stage-6-openings-v7.obj 25.0 MB.
- Roof clear height on spans 9.0 ft. Cluster overlap 0.3 ft on 2609 cells. Cap 1.5 ft.
- Roof: open 0, non-manifold 0, parts 1, outward true, volume 14472.
- data/interpretation/lab/chunk-3-v4/roof-v7.obj 0.9 MB.
- data/interpretation/lab/chunk-3-v4/glass-v7.obj 0.2 MB.
- Glass stage: open 0, non-manifold 0, parts 1, outward true, volume 161205.
- data/interpretation/lab/chunk-3-v4/stage-7-glass-v7.obj 25.5 MB.
- Complete seal is a 2 ft level-set union, dilated one cell so the roof overlap connects.
- Complete: open 0, non-manifold 0, parts 1, outward true, volume 855582.
- data/interpretation/lab/chunk-3-v4/stage-8-complete-v7.obj 7.5 MB.
- Registered chunk 3 Fit, Openings, Glass, and Complete.
- Wrote data/interpretation/lab/chunk-3-final/manifest.json. Mass is the openings mesh, glass is the ribbon, skin is the roof cap.
- Chunk 3 slices use the chunk section helper.
- Chunk 3 build finished.

## Rollup

No commit. No push.

### Chunk 1
- Stages: Clusters, Smooth, Connect (repaired v3), Floor v6, Fit, Openings, Glass, Complete. All registered.
- Floor stayed on stage-4-floor-v6.obj. The ring is a sharp cove. Radii 3, 4, and 5 ft were built by moving exterior base vertices onto a circular fillet. All three failed: volume 1.68% / 2.98% / 3.93% (limit 1%) and creases rose from 17,545 to 20,032 / 22,082 / 26,133. stage-4-floor-v7.obj is the unchanged copy. v8 was not written.
- Fit, Openings, and the Glass stage mesh are the same closed solid as the floor (55.2 MB each). Open 0, non-manifold 0, 1 component, outward. Manifold refused the floor, so the passages were not cut.
- openings-v7.json: one organic passage per joint (4–8 ft by 7–10 ft), two lobby windows, one lab niche. The lab has no window.
- Roof roof-v7.obj 1.0 MB. Closed, 1 component, outward. Span clear height 9.0 ft. Cluster tops overlapped 0.3 ft. Cap 1.5 ft.
- glass-v7.obj 0.1 MB. 7 runs, 236 ft, every piece closed and outward. Shortest run 8.4 ft. 121 roof rays missed, so some glass stops on the mass instead of the roof.
- Complete stage-8-complete-v8.obj 7.6 MB. 2 ft level-set seal of the solid and the roof. Open 0, non-manifold 0, 1 component, outward. The v7 file is the unsealed copy and is not registered.
- Manifest chunk-1-final/manifest.json. Previous manifest copied to manifest.backup-before-overnight.json.
- Slices chunk-1-01 and chunk-1-02 resaved. Section plane kept at x = 122.31 ft (offset 21.504, rotation 90 degrees).
- Nothing over 60 MB.

### Chunk 2
- Connect left on stage-4-connect-repaired.obj.
- Floor stage-4-floor-v7.obj 19.7 MB. 90 ft silhouette close, fused on a 1 ft grid, slab about 1 ft thick. Closed, 1 component, outward, volume 180,380. Cove radii 3, 4, 5 failed the crease gate (volume stayed under 1%).
- Fit and Openings are that same solid (19.7 MB). The boolean reported a non-finite vertex, so the mesh was not cut. Schedule is openings-v7.json.
- The outline’s 800 points are all tagged glass. The close was measured in a grid padded only 4 ft, so the loop is not the cluster wall. Glass is one 800 ft run. Closed and outward. 406 roof rays missed.
- Glass stage mesh is the openings solid, not the union (the union had 2 components). The manifest keeps glass-v7.obj separate.
- Roof 1.2 MB, closed, 1 component. Complete seal stage-8-complete-v7.obj 9.5 MB, closed, 1 component, outward.
- Slices chunk-2-01 and chunk-2-02 saved, and the fast drawings were written.
- Nothing over 60 MB.

### Chunk 3
- Connect repair wrote stage-4-connect-repaired-v7.obj, 78.0 MB, over 60 MB. It was already outward. Open edges stayed 2,517, non-manifold edges stayed 19,371, 40 components. Winding repair cannot fix those edges.
- Floor stage-4-floor-v7.obj 25.0 MB. Closed, 1 component, outward, volume 156,415. Cove radii failed the crease gate. Outline 928 points, 800 tagged glass.
- Fit and Openings are that solid (25.0 MB). A cut was produced but it fell into 8 components, so it was rejected and the closed solid was kept. Schedule is openings-v7.json.
- Glass stage-7-glass-v7.obj 25.5 MB is the union of that solid and the glass. Closed, 1 component, outward. glass-v7.obj is 58 runs, 800 ft, shortest 0.05 ft, 302 roof rays missed.
- Roof 0.9 MB, closed, 1 component. Complete seal 7.5 MB, closed, 1 component, outward.
- Slices chunk-3-01 and chunk-3-02 saved, and the fast drawings were written.

### Still for a person
- Cut the scheduled passages into the three solids. The lab niche and the lobby windows are in the chunk 1 schedule only.
- The base cove is still the v6 corner on chunk 1. A 3 ft fillet on that perimeter adds more than 1% volume, and the vertex move adds creases. Chunks 2 and 3 need the same cove once a move exists that does not raise the crease count.
- Retag the chunk 2 outline: it is entirely glass because of the tight grid. Rebuild that chunk’s glass after the tags are real wall and glass runs.
- Chunk 3 connect is still non-manifold and 78 MB. The floor onward does not use that mesh’s defects; the connect file itself is not a clean solid.
- Chunk 1 glass has runs shorter than 9 ft where the roof ray missed. Chunk 3 has runs down to 0.05 ft.
- Chunk 2 and 3 slabs are about 1 ft thick, not 0.5 ft. The 1 ft grid cannot hold a thinner slab.

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.539, wall 47 ft, glass 550 ft, protrusion 0.416 ft, wall gap 0.000 ft.
- Chunk 2 stopped: floor wall protrusion is 0.416 ft

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, wall gap 0.000 ft.
- Chunk 2 stopped: slab outline did not triangulate

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, wall gap 0.000 ft.
- Slab outline did not triangulate. The 0.5 ft plate is the filled silhouette.
- Chunk 2 stopped: Not manifold

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, wall gap 0.000 ft.
- Slab outline did not triangulate. The 0.5 ft plate is the filled silhouette.
- Floor mass grid 108x31x85 at 2 ft. The slab stays a separate 0.5 ft plate.
- Chunk 2 stopped: Not manifold

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, wall gap 0.000 ft.
- Slab outline did not triangulate. The 0.5 ft plate is the filled silhouette.
- Floor mass grid 108x31x85 at 2 ft. The slab stays a separate 0.5 ft plate.
- Chunk 2 stopped: Not manifold

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, wall gap 0.000 ft.
- Slab outline did not triangulate. The 0.5 ft plate is the filled silhouette.
- Floor mass grid 108x31x85 at 2 ft. The slab stays a separate 0.5 ft plate.
- Floor level set is a solid.
- Floor body is cut off at y = -0.05.
- Chunk 2 stopped: union: Not manifold

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- Floor plan grid 431x385 at 1 ft, padded 110 ft past a 90 ft close.
- Floor outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, wall gap 0.000 ft.
- Slab outline did not triangulate. The 0.5 ft plate is the filled silhouette.
- Floor mass grid 108x31x85 at 2 ft. The slab stays a separate 0.5 ft plate.
- Floor level set is a solid.
- Floor body is cut off at y = -0.05.
- Floor fusion: open 0, non-manifold 0, parts 1, outward true, volume 175204.
- Slab band y -0.500 to 0.000 (0.5 ft plate, top at y = 0).
- data/interpretation/lab/chunk-2-v4/stage-4-floor-v8.obj 4.1 MB.
- Fit copies the floor. Nothing moved. data/interpretation/lab/chunk-2-v4/stage-5-fit-v8.obj.
- data/interpretation/lab/chunk-2-v4/stage-5-fit-v8.obj 4.1 MB.
- Fit: open 0, non-manifold 0, parts 1, outward true, volume 175204.
- Openings cut failed (Non-finite vertex). Second try is the same cut once more.
- Openings cut failed again (Non-finite vertex). Simplest valid mesh is the closed fit solid. Passages, windows, and the lab niche stay in openings-v8.json.
- data/interpretation/lab/chunk-2-v4/stage-6-openings-v8.obj 4.1 MB.
- Roof clear height on spans 9.0 ft. Cluster overlap 0.3 ft on 1744 cells. Cap 1.5 ft.
- Roof: open 0, non-manifold 0, parts 1, outward true, volume 9450.
- data/interpretation/lab/chunk-2-v4/roof-v8.obj 0.5 MB.
- data/interpretation/lab/chunk-2-v4/glass-v8.obj 0.1 MB.
- Glass stage: open 0, non-manifold 0, parts 6, outward true, volume 179667.
- Glass union failed (Glass stage failed the closed-manifold gate). Simplest valid file is the openings mesh plus the glass file kept separate in the manifest. Stage mesh copies the openings mesh.
- Complete seal grid 223x65x176 at 1 ft.
- Surface nets after Taubin: open 0, non-manifold 72, parts 1, outward true.
- Surface nets was not one closed shell. Same 1 ft distance field is meshed with a level set, then Taubin stays on.
- Level set after Taubin: open 0, non-manifold 0, parts 1, outward true.
- Stair-step lattice share 0.0%.
- Seal silhouette samples farther than 1 ft: 0.00%.
- Quadric decimation at 0.35 ft, about 4.2 MB.
- Complete: open 0, non-manifold 0, parts 2, outward true, volume 262800.
- Seal failed (Complete failed the closed-manifold gate). Second try unions the mass and the roof directly.
- Seal failed again (Not manifold). Simplest valid complete mesh is the closed openings solid.
- data/interpretation/lab/chunk-2-v4/stage-8-complete-v8.obj 4.1 MB.
- Registered chunk 2 Fit, Openings, Glass, and Complete.
- Wrote data/interpretation/lab/chunk-2-final/manifest.json. Mass is the openings mesh, glass is the ribbon, skin is the roof cap.
- Chunk 2 slices use the chunk section helper.
- Chunk 2 build finished.

## Chunk 2
- Connect skipped. Using stage-4-connect-repaired.obj.
- data/interpretation/lab/chunk-2-v4/stage-8-complete-v8.obj already exists and stays. The smooth seal is data/interpretation/lab/chunk-2-v4/stage-8-complete-v9.obj.
- Complete seal grid 223x65x176 at 1 ft.
- Surface nets after Taubin: open 0, non-manifold 72, parts 1, outward true.
- Surface nets was not one closed shell. Same 1 ft distance field is meshed with a level set, then Taubin stays on.
- Level set after Taubin: open 0, non-manifold 0, parts 1, outward true.
- Stair-step lattice share 0.0%.
- Seal silhouette samples farther than 1 ft: 0.00%.
- Quadric decimation at 0.35 ft, about 4.2 MB.
- Quadric result is parts 2, open 0. The smoothed seal is kept.
- Complete: open 0, non-manifold 0, parts 1, outward true, volume 264752.
- data/interpretation/lab/chunk-2-v4/stage-8-complete-v9.obj 23.9 MB.
- Registered chunk 2 Complete only.

## Chunk 3
- Connect for chunk 3 already has data/interpretation/lab/chunk-3-v4/stage-4-connect-repaired-v7.obj. Left it.
- Complete seal grid 199x74x279 at 1 ft.
- Surface nets after Taubin: open 0, non-manifold 230, parts 1, outward true.
- Surface nets was not one closed shell. Same 1 ft distance field is meshed with a level set, then Taubin stays on.
- Level set after Taubin: open 0, non-manifold 0, parts 1, outward true.
- Stair-step lattice share 0.0%.
- Seal silhouette samples farther than 1 ft: 0.00%.
- Quadric decimation at 0.35 ft, about 7.3 MB.
- Complete: open 0, non-manifold 0, parts 1, outward true, volume 336183.
- data/interpretation/lab/chunk-3-v4/stage-8-complete-v8.obj 4.9 MB.
- Registered chunk 3 Complete only.

## Chunk 1
- Connect left on stage-3b-connect-v3-repaired.obj.
- data/interpretation/lab/chunk-1-v4/stage-8-complete-v8.obj already exists and stays. The smooth seal is data/interpretation/lab/chunk-1-v4/stage-8-complete-v9.obj.
- Complete seal grid 300x55x209 at 1 ft.
- Surface nets after Taubin: open 0, non-manifold 280, parts 1, outward true.
- Surface nets was not one closed shell. Same 1 ft distance field is meshed with a level set, then Taubin stays on.
- Level set after Taubin: open 0, non-manifold 0, parts 1, outward true.
- Stair-step lattice share 0.0%.
- Seal silhouette samples farther than 1 ft: 0.00%.
- Quadric decimation at 0.35 ft, about 6.8 MB.
- Quadric result is parts 2, open 0. The smoothed seal is kept.
- Complete: open 0, non-manifold 0, parts 1, outward true, volume 325521.
- data/interpretation/lab/chunk-1-v4/stage-8-complete-v9.obj 33.4 MB.
- Registered chunk 1 Complete only.

### v8 floor and smooth seal
- Chunk 2 floor rebuilt as stage-4-floor-v8.obj. Outline area/bbox 0.537, wall 57 ft, glass 566 ft, protrusion 0.020 ft, slab y -0.500 to 0.000, closed, 1 component, outward. Fit, openings, roof, glass, manifest, and slices are v8. The opening boolean failed; the closed solid was kept and the schedule is openings-v8.json.
- Chunk 2 complete is stage-8-complete-v9.obj (23.9 MB). Surface nets had 72 non-manifold edges, so the seal is the 1 ft level set after Taubin. Quadric split it into 2 parts and was not kept. Closed, 1 component, outward, stair lattice 0%, silhouette drift 0%. stage-8-complete-v8.obj is the earlier openings copy and was left in place.
- Chunk 3 floor outline area/bbox is 0.569, so it is not a rectangle and was not rebuilt. The stored slab thickness is still 1 ft.
- Chunk 3 complete is stage-8-complete-v8.obj (4.9 MB): 1 ft level set, Taubin, quadric at 0.35 ft, closed, 1 component, outward, stair lattice 0%.
- Chunk 1 complete, done last, is stage-8-complete-v9.obj (33.4 MB). The stair-step stage-8-complete-v8.obj was not overwritten. Quadric was rejected (2 parts); the smoothed seal was kept. No commit.
