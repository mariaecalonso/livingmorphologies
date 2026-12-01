# Circulation plan v1.1

Source floor: S2g. S2g is not carved. Proposed merges are listed and not applied.

## Assumptions

- Private Staff Lobby, Interdisciplinary Collaboration Hub, and Biological Research + Cultivation Lab are the three named rooms. None of the Atlas potential connections is approved.
- A zone is in the chunk when an S2g wall footprint cell between y = 0.5 and 7 ft falls inside its polygon. A zone is around the chunk when it does not, but it shares an Atlas potential connection with a room that has a zone in the chunk.
- Required connections are the Atlas potentialConnections in which at least one room has a zone in the chunk. That set already contains Private Staff Lobby to the Hub and Private Staff Lobby to the Biological Research Lab. Those two are main doors. Every other crossing is secondary.
- z18 and z19 are claimed by both Product Design and Prototyping. A cell in a shared zone counts for every room that lists it.
- An existing route is a 4-connected path on the F5a floor, clear of wall footprints from y = 0.5 to 7 ft, and at least 2 ft from a wall or a floor edge, so the clear width is at least 4 ft.
- Where no such route exists, the search may cross walls. An open step costs its 0.5 ft length. A step inside a wall costs that length plus the same length again as thickness crossed.
- The route is searched first inside a window 80 ft beyond the two rooms. It falls back to the whole floor only if that window does not connect.
- A door sits at the middle of each run of wall cells, flush with the slab at y = 0. The rounded top is a semicircle of radius half the width, and the stated height includes that arch.
- The carve cuts wall components only. The cutter starts at y = 0.05 so the boolean does not meet the floor plate. The 0.5 ft jamb blend is a fillet of that radius where each jamb meets the threshold.

## Zones in and around the chunk

| Zone | Name | Program | Relation |
|---|---|---|---|
| z3 | Lobby 1 | no assigned program | in |
| z4 | Lobby 2 | no assigned program | in |
| z5 | Workspace 1 | no assigned program | in |
| z6 | Lobby 3 | no assigned program | in |
| z7 | Workspace 2 | no assigned program | in |
| z8 | Gathering 1 | no assigned program | in |
| z10 | Lobby 6 | no assigned program | in |
| z11 | Workspace 3 | no assigned program | in |
| z12 | Lobby 7 | no assigned program | in |
| z16 | Workspace 7 | Biological Research + Cultivation Lab | in |
| z17 | Workspace 8 | Biological Research + Cultivation Lab | in |
| z18 | Workspace 9 | Product Design Studio, Prototyping + Digital Fabrication Lab | in |
| z19 | Workspace 10 | Product Design Studio, Prototyping + Digital Fabrication Lab | in |
| z29 | Lobby 8 | Public Lobby | around |
| z30 | Lobby 9 | Public Lobby | around |
| z31 | Lobby 10 | Public Lobby | around |
| z33 | Lobby 12 | Public Lobby | in |
| z20 | Gathering 2 | Public Exhibition Gallery | around |
| z24 | Gathering 6 | Indoor Public Gathering | in |
| z21 | Gathering 3 | Public Restaurant + Dining | around |
| z25 | Gathering 7 | Waterfront Gathering | in |
| z43 | Workspace 11 | Prototyping + Digital Fabrication Lab | in |
| z44 | Workspace 13 | Architecture Design Studio | in |
| z45 | Workspace 14 | Architecture Design Studio | in |
| z46 | Workspace 15 | Interdisciplinary Collaboration Hub | in |
| z47 | Workspace 16 | Prototyping + Digital Fabrication Lab | in |
| z13 | Lobby 4 | Private Staff Lobby | in |
| z15 | Lobby 6 | Private Staff Lobby | in |
| z27 | Gathering 9 | Public Exhibition Gallery | in |
| z26 | Gathering 8 | Public Exhibition Gallery | in |
| z28 | Gathering 10 | Public Exhibition Gallery | around |
| z14 | Gathering 5 | Interdisciplinary Collaboration Hub | in |
| z42 | Workspace 7 | Architecture Design Studio | in |
| z32 | Gathering 11 | Indoor Public Gathering | around |

## Routes

| Route | From | To | Status | Length ft | Wall thickness ft | Kind |
|---|---|---|---|---|---|---|
| R01 | Private Staff Lobby | Interdisciplinary Collaboration Hub | proposed | 77 | 0.5 | main |
| R02 | Private Staff Lobby | Biological Research + Cultivation Lab | proposed | 134 | 1 | main |
| R03 | Private Staff Lobby | Product Design Studio | proposed | 249 | 1 | secondary |
| R04 | Private Staff Lobby | Prototyping + Digital Fabrication Lab | proposed | 282.5 | 1.5 | secondary |
| R05 | Biological Research + Cultivation Lab | Architecture Design Studio | proposed | 150.5 | 1 | secondary |
| R06 | Biological Research + Cultivation Lab | Interdisciplinary Collaboration Hub | proposed | 100 | 0.5 | secondary |
| R07 | Architecture Design Studio | Product Design Studio | proposed | 171.5 | 0.5 | secondary |
| R08 | Architecture Design Studio | Prototyping + Digital Fabrication Lab | proposed | 230 | 1.5 | secondary |
| R09 | Architecture Design Studio | Interdisciplinary Collaboration Hub | proposed | 145.5 | 2 | secondary |
| R10 | Interdisciplinary Collaboration Hub | Product Design Studio | proposed | 172 | 1 | secondary |
| R11 | Interdisciplinary Collaboration Hub | Prototyping + Digital Fabrication Lab | proposed | 205.5 | 2 | secondary |
| R12 | Public Lobby | Indoor Public Gathering | existing | 95 | 0 | secondary |
| R13 | Public Lobby | Public Exhibition Gallery | existing | 208.5 | 0 | secondary |
| R14 | Public Lobby | Public Restaurant + Dining | existing | 184.5 | 0 | secondary |
| R15 | Public Lobby | Prototyping + Digital Fabrication Lab | proposed | 221.5 | 0 | secondary |
| R16 | Indoor Public Gathering | Public Restaurant + Dining | existing | 89.5 | 0 | secondary |
| R17 | Indoor Public Gathering | Public Exhibition Gallery | existing | 167.5 | 0 | secondary |
| R18 | Public Exhibition Gallery | Waterfront Gathering | existing | 52 | 0 | secondary |
| R19 | Public Exhibition Gallery | Public Restaurant + Dining | existing | 106 | 0 | secondary |
| R20 | Public Exhibition Gallery | Prototyping + Digital Fabrication Lab | proposed | 161 | 0.5 | secondary |
| R21 | Public Exhibition Gallery | Product Design Studio | proposed | 194.5 | 0 | secondary |
| R22 | Waterfront Gathering | Product Design Studio | proposed | 194 | 0 | secondary |
| R23 | Waterfront Gathering | Prototyping + Digital Fabrication Lab | proposed | 160.5 | 1 | secondary |

## Doors by link

### R01 · Private Staff Lobby → Interdisciplinary Collaboration Hub

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D01 | main | Lobby 4 · Private Staff Lobby | Workspace 15 · Interdisciplinary Collaboration Hub | 01 | -0.25, 0, -506.25 | approved |

### R02 · Private Staff Lobby → Biological Research + Cultivation Lab

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D02 | main | Lobby 4 · Private Staff Lobby | Workspace 7 · Biological Research + Cultivation Lab | 05 | 47.25, 0, -521.75 | approved |
| D03 | main | Lobby 4 · Private Staff Lobby | Workspace 8 · Biological Research + Cultivation Lab | 05 | 63.25, 0, -521.75 | approved |

### R03 · Private Staff Lobby → Product Design Studio

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D04 | secondary | Lobby 4 · Private Staff Lobby | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 01 | -0.25, 0, -506.25 | merged |
| D05 | secondary | Lobby 4 · Private Staff Lobby | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 01 | 39.75, 0, -471.75 | proposed |

### R04 · Private Staff Lobby → Prototyping + Digital Fabrication Lab

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D06 | secondary | Lobby 4 · Private Staff Lobby | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 01 | -0.25, 0, -506.25 | merged |
| D07 | secondary | Lobby 4 · Private Staff Lobby | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 01 | 39.75, 0, -471.75 | merged |
| D08 | secondary | Lobby 4 · Private Staff Lobby | Workspace 10 · Product Design Studio, Prototyping + Digital Fabrication Lab | 04 | 81.25, 0, -352.25 | proposed |

### R05 · Biological Research + Cultivation Lab → Architecture Design Studio

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D09 | secondary | Workspace 8 · Biological Research + Cultivation Lab | Workspace 7 · Architecture Design Studio | 05 | 154.75, 0, -494.75 | proposed |
| D10 | secondary | Workspace 8 · Biological Research + Cultivation Lab | Workspace 14 · Architecture Design Studio | 05 | 159.75, 0, -488.25 | proposed |

### R06 · Biological Research + Cultivation Lab → Interdisciplinary Collaboration Hub

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D11 | secondary | Workspace 8 · Biological Research + Cultivation Lab | Gathering 5 · Interdisciplinary Collaboration Hub | 05 | 82.25, 0, -511.25 | proposed |

### R07 · Architecture Design Studio → Product Design Studio

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D12 | secondary | Workspace 7 · Architecture Design Studio | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 02 | 137.75, 0, -405.25 | proposed |

### R08 · Architecture Design Studio → Prototyping + Digital Fabrication Lab

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D13 | secondary | Workspace 7 · Architecture Design Studio | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 02 | 137.75, 0, -405.25 | merged |
| D14 | secondary | Workspace 7 · Architecture Design Studio | Workspace 10 · Product Design Studio, Prototyping + Digital Fabrication Lab | 04 | 102.75, 0, -340.75 | proposed |
| D15 | secondary | Workspace 7 · Architecture Design Studio | Workspace 10 · Product Design Studio, Prototyping + Digital Fabrication Lab | 04 | 98.75, 0, -328.25 | proposed |

### R09 · Architecture Design Studio → Interdisciplinary Collaboration Hub

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D16 | secondary | Workspace 7 · Architecture Design Studio | Gathering 5 · Interdisciplinary Collaboration Hub | 05 | 136.25, 0, -472.75 | proposed |
| D17 | secondary | Workspace 7 · Architecture Design Studio | Gathering 5 · Interdisciplinary Collaboration Hub | 05 | 114.75, 0, -472.75 | proposed |

### R10 · Interdisciplinary Collaboration Hub → Product Design Studio

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D18 | secondary | Gathering 5 · Interdisciplinary Collaboration Hub | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 02 | 77.75, 0, -452.75 | proposed |
| D19 | secondary | Workspace 15 · Interdisciplinary Collaboration Hub | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 02 | 79.75, 0, -436.75 | proposed |

### R11 · Interdisciplinary Collaboration Hub → Prototyping + Digital Fabrication Lab

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D20 | secondary | Gathering 5 · Interdisciplinary Collaboration Hub | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 02 | 55.75, 0, -461 | proposed |
| D21 | secondary | Workspace 15 · Interdisciplinary Collaboration Hub | Workspace 9 · Product Design Studio, Prototyping + Digital Fabrication Lab | 02 | 57.25, 0, -449.75 | proposed |
| D22 | secondary | Workspace 15 · Interdisciplinary Collaboration Hub | Workspace 10 · Product Design Studio, Prototyping + Digital Fabrication Lab | 04 | 83.75, 0, -350.25 | merged |

### R20 · Public Exhibition Gallery → Prototyping + Digital Fabrication Lab

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D23 | secondary | Gathering 9 · Public Exhibition Gallery | Workspace 16 · Prototyping + Digital Fabrication Lab | 08 | 129.75, 0, -245.75 | proposed |

### R23 · Waterfront Gathering → Prototyping + Digital Fabrication Lab

| Id | Kind | From zone | To zone | Component | Position | Status |
|---|---|---|---|---|---|---|
| D24 | secondary | Gathering 7 · Waterfront Gathering | Workspace 16 · Prototyping + Digital Fabrication Lab | 08 | 142.25, 0, -265.25 | proposed |
| D25 | secondary | Gathering 7 · Waterfront Gathering | Workspace 16 · Prototyping + Digital Fabrication Lab | 08 | 133.25, 0, -271.25 | proposed |

## Proposed merges

Not applied. The door that remains is the larger kind.

| Keep | Absorb | Kind kept | Component | Span ft | Position |
|---|---|---|---|---|---|
| D01 | D04, D06 | main | 01 | 0 | -0.25, -506.25 |
| D05 | D07 | secondary | 01 | 0 | 39.75, -471.75 |
| D08 | D22 | secondary | 04 | 3.2 | 81.25, -352.25 |
| D12 | D13 | secondary | 02 | 0 | 137.75, -405.25 |

Plan image: circulation-plan.png
