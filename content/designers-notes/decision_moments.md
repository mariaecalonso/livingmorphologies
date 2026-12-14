# Design decisions



Each moment is a candidate pending student confirmation. Display text is a provisional summary of the project record. Student reasoning is unwritten. References stay in the record and are not shown on the website.



# 01 · Architectural Criteria

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapter 01

Workflow chapter: 01 Research + System Definition

Comparison: Typological References / Architectural Criteria

- Typological References: /demo/overview/typology-lobby.webp — Lobby (original workflow still)
- Typological References: /demo/overview/typology-workspace.webp — Workspace (original workflow still)
- Typological References: /demo/overview/typology-gathering.webp — Gathering (original workflow still)
- Architectural Criteria: /designers-notes/criteria-matrix.svg — Formal · Spatial · Atmospheric (reconstructed diagram, not an original screenshot)

Typology stills from the Workflow and the Formal, Spatial, and Atmospheric catalog. The Axel Springer precedent remains in Chapter 01. This is not a rejected criteria system.

## Display

Original approach: Architectural typologies provide a reference for understanding the spatial characteristics associated with different forms of occupation and collective activity.

Methodological decision: Formal, spatial, and atmospheric criteria establish a structured framework for defining fifteen architectural archetypes across Lobby, Workspace, and Gathering.

Architectural significance: The generative process begins with architectural intentions rather than arbitrary computational parameters. Differentiated spatial qualities inform the behavior of the system before geometry emerges.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- lib/catalog.ts
- b0263151
- docs/demo-workflow-chapters-01-03-audit.md

Commit b0263151 on 18 Sep 2026 wires the typology catalog. lib/catalog.ts locks Formal, Spatial, and Atmospheric across Lobby, Workspace, and Gathering. The 21 Nov 2026 workflow audit says the fifteen archetype names are not derived in the stored evidence. No earlier criteria plate was found.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 02 · Biological Intelligence

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapters 01–02

Workflow chapter: 01 Research + System Definition · 02 Generative Development

Comparison: Investigated Systems / Selected System

- Investigated Systems: /demo/chapters/system-ca.webp — Cellular Automata (original workflow still)
- Investigated Systems: /demo/chapters/system-wfc.webp — Wave Function Collapse (original workflow still)
- Selected System: /demo/chapters/system-stigmergy.webp — Stigmergy (original workflow still)

Three generative systems compared in Research + System Definition. Stigmergy is the system marked selected. Wave Function Collapse is compared here and is not a before state of Stigmergy.

## Display

Original approach: Cellular Automata, Wave Function Collapse, and Stigmergy were investigated as computational systems capable of generating differentiated configurations.

Methodological decision: Stigmergy was selected as the primary generative mechanism, with Physarum behavior informing a system of distributed exploration, reinforcement, adaptation, and collective organization.

Architectural significance: Morphological development becomes a consequence of interactions between agents and their environment rather than the direct imposition of a predetermined geometry. Wave Function Collapse is compared here and is not the selected generative system.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- lib/demo-workflow/chapter-facts.ts
- public/demo/chapters/system-wfc.webp
- 7493aff7
- docs/demo-workflow-chapters-01-03-audit.md

GENERATIVE_SYSTEMS stores Cellular Automata, Wave Function Collapse, and Stigmergy, and marks Stigmergy selected. Commit 7493aff7 on 20 Sep 2026 restores the Skill 1 implementation. The stored translation line says ratings become simulation parameters, descriptors stay names, and each archetype has an authored spatial recipe. The Wave Function Collapse plate is system-wfc.webp. It is not a chronological before image.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 03 · Architectural Evaluation

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapter 02

Workflow chapter: 02 Generative Development

Comparison: Generative Exploration / Multiobjective Evaluation

- Generative Exploration: /demo/overview/lab-run-vertical-void.webp — Vertical Void simulation (original workflow still)
- Multiobjective Evaluation: /designers-notes/evaluation-pareto.png — Pareto Space · Vertical Void (original workflow still)

A Vertical Void simulation still with the Workflow Optimization Pareto Space. Formal, Spatial, and Atmospheric axes. Nondominated points are cyan. Calibration counts remain in the record.

## Display

Original approach: The generative system produces multiple morphological configurations through variations in computational parameters and agent behavior.

Methodological decision: Multiobjective optimization introduces an architectural evaluation framework through which generated morphologies are assessed against formal, spatial, and atmospheric objectives.

Architectural significance: The methodology establishes a relationship between generative exploration and architectural relevance. Rather than pursuing morphological complexity alone, the system evaluates how emerging configurations correspond to differentiated spatial intentions.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- c0885e54
- f59211c1
- docs/skill2-calibration-report.md
- docs/skill2-post-calibration-refinement.md
- docs/skill2-final-evaluator-refinement.md
- docs/skill2-classifier-freeze-correction.md
- docs/skill2-semantic-search.md
- lib/skill2/evaluation-definitions.ts

Commits c0885e54 and f59211c1 on 21 Sep 2026 build and freeze the Skill 2 evaluation. Later reports on the same 300-run protocol record accept counts of 49, then 22, then 35, then 56. Occupation-support is retired from the Receptivity and Collaboration evaluators. docs/skill2-semantic-search.md describes four generations of 100 evaluations. The 21 Nov 2026 audit says the optimization introduction draws a generation mix the implementation does not use.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 04 · Designer Agency

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapters 02–03

Workflow chapter: 02 Generative Development · 03 Vertical Propagation

Comparison: Generated Alternatives / Designer Selection

- Generated Alternatives: /demo/skill2/previews/vertical-void/104.webp — Candidate 104 (original workflow still)
- Generated Alternatives: /demo/skill2/previews/vertical-void/108.webp — Candidate 108 (original workflow still)
- Generated Alternatives: /demo/skill2/previews/vertical-void/114.webp — Candidate 114 (original workflow still)
- Designer Selection: /demo/skill2/previews/vertical-void/351.webp — 2D candidate 351 (original workflow still)
- Designer Selection: /demo/overview/void-continuation-24.png — 3D continuation N24 (original workflow still)

Vertical Void as one of fifteen handoffs. Candidates 104, 108, and 114 are generated alternatives from the same archetype catalog. They are not recorded as rejected designs. No written reason for selecting 351 is stored.

## Display

Original approach: Computational generation and optimization produce multiple alternatives with different spatial characteristics and performance relationships.

Methodological decision: The final two-dimensional morphology for each archetype and its subsequent three-dimensional continuation are manually selected by the designer.

Architectural significance: Optimization informs architectural judgment without replacing it. Selection becomes an opportunity to interpret qualities and relationships that cannot be reduced to a singular computational score.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- data/skill2/pareto-catalog/selections.json
- data/skill3/final-selection.json
- lib/computational-workflow.ts
- docs/demo-workflow-chapters-01-03-audit.md

The workflow registry keeps designer selection as its own checkpoint. selections.json is the 2D handoff. final-selection.json describes fifteen designer-selected geometries. Vertical Void is candidate 351, continuation N24, status Validated. The 21 Nov 2026 audit states that a written reason for the choice is not in the handoff.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 05 · Spatial Compatibility

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapters 03 and 06

Workflow chapter: 03 Vertical Propagation · 06 Cluster Connection

Comparison: Individual Morphologies / Hybrid Assemblies

- Individual Morphologies: /demo/overview/module-12.webp — Void Field (original workflow still)
- Individual Morphologies: /demo/overview/module-13.webp — Inserted Horizontal Plate (original workflow still)
- Hybrid Assemblies: /demo/overview/hybrid-1.webp — S04 TEST12 006 (original workflow still)

Constituent modules of the Hybrid Connection example S04 TEST12 006: Void Field and Inserted Horizontal Plate, with the resulting assembly. Hybrid Connection is the method. Hybrid Cluster is the Lab interface. Graph and WFC on Vertical Propagation is the Initial Cluster search, not this hybrid.

## Display

Original approach: Individual archetypes develop into differentiated three-dimensional morphological configurations.

Methodological decision: Compatibility studies and hybrid connection introduce a methodology for evaluating relationships between morphologies and developing connective geometries between them.

Architectural significance: The architectural potential of each morphology extends beyond its individual spatial characteristics. Larger assemblies emerge through adjacency, orientation, compatibility, and the negotiation of spatial connections.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- 4cb6ae2e
- 7b9b4a45
- 7a7552cf
- c4e9d0c4
- lib/computational-workflow.ts
- lib/site-map.ts

On 18 Nov 2026, 4cb6ae2e publishes the clustering lab and 7b9b4a45 records that Skill 4 may adapt the graph plan and wave-function collapse while Skill 6 stays unchanged. Graph and WFC is a Vertical Propagation page for Initial Cluster. Hybrid Connection is the method; Hybrid Cluster is the Lab interface. On 22 Nov 2026, 7a7552cf opens the Hybrid Cluster process as its own stage. On 24 Nov 2026, c4e9d0c4 adds the Final Clusters catalog. Program Cluster 2.0 is archived. The direct mesh-fit of the cluster veil is withdrawn. No verified plate of that withdrawn fit was found. S04 TEST12 006 parents are Void Field and Inserted Horizontal Plate, selected connector H10.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 06 · Site Integration

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapters 04–05

Workflow chapter: 04 Design Context · 05 Site Strategy

Comparison: Autonomous Massing / Contextual Organization

- Autonomous Massing: /designers-notes/massing-m01.svg — Study M01 (reconstructed diagram, not an original screenshot)
- Contextual Organization: /demo/overview/site-plan.webp — Herald Plaza parcel (original workflow still)
- Contextual Organization: /designers-notes/zoning-simulation.png — Selected network and designer zoning (original workflow still)

M01 is reconstructed from the stored autonomous massing study. The right plates are the Workflow site plan and the Zoning Simulation with the selected circulation network and designer zoning.

## Display

Original approach: Initial autonomous massing studies investigate the organization of morphological configurations at the scale of an architectural assembly.

Methodological decision: Site analysis, circulation networks, programmatic requirements, and designer-directed zoning establish contextual conditions that inform the organization and placement of hybrid clusters.

Architectural significance: The methodology transitions from abstract morphological organization toward architecture embedded within environmental, urban, and programmatic relationships. Site conditions become active inputs in the development of the assembly.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- 14443f24
- 45180d74
- 4746c4a9
- b90de815
- a390837b
- 09592be7

10 Nov 2026, 14443f24 records the site integration massing workflow. 15 Nov 2026, 45180d74 saves the autonomous massing studies. 19 Nov 2026, 4746c4a9 publishes the site analysis measurements. 22 Nov 2026, b90de815 makes herald-arrival-v1 the path into zoning. 23 Nov 2026, a390837b adds zoning-driven cluster assembly. 25 Nov 2026, 09592be7 locks the tip-pocket network and the designer zoning.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 07 · Solid and Void

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapter 06

Workflow chapter: 06 Cluster Connection

Comparison: Cluster Volumes / Interstitial Void

- Cluster Volumes: /designers-notes/cluster-placement-plan.png — A07 plan (original workflow still)
- Cluster Volumes: /designers-notes/cluster-placement-view.png — A07 view (original workflow still)
- Interstitial Void: /designers-notes/habitable-void.png — Habitable void · A07 (original workflow still)

Accepted Cluster Placement of assembly A07 from Cluster Connection, with the habitable void read from that assembly. The placement plates are occupancy footprints on the site, not 3D cluster meshes. This is not the independent Network Constrained Void study.

## Display

Original approach: Hybrid clusters establish the primary morphological volumes and their spatial relationships within the site.

Methodological decision: The enclosed volumes of positioned clusters inform the representation of solid geometry, while network-constrained void generation investigates the interstitial spaces between these volumes.

Architectural significance: Void becomes an active architectural condition rather than a residual space between objects. The relationship between the solid morphological assemblies and their surrounding void contributes to the development of spatial continuity and architectural organization.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- 0e6362fe
- c4ee3f64
- d00ba438
- docs/skill5/network-constrained-void-study.md

On 26 Nov 2026, 0e6362fe saves assembly A07 with Cluster Placement, Void, and Integrated Massing. c4ee3f64 commits the Network Constrained Void study. d00ba438 keeps the Cluster Integration void inside the outer network shell. The study document says that route does not read A07, Site Strategy, or designer zoning, and that it stays off the Site Integration tabs. The comparison plates are captured from Cluster Connection Cluster Placement and Void and Enclosure for A07. The independent Network Constrained Void study is not shown. On 30 Nov 2026 the void graphics lock retires the dense nearly-solid fill.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.

# 08 · Architectural Occupation

Status: candidate. Pending student confirmation. Not an approved decision.

Phase: Chapters 07–08

Workflow chapter: 07 Architectural Interpretation · 08 Final Product

Comparison: Computational Assembly / Architectural Interpretation

- Computational Assembly: /designers-notes/cluster-placement-view.png — Assembly A07 (original workflow still)
- Architectural Interpretation: /designers-notes/interpretation-plan.svg — Provisional A07 plan (original workflow still)
- Architectural Interpretation: /designers-notes/interpretation-section.svg — Provisional A07 section (original workflow still)

Assembly A07 compared with Architectural Interpretation drawings drafted from the selected chunk. The drawings are a provisional A07 preview, not saved D01–D04. Occupation and enclosure layers on those sheets are empty. Presentation rendering R01 is not shown.

## Display

Original approach: Computational assembly establishes a complex spatial configuration informed by morphological relationships, programmatic organization, and site conditions.

Methodological decision: Architectural interpretation investigates how these configurations can be developed through habitable spaces, enclosure, floor geometry, circulation, slicing, and architectural drawings.

Architectural significance: The computational assembly becomes a framework for architectural interpretation rather than a finished architectural solution. The methodology establishes a transition between generative spatial organization and the requirements of human occupation.

Reasoning: Student text has not been written.

## Record

References and evidence are kept here and are not shown on the website.

- 21a91670
- 8416a2ab
- 5c379707
- data/interpretation/decision-atlas.json

On 22 Nov 2026, 21a91670 adds the Architectural Interpretation lab. On 24 Nov 2026, 8416a2ab presents it as a reading of the measured assembly. On 30 Nov 2026, 5c379707 publishes the working pipeline. decision-atlas.json has frameworkApproved true, interventionsApproved false, and approvedDecisions empty. Exterior walls and the roof belong to Enclosure, and exterior roof generation is stopped. Stored D01–D04 remain stale-preview with sourceFinalModelRevisionId null. The comparison drawings are drafted from /api/demo/interpretation-drawings for the selected A07 chunk, sourceKind preview, with occupied-interior no-verified-occupation and enclosure no-verified-enclosure. The live Workflow Drawings page did not settle within the first capture window because drafting takes more than a minute. Void and Enclosure final-result geometry is stored at public/designers-notes/void-enclosure-result.png and is not placed on the 08 plate. These records are provisional. They are not approved decisions.

Generated from content/designers-notes/notes.source.json. Edit the source, then regenerate.
