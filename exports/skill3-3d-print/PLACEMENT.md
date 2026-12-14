# Skill 3 print plates — Bambu Lab P1S

These STLs are the Final Catalogue repaired solidified meshes. Source files were not modified. Open and Capped meshes were not used.

Scale: 2 mm per stored unit. The 20-unit module is 40 mm wide.
Nominal target kept: 20 stored units = 40 mm, scale 2.

Each plate also has one combined STL with its five morphologies already standing and spaced. Import that file and let Bambu Studio center it. Do not rotate the combined file.

The individual STLs keep the stored axes, in millimetres. X and Z are the plan. Y is the architectural vertical. Nothing was smoothed, remeshed, or thickened.

Bambu Studio uses Z up. For an individual STL, apply the rotation in the table, then check the size panel. If the height does not match, reverse the sign of rotation X and check again.

The position fields are the object center, in millimetres from the front-left corner of the 256 × 256 mm bed. Slicer Y runs toward the back. The front row sits toward Y = 0. The back row sits behind it.

Print each plate as one job by layer. Do not use print-by-object. The gap is for brims and tree supports, not for the toolhead.

Starting settings, not a confirmed profile for every morphology: PLA, 0.4 mm nozzle, 0.16 mm layers, 3 wall loops, 10–15% gyroid, organic/tree supports where the table asks for them.

No Bambu Studio 3MF was written. This folder has the STL sets and this placement guide.

## Plate 1 — lobby

Combined file: `plate-1-lobby.stl`. Individual files are in `plate-1-lobby/`. Achieved margin 65.2 mm (X) and 86.3 mm (Y). Gap 12 mm between bounding boxes.

| Row | Model | Center X | Center Y | Bed width | Bed depth | Height | Rotation X |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| front | Vertical_Void_N24.stl | 104.1 | 103.1 | 40.8 | 33.7 | 40.7 | 90 |
| back | Compressed_Sequential_N03.stl | 82.9 | 154.9 | 35.3 | 29.6 | 40.8 | 90 |
| back | Continuous_Hall_N15.stl | 129.7 | 153 | 34.3 | 33.4 | 31.1 | -90 |
| front | Topographic_Ground_Field_N09.stl | 154.4 | 105.3 | 35.8 | 38.1 | 40.8 | 90 |
| back | Linear_Gallery_N19.stl | 174.8 | 155.6 | 31.9 | 28.3 | 40.8 | 90 |

Rotation Y = 0° and rotation Z = 0° for every model. After rotating, Size Z must equal Height, Size X must equal Bed width, and Size Y must equal Bed depth.

- Vertical_Void_N24.stl: A skirt is enough. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.
- Compressed_Sequential_N03.stl: Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model. Organic/tree supports from the build plate. Keep support off interior surfaces.
- Continuous_Hall_N15.stl: A skirt is enough. No organic supports indicated by faces steeper than 45°.
- Topographic_Ground_Field_N09.stl: Brim 5–8 mm. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.
- Linear_Gallery_N19.stl: A skirt is enough. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.

## Plate 2 — workspace

Combined file: `plate-2-workspace.stl`. Individual files are in `plate-2-workspace/`. Achieved margin 79.2 mm (X) and 91.4 mm (Y). Gap 12 mm between bounding boxes.

| Row | Model | Center X | Center Y | Bed width | Bed depth | Height | Rotation X |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| front | Open_Hall_N08.stl | 104.3 | 106.9 | 40.8 | 31 | 40.8 | 90 |
| front | Terraced_N06.stl | 154.4 | 109.2 | 35.3 | 35.5 | 40.8 | 90 |
| back | Flat_Deep_Plan_N16.stl | 87.3 | 151.8 | 16.1 | 25.7 | 40.8 | 90 |
| back | Void_Edge_N19.stl | 123.2 | 155.2 | 31.7 | 18.8 | 40.8 | 90 |
| back | Undulated_N06.stl | 163.9 | 153.8 | 25.7 | 21.5 | 40.4 | -90 |

Rotation Y = 0° and rotation Z = 0° for every model. After rotating, Size Z must equal Height, Size X must equal Bed width, and Size Y must equal Bed depth.

- Open_Hall_N08.stl: A skirt is enough. Organic/tree supports from the build plate. Keep support off interior surfaces.
- Terraced_N06.stl: A skirt is enough. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.
- Flat_Deep_Plan_N16.stl: Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model. Organic/tree supports from the build plate. Keep support off interior surfaces.
- Void_Edge_N19.stl: Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.
- Undulated_N06.stl: Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model. Organic/tree supports from the build plate. Keep support off interior surfaces.

## Plate 3 — gathering

Combined file: `plate-3-gathering.stl`. Individual files are in `plate-3-gathering/`. Achieved margin 80.7 mm (X) and 88.5 mm (Y). Gap 12 mm between bounding boxes.

| Row | Model | Center X | Center Y | Bed width | Bed depth | Height | Rotation X |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| front | Stepped_Amphitheater_N03.stl | 102.1 | 101.7 | 31.5 | 26.4 | 40.8 | 90 |
| back | Void_Field_N19.stl | 93.7 | 147.2 | 25.9 | 40.6 | 40.7 | 90 |
| back | Inserted_Horizontal_Plate_N47.stl | 131.1 | 153.5 | 24.9 | 28.1 | 32.3 | -90 |
| back | Contained_Room_Within_Volume_N04.stl | 165.4 | 158.1 | 19.7 | 18.9 | 35.7 | -90 |
| front | Linear_Edge_Gallery_N02.stl | 149.8 | 98.2 | 39.9 | 19.5 | 40.7 | 90 |

Rotation Y = 0° and rotation Z = 0° for every model. After rotating, Size Z must equal Height, Size X must equal Bed width, and Size Y must equal Bed depth.

- Stepped_Amphitheater_N03.stl: A skirt is enough. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.
- Void_Field_N19.stl: A skirt is enough. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.
- Inserted_Horizontal_Plate_N47.stl: Brim 5–8 mm. Organic/tree supports from the build plate. Keep support off interior surfaces.
- Contained_Room_Within_Volume_N04.stl: Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model. Organic/tree supports from the build plate. Keep support off interior surfaces.
- Linear_Edge_Gallery_N02.stl: Brim 8–10 mm. If the brim still lifts, use a raft rather than rotating the model. Organic supports on exterior overhangs only. Internal ceilings will not be reached from the bed; filling those voids with support will trap material.

## Models that need extra care

No mesh failed the watertight, manifold, shell, or winding checks. Do not repair, close, or thicken these models. The notes below are printing risks.

- **Vertical_Void_N24.stl** — downward faces steeper than 45°, excluding the bed contact: about 917 mm²; overhangs whose bed column is blocked: about 343 mm² — supports can be trapped in cavities; 2 sampled pockets look tightly enclosed
- **Terraced_N06.stl** — downward faces steeper than 45°, excluding the bed contact: about 618 mm²; overhangs whose bed column is blocked: about 292 mm² — supports can be trapped in cavities
- **Stepped_Amphitheater_N03.stl** — downward faces steeper than 45°, excluding the bed contact: about 582 mm²; overhangs whose bed column is blocked: about 353 mm² — supports can be trapped in cavities
- **Void_Field_N19.stl** — downward faces steeper than 45°, excluding the bed contact: about 754 mm²; overhangs whose bed column is blocked: about 325 mm² — supports can be trapped in cavities
- **Linear_Edge_Gallery_N02.stl** — downward faces steeper than 45°, excluding the bed contact: about 469 mm²; overhangs whose bed column is blocked: about 99 mm² — supports can be trapped in cavities; small bed contact: about 34 mm² across 5.1 mm — use a brim
