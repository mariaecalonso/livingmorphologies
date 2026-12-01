import { readFileSync } from "node:fs";
import path from "node:path";
import { readActiveProgram, type InterpretationMethodology } from "@/lib/interpretation/active-program";
import { readVoidEvidence } from "@/lib/interpretation/composition-source";
import { readRoomLocations } from "@/lib/interpretation/room-locations";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { designerZoningForNetwork } from "@/lib/skill5/designer-zoning";
import { assemblyRevisionSignature } from "@/lib/skill5/downstream-pipeline";
import type { OccupancyIndexEntry, VoidShellStanding, ZoneOwnershipConflict } from "./contracts";
import { PipelineError } from "./contracts";
import { duplicateZoneIds, roomZonesMissingFromZoning, zoneOwnershipConflicts } from "./ownership";

export const PIPELINE_INPUTS_CONTRACT = "interpretation-pipeline-inputs-v1" as const;

export type PipelineInputs = {
  contract: typeof PIPELINE_INPUTS_CONTRACT;
  assemblyId: string;
  assemblyRevision: string;
  networkId: string;
  methodology: InterpretationMethodology;
  occupancy: OccupancyIndexEntry[];
  zones: { id: string; name: string; kind: string }[];
  roomZones: { roomId: string; zoneIds: string[] }[];
  voidStanding: VoidShellStanding;
  voidMessage: string;
  ownershipConflicts: ZoneOwnershipConflict[];
  duplicateZoneIds: string[];
  roomZonesMissingFromZoning: { roomId: string; zoneId: string }[];
};

export async function readPipelineInputs(): Promise<PipelineInputs> {
  const assembly = selectedClusterAssembly();
  if (!assembly) throw new PipelineError("no-assembly", "Architectural Interpretation has no Selected Assembly for Development.");
  const revision = assemblyRevisionSignature(assembly);
  if (!revision) throw new PipelineError("no-revision", "The selected assembly has no revision signature.");
  const methodology = readActiveProgram().methodology;
  const locations = readRoomLocations();
  if (locations.withheld || locations.assemblyId !== assembly.assemblyId) {
    throw new PipelineError("room-locations-withheld", locations.message ?? "Room locations are not available for this assembly.");
  }
  const zones = designerZoningForNetwork(assembly.selectedNetworkId).map((zone) => ({
    id: zone.id,
    name: zone.name,
    kind: zone.kind,
  }));
  const roomZones = locations.rooms.map((room) => ({ roomId: room.roomId, zoneIds: [...room.zoneIds] }));
  const voidEvidence = await readVoidEvidence(assembly);
  return {
    contract: PIPELINE_INPUTS_CONTRACT,
    assemblyId: assembly.assemblyId,
    assemblyRevision: revision,
    networkId: assembly.selectedNetworkId,
    methodology,
    occupancy: assembly.occupancy.map((record) => ({
      occupancyId: record.occupancyId,
      zoneId: record.zoneId,
      programId: record.programId,
      finishedClusterId: record.finishedClusterId,
    })),
    zones,
    roomZones,
    voidStanding: voidEvidence.state,
    voidMessage: voidEvidence.message,
    ownershipConflicts: zoneOwnershipConflicts(zones, roomZones),
    duplicateZoneIds: duplicateZoneIds(zones),
    roomZonesMissingFromZoning: roomZonesMissingFromZoning(zones, roomZones),
  };
}

export function readAtlasDocument(): unknown {
  const file = path.join(process.cwd(), "data", "interpretation", "decision-atlas.json");
  return JSON.parse(readFileSync(file, "utf8")) as unknown;
}
