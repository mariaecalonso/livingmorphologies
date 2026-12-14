# Skill and research registry — 14 December 2026

Authoritative code is this integration branch, based on `origin/main` `0159117d`. The machine-readable registry remains `lib/computational-workflow.ts` (`living-morphologies-computational-workflow-v2`) and `lib/lab-contracts.ts`. This page names the files those registries already point at. It does not rename stages.

Designer selections and algorithmic catalogs stay distinct. The October Skill 2 chronology is `docs/reconciliation/skill2-october-chronology.md`. Do not replace the designer selection scores with the later catalog evaluation.

## Workflow

| Stage | Skill | Authority | Passed onward |
| --- | --- | --- | --- |
| Typology Analysis | Skill 0 / criteria | `lib/catalog.ts` | Locked criteria to Physarum Logic |
| Physarum Logic | Skill 1 | Published run plates and Skill 1 handoff | Optimization |
| Optimization | Skill 2 | Pareto catalogs under `data/semantic-catalogs` and `data/skill2` | Selected 2D outcomes |
| Selected 2D | Skill 2 checkpoint | Designer selections, source `chosen` or `session` | Vertical Propagation |
| Vertical Propagation | Skill 3 | `data/skill3/final-selection.json`, geometry `data/experiments/carved-mass-solidified` | Fifteen modules |
| Initial Cluster | Skill 6 | `data/skill6/compatibility.json` and the atlas. Compatibility is internal, not a stage. | Hybrid Cluster |
| Hybrid Cluster | Skill 4. Historical name: Hybrid Connection | Finished program clusters via `lib/skill5/finished-cluster-source.ts`. Production catalog is the Catalog tab. Legacy catalogs stay at `/lab/hybrid/legacy/catalog` and `/lab/hybrid/legacy/final-catalog`. | Client and placement |
| Client | Skill 5 | `skill5-client-compatibility-v1` | Ranking context |
| Site model, analysis, strategy, zoning | Skill 5 | `data/skill5/herald-site.json` through `lib/skill5/site-context-source.ts`. Verified analysis output is `data/skill5/site-inputs-v1.json`. | Selected network and designer zoning |
| Cluster Placement and Cluster Assembly Catalog | Skill 5 | `data/skill5/cluster-assemblies.json`. `selectedAssemblyId` is `A07`. | Architectural Interpretation |
| Architectural Interpretation | Skill 5 | Contract `skill5-interpretation-authority-v1`. Output geometry of the Current Integrated Architectural Model is not implemented. Readings are not that model. Limit is the Cluster Integration void outer shell. | Enclosure, when a complete model exists |
| Enclosure | Skill 5 | Primary sheet is `lib/enclosure/primary-enclosure.ts` (locked). Display polish is separate from a primary rebuild. | Final Enclosed Model is not implemented |
| Slicing | Skill 5 | `data/skill5/evaluated-slices.json`. Source kind stays `preview`. A07 is not the Final Enclosed Model. | Drawing |
| Drawing | Skill 5 | `data/skill5/drawings.json`. D01, D02, D04 are revision 6. D03 is revision 1, `missing-slice`. `sourceFinalModelRevisionId` is null. | Presentation exports |
| Rendering | Skill 5 | `public/rendering/catalogue.json` and `data/render`. Lab output contract is not implemented. | Website playback |

## Fifteen selected modules

Contract `skill3-final-selection-v1`. All fifteen are `Validated`. These ids are the designer handoff, including Stepped Amphitheater 374 and Linear Gallery 263, which are not members of the later 8 October Pareto population.

| Category | Archetype | Candidate | Continuation |
| --- | --- | --- | --- |
| lobby | vertical-void | 351 | N24 |
| lobby | compressed-sequential | 205 | N03 |
| lobby | continuous-hall | 237 | N15 |
| lobby | topographic-ground-field | 49 | N09 |
| lobby | linear-gallery | 263 | N19 |
| workspace | open-hall | 333 | N08 |
| workspace | terraced | 46 | N06 |
| workspace | flat-deep-plan | 83 | N16 |
| workspace | void-edge | 86 | N19 |
| workspace | undulated | 71 | N06 |
| gathering | stepped-amphitheater | 374 | N03 |
| gathering | void-field | 270 | N19 |
| gathering | inserted-horizontal-plate | 265 | N47 |
| gathering | contained-room-within-volume | 42 | N04 |
| gathering | linear-edge-gallery | 121 | N02 |

## Selected assembly

`data/skill5/cluster-assemblies.json` has `selectedAssemblyId` `A07`. Exhibition and print selection files also name A07. Exhibition approval is not a printing approval.

## Enclosure and the crawl experiment

The restored envelope handoff code is `lib/enclosure/envelope-handoff.ts`. It reads `data/envelope/handoff/`. That folder is not on this branch. The only committed mesh is on `experiment/crawl-capsules` (`c5b5bb25`). Its manifest is provisional and its checks fail. Do not treat that OBJ as the approved envelope.

Crawl corridors, centerline consolidation, and capsule preview stay on that experiment branch.

## Drawing and slicing consumers

Slicing and Drawing share the evaluated-slice catalogue. Drawing and Rendering share `lib/skill5/site-context-source.ts`. Do not copy a second Site Model into those labs.

## Website and export consumers

The website workflow reads the publication classes in `lib/publication-sources.ts`. Designer's Notes is a website section (`content/designers-notes/notes.source.json`). It is not a Lab authority and it is not a member of the Workflow PDF.

Export code is `scripts/export/`. Finished PDFs and PNGs stay outside Git, in `WORKFLOW_EXPORT_DIR`.

## Deployment files

A production trace includes the fifteen solidified meshes, their metric records, the matching `z0` pairs, and the semantic catalogs named by `next.config.ts`. Historical plates, filament caches, and unselected solidified meshes are excluded on purpose. Packed visualization assets are not a substitute for those JSON meshes. The optimized geometry reader is not integrated.

## Historical alternatives kept off this branch

October skill branches, the public-demo branch, Computer 3 recovery snapshots, the low-variation backup, the drawing-lab branch, and the crawl-capsule experiment. Their commits remain reachable. See the branch classification.
