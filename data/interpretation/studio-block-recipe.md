# Studio block recipe

Decisions and limits: `data/interpretation/studio-block-decisions.md`. Atlas: `data/interpretation/decision-atlas.json`. The current chunk is `data/interpretation/reformed/studio-block/S2e`.

## S2e

Ten components, 30 clusters, `--noCrossRoom`. Built with `scripts/reform-chunk.ts`, then a mesh pass for the Taubin smooth, the fragment removal, and the chunk union. The chunk union uses manifold-3d, the same boolean path as `reform-chunk.ts`. `chunk.obj` is manifold, 555,972 faces. The floor is `floor.obj`, the F5a outline, one piece, 104,113.8 sf, manifold, 2,532 faces. A 453.3 sf outline piece at (193.4, 188.3) was dropped. The slab is 2 ft, from y = −2 to y = 0.

Parameters stored on every component:

| Parameter | Value |
|---|---|
| voxelSize | 0.5 ft |
| mergeGap | 1.5 ft |
| closeRadius | 1.0 ft |
| thickenRadius | 0.4 ft |
| smoothSigma | 0.6 ft |
| regularSigma | 0.6 ft (the blur) |
| floorThickness | 2 ft |
| floorCloseRadius | 10 ft |
| floorOutline | F5a |
| junctionRadius | 6 ft (unused while the fillet is on) |
| junctionProfile | fillet |
| junctionScale | 1.5 |
| junctionMin | 3 ft |
| junctionMax | 10 ft |
| openRadius | 0 |

The fillet is written only inside each wall’s r + 1 ft band, and only up to r + 1 ft. Isolated floor spikes under 3 ft tall, with a footprint under 4 sf and not connected to a wall, are removed after the base. Component 01 lost 18 such cells on the way into S2a; S2e keeps that mesh.

The fine band is 0.25 ft, from y = −2 to y = 18 (6 + junctionMax + 2). Above y = 5 it blends back to the 0.5 ft field, and the mesh above y = 5.5 comes from that field. Component 05’s whole band is 39.1 million cells and crashed, so `reform-chunk.ts --splitBand` cut it on the long axis into two grids of 483 × 80 × 584 with a 6 ft overlap, unioned the halves, then unioned the upper field. Components 01–04 and 06–10 are the S2a meshes.

Taubin, on 03, 06, 07, and 10 only: λ 0.5, μ −0.53, in steps of 5, stopping when curvature is at most 130% of the original and edges over 30° are at most 2%, or at 15 iterations. Vertices at y ≤ 0.3 and vertices on edges sharper than 35° stay fixed. Volume stays within 1% and no vertex moves more than 0.5 ft. 03 stopped at 5 iterations (124%, 1.2%). 06 and 07 ran 15 and landed at 128% and 129%. 10 ran 15 and remains at 139% with edges at 1.1%; movement was 0.40 ft and the volume change was 0.04%, so the cap stopped it while the fixed creases still carry the curvature.

Component 08’s extra 22 sf shell (7 cf) was removed. Component 06 keeps its second shell. S2 already had one there.

## Chain

- S1. `reform-chunk.ts`. Close 1.5, thicken 0.75, smooth 1.25, junction radius 6, generated floor. Dropped: the floor is not F5a and the junction is not the fillet.
- S2. Same radii, F5a, cubic blend at 1.75× with limits 3–14 ft. Kept as the full-chunk source. Not the final look.
- A1. Component 09 only, close 1.0, thicken 0.4, smooth 0.6. Kept as the look. Not a full chunk. A2, A3, R0–R3, T1–T3, J1, J2, J-A, J-B, and J-D are subset trials and were not carried forward.
- J-C. Fillet, scale 1.5, min 3 ft, max 10 ft, on components 05, 07, and 10. Kept as the base.
- V1, V2, V3. `scripts/studio-block-stages.ts`, A1 radii. V1 is the reform, V2 adds pockets, V3 classifies holes and then drops each solid column to the slab (`V3` replaces `V3-before-contact`). Dropped. `V3b/report.json` records the cause of the stair: the stage extract copied the 0.5 ft field into the 0.25 ft band by nearest neighbor, and `capFaces` locked that step with a 0.5 ft edge. The later stage work then eroded the walls. The chunk returned to `reform-chunk.ts`.
- V3b. `scripts/v3b.ts`, from `V3-before-contact`: a 0.6 ft blur, sampled trilinearly at 0.25 ft. A repair of the stair, not the line that continued.
- V4. `scripts/studio-block-floor.ts`. Stage 4 floor on the V3 walls. Not the S2e floor. S2e keeps the F5a slab.
- S2c. `reform-chunk.ts` with the S2 radii and the J-C fillet. The return to that script. Dropped as the final because the radii were still S2’s.
- S2d. Same parameters as S2c. Face counts match S2c except component 06 (127,048 versus 127,072). Not the A1-radius build.
- S2a. S2’s recipe with the A1 radii and the J-C fillet. Component 05 fell back to the 0.5 ft field (4.2% of edges over 30°). Kept as the mesh S2e copies.
- S2e. S2a, with component 05 rebuilt on the split 0.25 ft band, the Taubin pass, and the fragment removed.

## Decisions

From `data/interpretation/studio-block-decisions.md`.

The look is A1: close 1.0, thicken 0.4, smooth 0.6, the original’s articulated character, no added roughness. The base is the J-C fillet, a concave flare, rise about equal to reach, no halos. The floor starts at the F5a outline, a 2 ft slab with its top at y = 0. F5a is an initial boundary. Void and enclosure overflow is reported and is not a blocker. The floor is cut at the enclosure outline.

Option B is decision 9, recorded on `data/interpretation/reformed/studio-block/S2e-attach/attachments.json`. Only a perimeter wall whose outer face is within 3 ft of the F5a boundary, with no floor on its outer side, and within 15 ft of the skin, extends to 0.5 ft short of the Primary Enclosure inner surface, with a flared tip and a 2 ft tolerance. Where the skin is porous, the wall ends on the nearest solid point or stays free. Interior walls stay free. Skin geometry is not written into the meshes. The attachment prototypes are separate folders (`S2-attach`, `S2a-attach`, `S2e-attach`) and are not part of the S2e chunk.

## S2e metrics

Curvature is the A1 metric as a percentage of the original. Edges over 30° are the share of edge length. Floor contact is the share of 2 ft plan cells that rise above y = 4 and also reach y ≤ 0.5. Volume is against S2a.

| Component | Curvature | Edges over 30° | Shells | Volume vs S2a | Floor contact |
|---|---:|---:|---:|---:|---:|
| 01 | 92% | 2.3% | 1 | 0 | 1.00 |
| 02 | 95% | 1.3% | 1 | 0 | 1.00 |
| 03 | 124% | 1.2% | 1 | +12 cf | 0.97 |
| 04 | 108% | 0.4% | 1 | 0 | 1.00 |
| 05 | 90% | 2.3% | 1 | −1,620 cf | 0.97 |
| 06 | 128% | 1.2% | 2 | +9 cf | 0.94 |
| 07 | 128% | 1.2% | 1 | +10 cf | 1.00 |
| 08 | 111% | 0.6% | 1 | −7 cf | 1.00 |
| 09 | 95% | 0.7% | 1 | 0 | 1.00 |
| 10 | 139% | 1.1% | 1 | +8 cf | 1.00 |

## Not built

Room-based simplification, hole closing, pockets, circulation passages, partitions, and glazing are specified in the decisions file and are not in S2e.

The Atlas records are provisional (`status` proposed, `approved` false) and cite `data/interpretation/reformed/studio-block/V3/report.json`, not S2e. Treatment, pockets, and openings:

- `public-lobby`, `private-staff-lobby`, `architecture-design-studio`, `prototyping-fabrication-lab`, `biological-research-lab`, `interdisciplinary-collaboration-hub`, `public-exhibition-gallery`, `indoor-public-gathering`: `:treatment`, `:pockets`, and `:openings`.
- `product-design-studio`: `:pockets` only (a pocket-decision list). No `:treatment` or `:openings`.
- `secondary-public-lobby`, `waterfront-gathering`, and `public-restaurant`: none of the three.

`public-lobby:pockets` also exists as an earlier pocket-decision list, separate from the studio-block pockets record of the same id.
