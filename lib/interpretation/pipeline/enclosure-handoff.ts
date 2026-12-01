/**
 * What Architectural Interpretation must eventually hand to Enclosure.
 * Enclosure does not read this document. Its current gate remains a complete
 * Current Integrated Architectural Model. This file does not modify that gate.
 */
import { SPATIAL_INTENTION_KINDS, type SpatialIntentionKind } from "./scope";

export const ENCLOSURE_HANDOFF_CONTRACT = "interpretation-enclosure-handoff-v1" as const;

export type EnclosureHandoffRequirement = {
  id: string;
  providedBy: "interpretation";
  required: true;
  fulfilled: false;
};

export type EnclosureHandoff = {
  contract: typeof ENCLOSURE_HANDOFF_CONTRACT;
  fulfilled: false;
  limit: "Cluster Integration void outer shell";
  interpretationOwns: "Inhabitable architectural model inside that shell";
  enclosureOwns: "Exterior skin, including exterior walls and the roof";
  geometry: EnclosureHandoffRequirement;
  spatialIntentions: EnclosureHandoffRequirement & { kinds: readonly SpatialIntentionKind[] };
  protectedVolumes: EnclosureHandoffRequirement;
  floor: EnclosureHandoffRequirement;
  internalElements: EnclosureHandoffRequirement;
  excluded: ["exterior-wall", "exterior-roof", "exterior-skin"];
  observedEnclosure: {
    provider: "test-placed-clusters-and-habitable-void";
    interpretedBuildingReady: false;
    substrateCache: "absent";
    roof: "Same exterior sheet. A face begins to count as roof when its normal Y exceeds 0.4 and is fully roof at 0.78. Enclosure compresses openness there. Interpretation does not generate that sheet.";
    morphology: "Placed finished-cluster meshes, not the refined interpretation copies.";
    programZoning: "Tile kinds lobby, gathering, and workspace. The named client rooms, including the three-room trial, stay unassigned.";
    usableLimit: "None yet. The void outer shell remains the interpretation limit. The stored pocket list is not a closed boundary.";
  };
  production: {
    name: "Current Integrated Architectural Model";
    outputGeometryRef: null;
    reason: "A provisional model and this handoff description do not satisfy Enclosure's current gate. interpretedBuildingReady stays false while outputGeometryRef is null, and buildInterpretedBuildingSubstrate still returns null.";
  };
};

export function enclosureHandoff(): EnclosureHandoff {
  const pending = (id: string): EnclosureHandoffRequirement => ({
    id,
    providedBy: "interpretation",
    required: true,
    fulfilled: false,
  });
  return {
    contract: ENCLOSURE_HANDOFF_CONTRACT,
    fulfilled: false,
    limit: "Cluster Integration void outer shell",
    interpretationOwns: "Inhabitable architectural model inside that shell",
    enclosureOwns: "Exterior skin, including exterior walls and the roof",
    geometry: pending("inhabitable-geometry"),
    spatialIntentions: { ...pending("spatial-intentions"), kinds: SPATIAL_INTENTION_KINDS },
    protectedVolumes: pending("protected-habitable-volumes"),
    floor: pending("floor"),
    internalElements: pending("walls-supports-boundaries-circulation-connections-entrances-openings-internal-glazing"),
    excluded: ["exterior-wall", "exterior-roof", "exterior-skin"],
    observedEnclosure: {
      provider: "test-placed-clusters-and-habitable-void",
      interpretedBuildingReady: false,
      substrateCache: "absent",
      roof: "Same exterior sheet. A face begins to count as roof when its normal Y exceeds 0.4 and is fully roof at 0.78. Enclosure compresses openness there. Interpretation does not generate that sheet.",
      morphology: "Placed finished-cluster meshes, not the refined interpretation copies.",
      programZoning: "Tile kinds lobby, gathering, and workspace. The named client rooms, including the three-room trial, stay unassigned.",
      usableLimit: "None yet. The void outer shell remains the interpretation limit. The stored pocket list is not a closed boundary.",
    },
    production: {
      name: "Current Integrated Architectural Model",
      outputGeometryRef: null,
      reason: "A provisional model and this handoff description do not satisfy Enclosure's current gate. interpretedBuildingReady stays false while outputGeometryRef is null, and buildInterpretedBuildingSubstrate still returns null.",
    },
  };
}
