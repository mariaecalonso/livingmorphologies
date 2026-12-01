# Architectural Interpretation integration

Contracts for A01 (Geometry Engine) and A02 (Decision Atlas). The pipeline does not generate geometry, write the Atlas, or verify the void shell.

Endpoint: `GET` and `POST` `/api/interpretation/pipeline`.

In-process registration: `installCapability` in `lib/interpretation/pipeline/registration.ts`. Contract id `interpretation-capability-registration-v1`.

## Capability registration (A01)

Register in the same Node process that serves the API. `POST` `register-capability` returns 405. A remote body cannot mark a category available.

```ts
installCapability({
  id: "engine.<name>",
  categories: ["DEVELOP" | "EXTEND" | "CONNECT" | "CARVE" | "GLAZE" | "PROTECT" | "PRESERVE"],
  scopes: ["room" | "group" | "building"],
  requires: ["verified-void-shell"],
  produces: "constraint" | "derived-copy" | "new-solid" | "opening" | "glazing",
  defaultForCategory: [],
  available: true,
  execute: (context) => result,
});
```

`available: true` without `execute` is rejected. `execute` receives an `OperationContext`:

| Field | Experiment | Production |
|---|---|---|
| `instruction`, `mode`, `voidStanding` | The filed instruction and the current shell standing | Same |
| `bases` | One entry per occupancy the instruction names. An endorsed working mesh wins, then an accepted production mesh, then the refined copy. | Accepted production mesh or the refined copy. Endorsed meshes are omitted. |
| `workingGeometry` | Every endorsed working element: modified solids (`occupancy:`), internal elements (`part:`), and glazing (`glazing:`). | Empty. |
| `geometry` | `interpretation-geometric-input-v1`. See below. | The same contract. Endorsed solids, endorsed elements, and endorsed constraints are omitted. |

Each `ResolvedBase` is `{ elementKey, revisionId, origin: "working" | "accepted" | "source", produces, occupancyIds, category, mesh }`. `mesh` is null for a constraint. Return `{ status: "produced" | "failed", mesh, parameters, message }`. `produced` with a null or empty mesh is stored as `failed`.

`derived-copy` (DEVELOP) replaces that solid's working occupancy key. `new-solid` (EXTEND, CONNECT) and `glazing` (GLAZE) add an element key and leave occupancy working keys in place. `opening` (CARVE) does the same with `part:`.

`requires: ["verified-void-shell"]` drops the capability from production selection while the shell is unverified. Experiment mode still selects it. The result stays unvalidated and cannot be accepted. Endorsement does not change that.

Current registry: `pipeline.constraint` is available for PROTECT and PRESERVE and writes no mesh. `engine.develop` serves DEVELOP. `engine.perimeter` remains the EXTEND id, and its registered execute refuses an exterior roof. `unavailable.CONNECT`, `unavailable.CARVE`, and `unavailable.GLAZE` are not selectable. `engine/opening-probes.ts` holds unregistered CARVE and GLAZE probes for A01. They read `GeometricInput` and are not installed. They do not write the provisional model, and they do not change production acceptance. A02 does not choose their locations. The carve on `occ-z15--1h` is a watertight local recess, and the glaze sheet on `occ-z15--3` follows a facing-region silhouette rather than a mesh opening. Both solids in that pair are closed.

## Scope

Contract `interpretation-scope-v1` in `lib/interpretation/pipeline/scope.ts`. Architectural Interpretation builds the inhabitable model inside the void outer shell. Enclosure owns the exterior skin, including exterior walls and the roof. Exterior roof records are stopped. No intention is approved by the scope.

| Category | Aim |
|---|---|
| PROTECT | Protected habitable volumes, circulation, and entrances stay open |
| PRESERVE | Refined walls, supports, and internal boundaries stay exact |
| DEVELOP | Morphological walls and supports meet the floor |
| EXTEND | Floor integration and internal reach. No exterior roof |
| CONNECT | Internal connections |
| CARVE | Entrances and openings |
| GLAZE | Internal glazing on an existing opening |

Spatial intentions, all unapproved until A02 records an approval: `enclosed-interior`, `open-courtyard`, `circulation`, `entrance`, `protected-habitable-volume`. They are authored on the Atlas as `building.spatialIntentions` and each room's `spatialIntentions`. `readSpatialIntentions` reads those records and forces `approved` false. `communicateSpatialIntentions` attaches the zoning domains. A zoning domain is not a measured habitable volume.

The three-room identification stays `data/interpretation/three-room-configuration.json`. The Hub still has no assigned cluster. Floor-to-wall work for that trial is a separate provisional revision and does not rewrite the shared floor.

## Enclosure handoff (A03)

Contract `interpretation-enclosure-handoff-v1` in `lib/interpretation/pipeline/enclosure-handoff.ts`. `fulfilled` is false. Enclosure does not read it. Enclosure's current gate is unchanged: a complete Current Integrated Architectural Model with a real `outputGeometryRef`.

A future handoff must carry inhabitable geometry inside the void outer shell, the five spatial intentions, measurable protected volumes, the floor, and the internal elements. It must not carry the exterior wall, the exterior roof, or the exterior skin.

The locked enclosure now on main is a separate test body: placed cluster solids and the habitable void, with the roof carried as up-facing faces of that same exterior. `interpretedBuildingReady()` is false, and `buildInterpretedBuildingSubstrate` returns null. Program zoning colors tiles as lobby, gathering, or workspace. It does not assign the three-room trial. That skin is not a geometric limit for interpretation while the substrate cache is absent. Do not rebuild it from this lab.

## Geometric input (A01 and A02)

`context.geometry`, contract `interpretation-geometric-input-v1`, assembled by `assembleGeometricInput`. It reads existing sources. It does not copy the void cache, the Atlas, the refined parts, or the zoning file.

| Field | Source | Experiment | Production |
|---|---|---|---|
| `solids` | `bases`, with `basis` `endorsed`, `accepted`, `refined`, or `missing` | Endorsed working mesh, then accepted mesh, then the refined copy | Accepted mesh, then the refined copy |
| `voidShell` | Stored `skill5-placement-network-void-v1` mesh via `readStoredVoidMesh` | Mesh attached. `standing` is the pipeline standing. `verified` is false while that standing is `pose-unverified`. | Same mesh and the same standing |
| `rooms` | Confirmed room locations, with `zoneEnvelope` polygons from designer zoning | Every confirmed room | Same |
| `readings`, `targets`, `relationships` | The current instruction. Readings resolve through `resolveSurfaceRegion` on the solid mesh. | Current instruction | Same |
| `approvedIntentions` | Atlas intentions whose stored approval revision still matches the Atlas body | Approved only | Same |
| `spatialIntentions` | Atlas `spatialIntentions` for the instruction's rooms, plus the building courtyard when the three-room trial is in scope. | Same, still unapproved | Same |
| `intentionConstraints` | `interpretation-constraint-communication-v1`. Zoning domains for those intentions. `habitable` stays false. | Same | Same |
| `enclosureConstraints` | `interpretation-three-room-enclosure-constraints-v1` when the three-room trial is in scope. Access is Enclosure Reference V1 openings from 0 to 8 ft. Protected air is the open volume at or above 8 ft. Internal boundaries stay the recorded room gaps. The roof is excluded. Circulation paths are not invented. | Same, still unapproved | Same |
| `constraints` | PROTECT and PRESERVE revisions, including their subjects. A zoning ring on a subject is not a habitable volume. | Endorsed constraints and accepted constraints | Accepted constraints |
| `constraintScope` | `interpretation-constraint-scope-v1` for the Private Staff Lobby only. `preservationMasks` are provisional support triangles from `interpretation-surface-region-resolver-v1`. Columns stay unlocated. `habitableCandidate` splits zoning cells into refined solid footprints and open air, then counts stored-void vertices in that air below 8 ft. The recorded 1,530 sf is not replaced. Zoning envelopes stay `provisional`. `violationsOf` tests a generated copy for support motion and air occupancy. Other rooms receive null. | Present when the instruction scope is `private-staff-lobby` | Same |
| `endorsedElements` | Endorsed `part:` and `glazing:` heads | Included | Empty |

`voidStanding` remains on the context for the production gate. The mesh is `geometry.voidShell`. A pose-unverified shell can be read and cannot be accepted.

## API actions (A02)

`GET` returns the lab workflow, assembly inputs, ownership conflicts, void verification, published capabilities, declared dependencies, and accepted context.

| POST `action` | Required fields | Result |
|---|---|---|
| `bind` | none | Indexes the 54 original A07 solids. Does not copy meshes. |
| `approve-intent` | `intent`, `actor` | First gate. Revision is the hash of the intention body. |
| `approve-scope` | `scope` (`group` or `building`), `scopeId`, `actor` | Required before a group or building instruction is ready. |
| `resolve-zone` | `zoneId`, `roomId`, `actor` | One named claimant. The pipeline does not pick an owner. |
| `file-intent` | `intent` | Compiles a ready or withheld instruction. |
| `declare-dependency` | `predecessorId`, `successorId`, `reason`, `actor` | Reason is an architectural sentence of at least 12 characters. |
| `run` | `instructionId`, `mode` (`experiment` or `production`) | Job record. Does not accept the result. |
| `decide` | `revisionId`, `decision` (`accept`, `reject`, or `endorse`), `actor` | `accept` and `reject` are the production gate. `endorse` records a working head and does not accept the mesh. Void standing is read again for `accept` and is not taken from the client. |
| `retract` | `elementKey`, `actor` | Drops that endorsed working head, restores the previous working head, and marks dependent experiments stale. |
| `undo` | `elementKey`, `actor` | Restores the previous accepted head. |

An intention is `id`, `name`, `category` (PROTECT, PRESERVE, DEVELOP, EXTEND, CONNECT, CARVE, GLAZE), `scope`, `scopeIds`, `zoneIds`, and `subjects`. Subjects may include many `sourceRegions`, `enclosureDomains`, `protectedVolumes`, and `openings`. `towardOccupancyIds` is optional. `capabilityId` names the operation when a category has more than one.

z18 (Workspace 9) and z19 (Workspace 10) are each one workspace in designer zoning. The room map assigns both to `product-design-studio` and `prototyping-fabrication-lab`. An instruction that uses either zone is withheld until `resolve-zone` names one of those rooms.

Overlapping write sets do not run in category order. Both stay `blocked` until `declare-dependency` names which instruction comes first. An experiment then stays `blocked` until that predecessor is endorsed or accepted. A production run stays `blocked` until that predecessor is accepted. An unendorsed provisional mesh does not unlock the successor.

## Accepted geometry context

`GET` field `context`, contract `interpretation-accepted-context-v1`.

| Field | Who reads it | Contents |
|---|---|---|
| `engineBases` | A01, production | Accepted occupancy heads. Endorsement does not write these. Today they are source revisions pointing at Skill 4 meshes. |
| `constraintsInForce` | A02 | Accepted PROTECT and PRESERVE records that are not stale. |
| `acceptedGeometry` | Both | Accepted production meshes. This list is empty until a production job is accepted. |
| `workingGeometry` | A02, experiment | Endorsed working heads: modified solids, new elements, and glazing. Not acceptance. |
| `excludedFromCurrent` | Both | Provisional, rejected, and experimental revisions, including endorsed ones. They are not the accepted building. |

A recommendation may read `workingGeometry` as the provisional building and must not treat it as `acceptedGeometry`. An experiment starts from an endorsed working mesh for that solid. With none, it starts from the Proposed Only refined copy. A missing refined part leaves the base mesh empty. Raw A07 is not substituted. A production run does not read endorsed working meshes. It starts from an accepted mesh, or from that same refined copy. A changed assembly revision marks revisions stale and clears working heads that point at them. Retracting or replacing an endorsed revision also marks the experiments built from it stale.

## Validation states

Job `validation`: `not-run`, `unvalidated`, `validated`.

Job `productionAcceptance`: `not-applicable`, `blocked`, `eligible`.

Issue severity: `record`, `mark-unvalidated`, `block-production`. Area benchmarks are `record` only. They do not accept or reject a mesh.

| Condition | Experiment | Production |
|---|---|---|
| Mode itself | `mark-unvalidated`. Cannot be accepted. | Eligible only when no blocking issue remains. |
| Void standing is not `verified` and the category is DEVELOP, EXTEND, CONNECT, CARVE, or GLAZE | Allowed to run if a capability is registered. Stays unvalidated. May be endorsed onto a working head. | `block-production`. Acceptance throws. |
| No mesh for a volume category | Not a success. | `geometry-missing`. Not a success. |
| Unresolved shared zone | `block-production` | `block-production` |

`productionAcceptanceAllowed` is true only for `mode: "production"`, `validated: true`, and `productionAcceptance: "eligible"`.

## Approval lifecycle

1. `approve-intent` for this intention revision. Group and building scopes also need `approve-scope`. Shared zones need `resolve-zone`.
2. `file-intent`. A withheld instruction does not run.
3. `declare-dependency` when write sets overlap.
4. `run`. PROTECT and PRESERVE can return a provisional constraint with `meshRef: null`. CONNECT, CARVE, and GLAZE return `unavailable` until A01 registers an execute function.
5. `decide`. `endorse` moves a provisional experiment onto `workingHeads` and leaves `heads` unchanged. `accept` requires a provisional production or constraint revision. Experimental execution is refused. Volume production is refused while the void shell is unverified. `reject` leaves both head maps unchanged.
6. `retract` restores the previous working head and marks dependent experiments stale.
7. `undo` supersedes an accepted revision, restores the previous accepted head, and marks experiments built from that acceptance stale.

Revision standings: `original`, `provisional`, `endorsed`, `rejected`, `accepted`, `superseded`. `endorsed` is not `accepted`.

## Provisional model

The Architectural Interpretation viewport’s Provisional mode reads `GET /api/interpretation/provisional-model`. Contract `interpretation-provisional-model-v1`. Original A07 and Refined A07 stay separate. An unendorsed experiment remains the copper preview and is not drawn as part of the cumulative model.

This is the cumulative provisional building. It is not the Current Integrated Architectural Model. `productionModel.fulfilled` is false and `outputGeometryRef` stays null. Enclosure does not read it.

## Interior scope and Enclosure handoff

`interpretation-scope-v1` keeps all seven operations and redirects them to floor integration, morphological walls, supports, internal boundaries, circulation, connections, entrances, openings, and internal glazing. Exterior roof generation is stopped. The verified three-room trial (Private Staff Lobby, Interdisciplinary Collaboration Hub, Biological Research Lab) continues under that scope. Its record stays unapproved. No cluster is relocated.

`interpretation-geometric-input-v1` carries the Atlas `spatialIntentions`: enclosed interior, open courtyard, circulation, entrances, and protected habitable volumes. Every one is unapproved. The staff entrance has no stored coordinate. Courtyard open sky stays a provisional reading. Circulation paths are not invented. `intentionConstraints` adds the zoning domains and does not treat them as measured habitable volumes.

`interpretation-enclosure-handoff-v1` names what the cumulative model must eventually provide: inhabitable geometry inside the void outer shell, those spatial intentions, protected volumes, the floor, and the internal elements. Exterior walls and the roof are excluded. `fulfilled` is false and `outputGeometryRef` is null. Enclosure's current gate is unchanged and this contract is not read by the Enclosure Lab.

Each element has `id`, `material`, revision fields, and base64 geometry. Coordinates on the document are site feet: X east, Y up, Z north. One `solid:{occupancyId}` is emitted. An unmodified solid is the Proposed Only smoothed part: `meshRef` is `refined:{occupancyId}`, `execution` is `refined`, and `revisionId` is null. `parentRevisionId` is the pipeline source revision for that occupancy when one exists. That source revision still names the raw Skill 4 mesh and is not the geometry. A stale or absent endorsement falls back to the smoothed part. A missing part is listed in `missingRefined` with null geometry. Raw posed meshes are not substituted. An endorsed occupancy mesh replaces that solid and the refined source is listed in `omittedSourceIds`. `part:` elements are `architectural-element`. `glazing:` elements are `glazing`. `shared-floor` copies the zoning-union plate Proposed Only displays (`displayedGroundPlate`). Its buffers are not rebuilt from cells. `meshRef` is `zoning-union:ground`. A missing plate is `missingFloor` with null geometry. The stored spaces draft is not rewritten. A pipeline store bound to another assembly revision contributes no working meshes.

Materials: `refined-cluster`, `modified-cluster`, `architectural-element`, `glazing`, `shared-floor`.

## Next milestone

An Atlas-initiated geometry job needs an approved volume intention, any declared dependencies, and an in-process A01 capability whose `execute` returns a triangle mesh. With the shell unverified, that job can be an experiment only. Production acceptance stays blocked. The pipeline will not skip that check.

## Void outer shell dependency

Read-only finding. Cluster Integration and Site Integration were not modified.

Cache: `data/skill5/.void-cache/098f48dc5827c19f42f836eccc256976d0cd0564.json`. Contract `skill5-placement-network-void-v1`. Header matches assembly A07, network `batch-mwwzqgz2-tip-pocket-22010011`, and `solidCount` 54. Standing from `readVoidEvidence` is `pose-unverified`. That reader has no `verified` branch. A count match returns `shown: false`.

The cache key is assembly id, network id, occupancy count, `NETWORK_LINE_OFFSET_FT`, `PLACEMENT_VOID_MORPHOLOGY_REACH_FT`, `PLACEMENT_VOID_HUG_GAP_FT` (2.5), `PLACEMENT_VOID_SOLID_CLEARANCE_CELLS`, and `shell-wall-v39`. It does not include poses. A pose change that keeps 54 solids reuses this file.

Header fields present: `contract`, `assemblyId`, `selectedNetworkId`, `solidCount`, `pocketCount`, `offsetFt`, `cell`, `shelter`, `minimumGap`, `voidCubicFeet`, `occupiedCubicFeet`, `voidComponents`, `minSolidGapFt`, `processing`, `elapsedMs`, `voidMesh`. Absent: occupancy ids, finished-cluster ids, and transforms.

A pose manifest is one record per placed solid: `occupancyId`, `zoneId`, `programId`, `finishedClusterId`, and the site pose (`x`, `y`, `z`, `rotationY`, plus `rotationX`, `rotationZ`, and `mirror` when set), equal to the selected assembly. Verification needs that manifest on the cache header, the same manifest inside the cache key, and a reader that returns `verified` only when it matches. Those three are missing.

Gap discrepancy, from the same header: `minimumGap` is 2.5 ft. `minSolidGapFt` is 0.32667625590085264 ft, about 0.33 ft. The measured clearance is below the stated minimum. This is a stored measurement, not a pose check, and it is not a reason to accept production geometry. Production acceptance of DEVELOP, EXTEND, CONNECT, CARVE, and GLAZE remains blocked until the shell standing is `verified`. Endorsed experiments stay unvalidated while that is true.
