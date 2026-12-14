# Living Morphologies

Living Morphologies is a proposed building for ecoLogicStudio: a bio-computational design hub at One Herald Plaza, Miami, on the bay. The project starts from architectural precedents, grows abstract forms with a slime-mold simulation called Physarum, turns those forms into solid modules, joins the modules into clusters, and sets the clusters on the real site. Later stages try to read that composition as rooms, floors, and an enclosing skin. A website presents the work. The lab is where the stages are run.

Two records of the site must stay separate. The studio brief describes a planning site of about 330 by 820 feet and about 270,600 square feet, with daytime occupancy assumed at 400–500 people and evening gathering at about 800. Those figures are planning assumptions, not the studio’s actual staff. The drawn site model is the county parcel at 1 Herald Plaza (folio 0132310750010), about 331 by 830 feet, with a lot area of 246,390 square feet and a ring area of 254,251 square feet. East is toward the bay. North is up. Distances are in feet. The model origin is the average of the parcel corners, not a surveyed monument.

The stage bar on screen is not the order of the work. Below, the stages follow how one result feeds the next. A designer decision is a choice a person made and stored. A computed step is a procedure that produced geometry or measurements from those choices.

## Stages

**1. Typology analysis.** In: nothing computed; this is the start. Out: three typologies — Lobby, Workspace, and Gathering — and five archetypes in each, fifteen in all. Each archetype has Formal, Spatial, and Atmospheric criteria rated Low, Medium, or High, plus a short descriptor. Designer: the ratings and the words. Computed: nothing. Held in the project catalog. Lobby archetypes are Vertical Void, Compressed Sequential, Continuous Hall, Topographic Ground Field, and Linear Gallery. Workspace: Open Hall, Terraced, Flat Deep Plan, Void Edge, Undulated. Gathering: Stepped Amphitheater, Void Field, Inserted Horizontal Plate, Contained Room Within Volume, Linear Edge Gallery.

**2. Physarum Logic.** In: one archetype’s ratings and descriptors. Out: a rule set that turns those ratings into how a field of agents senses, moves, deposits trails, and avoids or seeks places, plus published run plates. Designer: the criteria, already fixed. Computed: the translation into behavior. The network is a generator of spatial character, not the building.

**3. Optimization.** In: those rule sets. Out: many two-dimensional plan candidates, scored on formal, spatial, and atmospheric objectives, kept as a spread of tradeoffs rather than one combined score, across four generations. Designer: the objectives and the decision to run the search. Computed: the candidates and the ranking. Plates live with the Skill 2 catalog.

**4. Selected two-dimensional candidates.** In: the optimized field. Out: one chosen plan per archetype. Designer: the pick. Computed: the scores stored beside the pick. Held in `data/skill2/pareto-catalog/selections.json`.

**5. Vertical propagation.** In: each chosen plan and its descriptors. Out: vertical continuations. The process grows many branches, keeps samples, stacks them, and solidifies a mass. Designer: none inside the growth. Computed: the continuations and the solid meshes.

**6. Selected three-dimensional geometries.** In: those solids. Out: fifteen validated modules, one per archetype, each named by archetype, candidate, and continuation. Designer: the hand selection, then stored geometric checks. Computed: the checks, not the choice. Held in `data/skill3/final-selection.json`, with meshes under the carved-mass solid store.

**7. Initial Cluster.** In: the fifteen modules. Out: studies of how modules can sit together: which faces can meet, at what pose, and trial assemblies. Designer: which studies to keep looking at. Computed: compatibility, poses, and the search engines. This lab catalog is exploratory. It is not what gets placed on the site. Caches live under `data/skill6/`, including compatibility and an atlas of pair poses.

**8. Hybrid Cluster.** In: the fifteen modules and those face poses. Out: a way to join two parent modules through a connector so the joint is one continuous form. A small set of connector intensities is used in production; a wider field remains for research and for hand trials. Designer: which parents and faces to try in the lab. Computed: the connector and the integrated assembly. The on-screen Hybrid catalog is exploratory and is not the input to the finished clusters. Older notes still call this Hybrid Connection.

**9. Finished program clusters.** In: the hybrid joining method, the face poses, and the client’s three program kinds. Out: 161 validated clusters, 23 in each of seven pairings (workspace with workspace, lobby with workspace, gathering with gathering, mixed, lobby with lobby, lobby with gathering, workspace with gathering). A cluster is several of the fifteen modules seated in a tree, then joined. A second copy of one archetype is allowed; a third is not. The root stays upright except for quarter-turns. Designer: accepted a near-duplicate pair rather than deleting it, and accepted that early clusters were saved while the diversity rule was still changing. Those early meshes were not rebuilt. Computed: seating, connectors, and the measured growth character. Geometry is in `data/skill4/final-clusters/` and `data/skill4/final-clusters-pairs/`, with the method note `data/skill4/final-clusters-method.md`. An older client-ranked catalog remains in `data/skill4/finished-programs/` and `data/skill4/finished/`. New placement uses the 161. Older saved placements can still resolve through the earlier catalog.

**10. Client.** In: the public record of ecoLogicStudio and a November 2026 brief. Out: identity, work-and-leisure program, and architectural DNA. The client is ecoLogicStudio, founded in London in 2005. The proposed building is their Miami hub. Designer: the architectural reading of the practice and the program. Computed: nothing about the brief itself. Client data does rank which finished clusters suit a zone. It does not change the modules, the face pairing, the site studies, or the zoning drawing. Held in `data/skill5/client-activities.json`, `data/skill5/architectural-dna.json`, and `data/skill5/workplace-brief.json`.

**11. Site model.** In: parcel geometry, surrounding buildings, coastline, and roads, retrieved 20 October 2026. Out: the shared site used by analysis, strategy, placement, drawing, and rendering. Designer: what to include and how to frame it. Computed: the coordinate frame. Held in `data/skill5/herald-site.json`. Wind hours, sidewalks, land use, and sun-study towers sit beside it as source files.

**12. Site analysis.** In: that site model. Out: evidence for sun, wind, views, walking, and urban context. Designer: which studies to trust and which filters to leave out. Computed: the measurements. The live browser bundle is only a working cache.

**13. Verified analysis conclusions.** In: those five studies. Out: a durable record dated 8 November 2026. These are measurements, not attractors, not program locations, and not growth rules. Sunlight hours, decibels, pedestrian counts, and code compliance were never in the studies and are not invented. Held in `data/skill5/site-inputs-v1.json`.

**14. Site strategy.** In: the site model, the verified conclusions, and fixed strategy rules. Out: many grown path networks: arrivals, branches, and pockets. Generation is not selection. The archive of iterations is `data/skill5/herald-arrival-v1.json`.

**15. Selected site network.** In: that archive. Out: one network kept for zoning, id `batch-mwwzqgz2-tip-pocket-22010011`, iteration 160, seed 22010011. Designer: the “use for zoning” choice. Computed: the network itself. The same file stores the choice as `massingNetworkId`.

**16. Designer zoning.** In: that network, as a drawing guide. Out: plan polygons labeled Lobby, Workspace, or Gathering, each with a base and a height in feet. Lobby is for entrances and arrival, Gathering for waterfront rooms and path crossings, Workspace for quieter and city-side branches. The note on each kind is to place it by hand. A polygon can also be tied to a pocket the network already found; the pocket outline itself is not redrawn. Designer: every outline, name, and kind. Computed: area and center, and the pocket detection that some zones may cite. Held in `data/skill5/designer-zoning.json`. The saved plan has on the order of forty regions. Names repeat (several “Lobby 2” entries); the zone id is what is unique.

**17. Cluster placement.** In: the site, the selected network, the zoning, the finished clusters, and client ranking. Out: occupancy — which cluster sits in which zone, and its position and turn. A zone may hold several clusters, including repeats. Automatic packing can propose seats; it writes the same kind of record and then stops. Designer: which cluster, which zone, and whether to keep a suggestion. Computed: ranking and the optional pack. This is working state, not yet the building sent onward.

**18. Void.** In: the clusters of the selected assembly and the ground between them. Out: a soft habitable volume around and under the clusters, used as an outer limit for later interpretation and as a guide for the enclosure. It is a suggestion of spread, not a skin the enclosure must copy. Designer: clearance and the decision to keep this look. Computed: the volume. A stored mesh is `data/skill5/.enclosure-cache/habitable-void-mesh-v1.json`. A separate network-void page is an experiment on fixed test poses. It does not read the selected assembly and is not a live stage.

**19. Integrated massing.** In: the selected assembly. Out: a view of that assembly. Nothing new is generated on this sheet.

**20. Cluster assembly catalog and the selected assembly.** In: saved placements. Out: many named assemblies (A01 onward) in `data/skill5/cluster-assemblies.json`. Only “send for development” picks the one that later stages may use. That choice is `selectedAssemblyId`. Today it is **A07**, saved 26 November 2026: 54 clusters across 33 zones (10 workspace, 11 lobby, 12 gathering). Designer: which assembly to send. Computed: nothing about the choice. Preview does not change the selection. Older tile-by-tile configurations in `data/skill5/configurations.json` are history. They must not overwrite this choice.

**21. Room map.** In: A07’s zones. Out: twelve confirmed rooms, plus an outdoor courtyard, each claiming one or more zone ids. Rooms are program names. They are not the clusters and not the zone polygons. The file is `data/interpretation/room-locations.json` (28 November 2026). Designer: which zones belong to which room. Computed: nothing. The rooms are Public Lobby, Private Staff Lobby, Architecture Design Studio, Product Design Studio, Prototyping and Fabrication Lab, Biological Research Lab, Interdisciplinary Collaboration Hub, Public Exhibition Gallery, Indoor Public Gathering, Waterfront Gathering, Public Restaurant, and Secondary Public Lobby. The courtyard claims five lobby zones. Product Design and the fabrication lab both claim Workspace 9 and Workspace 10 (z18 and z19). Those two zones hold no cluster. Until a person names a single owner, work that needs them is held back. Lobby 17 (z38) is in the courtyard list and is not inside any of the twelve rooms. Square-foot ranges in the program are benchmarks. They do not trim or reject geometry.

**22. Circulation sketch.** In: a red sketch on the plan. Out: 28 paths and 6 recorded doors, scaled from the drawing (about 0.52 feet per pixel). Entrances are recorded and not cut into the meshes. An earlier zone-pair plan is archived. Designer: the sketch. Computed: the trace. `data/interpretation/circulation-plan.md` and `circulation-paths.json`.

**23. Architectural interpretation.** In: A07, the room map, the void as a limit, and written decisions about floors, pockets, openings, and how expressive rooms differ from working rooms. Out, in the official contract: one Current Integrated Architectural Model. That output is not filled in. `data/skill5/downstream-pipeline.json` still has no interpretation geometry reference. What does exist is a long provisional campaign: smoothed cluster parts, a frozen studio-block mesh (30 clusters), separate published chunks for the gallery and waterfront zones, three public-lobby groups, zone z38, and one leftover lobby cluster, plus trial floors. A combined building mesh was assembled and is not a closed solid. The final single building file was never written. The void’s standing in the decision atlas is still missing, so production acceptance of new interpretation solids is blocked. Designer: the room rules, what to freeze, and which trials to keep. Computed: the wall, floor, flare, and join passes. Notes and meshes are under `data/interpretation/`, especially `AUDIT.md` (measured 6 December 2026) and `final/`.

**24. Enclosure.** In, by contract: a finished integrated model. That gate is not met, so there is no official Final Enclosed Model. Separately, a primary enclosure was grown on the outside of the clusters, using the void only as a loose outer guide, then locked: one porous membrane, later read as a solid thickness, with rounded members. It must not be regenerated to change its look. A reference copy sits in `data/interpretation/enclosure-reference/v1/`. Designer: the organism idea and the lock. Computed: the growth. Exterior walls and the roof belong to this stage. Interpretation keeps the inside.

**25. Slicing.** In, by contract: the final enclosed model. In practice: preview cuts through A07, not through that model. Out: a slice catalog, `data/skill5/evaluated-slices.json`, including a gallery section, a floor plan, and a section. Designer: where to cut and what to name. Computed: the rings. The method is frozen. These slices are not the final building.

**26. Drawing.** In: a saved slice plus the site model. Out: drawings D01 and onward in `data/skill5/drawings.json`. They cite the A07 preview and are marked stale relative to a final model that does not exist. Designer: which slice becomes a sheet. Computed: the sheet from the stored cut. Drawing does not recut.

**27. Rendering.** In: the final enclosed model and the site. Out: nothing stored. The lab exists. The pipeline record is empty.

**Beside the pipeline.** The website presents typology, the client, results, and the site. A Physarum film sits between chapters and is not a stage. Presentation Diagrams is a display surface only. Filament is an ink control inside an archetype, not a stage. An older Program Cluster 2.0 path (tile compatibility, a different placement, morphology review, differentiation) is archived. Cinematic intro and an earlier growth stage are off the bar. Historical hybrid catalogs remain reachable and are not production input.

## How zoning relates to the clusters

The selected path network is a computed sketch of arrival and movement. Zoning is drawn on top of it by hand, in the same three kinds as the original typologies. Placement then drops finished clusters into those polygons. One zone is a region of a kind. One cluster is a physical group of modules sitting in a region. A07 uses 33 of the drawn zones and 54 clusters, so some zones hold more than one cluster.

Rooms come later, and only as a naming layer. A room is one or more zones given a program name from the client brief. Clusters inherit a room only when their zone was claimed. They are not designed as rooms. The double claim on z18 and z19, and the courtyard zones that sit outside the twelve rooms, are unresolved on purpose: the map records the conflict instead of inventing an owner.

## What is still its own data

Still stored as their own results, not only inside a later file: the fifteen archetype criteria; the Physarum runs; the two-dimensional selections; the fifteen modules; Skill 6 compatibility and poses; the 161 clusters and the older finished-program catalog; the site model and the analysis sources; the verified analysis file; the strategy archive and the chosen network id; the zoning polygons; every saved assembly, including A07; the void mesh; the room map; the circulation paths; the interpretation trials, the frozen studio block, and the chunk meshes; the locked enclosure meshes; the slice catalog; the drawings.

Folded forward, and not a separate official product: agent trails inside a Physarum run, once a plate is published; individual optimization candidates that were not selected; vertical branches that were not selected; exploratory hybrid and initial-cluster studies that never entered the 161; strategy networks that were not chosen for zoning; assemblies other than A07, which remain on file but are not the development source; pocket faces once a zone has absorbed them.

Missing as official results: the Current Integrated Architectural Model, the Final Enclosed Model, and any render.

## Where it stands

The chain is firm through A07: fifteen modules, 161 clusters, one site network, a hand-drawn zoning plan, 54 placed clusters, a void, and a locked enclosure grown beside that assembly. Interpretation has a large body of provisional rooms and floors, measured and audited, and does not yet have an accepted whole building. Slicing and drawing show the assembly, and they say so. Rendering has not started. The contract file is the authority for what counts as current. The meshes under `data/interpretation/final/` are the work in progress.

## What I could not determine

- Which zoning polygons were drawn freehand and which were assigned from a detected network pocket. The file can record that, and this pass did not inspect every region.
- Why this particular strategy network was the one kept, beyond the fact that it was marked for zoning.
- How much each two-dimensional and three-dimensional pick followed the stored scores, and how much was visual preference.
- A complete zone-by-zone count of the 54 clusters. The audit lists clusters and rooms; it does not summarize every zone’s occupancy in one place.
- The design intent behind leaving z18 and z19 in two rooms with no cluster, beyond the rule that a person must name one owner.
- Whether every door and path in the circulation file matches a decision the designer still stands by, or only the traced sketch.
- Whether the locked primary enclosure and the interpretation enclosure-reference copy are the same body or two saves of related runs.
- Which parts of the parcel model were taken unchanged from public GIS and which were modeled in the lab. The file names its sources; this pass did not compare them line by line.
- Whether any render tests exist outside the empty rendering record.
