import { readFileSync } from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { enclosureReferenceDir, readEnclosureReferenceManifest } from "@/lib/interpretation/enclosure-reference";
import { readStoredVoidMesh } from "@/lib/interpretation/pipeline/void-report";
import { compileInstruction, intentFromAtlasRoom } from "@/lib/interpretation/pipeline/compile";
import { intentRevision, PipelineError } from "@/lib/interpretation/pipeline/contracts";
import { readAtlasDocument, readPipelineInputs } from "@/lib/interpretation/pipeline/inputs";
import { readEnclosureDemand } from "@/lib/interpretation/pipeline/geometric-input";
import { encodeMesh } from "@/lib/interpretation/mesh-codec";
import { loadStore } from "@/lib/interpretation/pipeline/store";
import { selectedClusterAssembly } from "@/lib/skill5/cluster-assemblies";
import { designerZoningForNetwork } from "@/lib/skill5/designer-zoning";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function packReference(positions: Float32Array, indices: Uint32Array) {
  const out = Buffer.alloc(8 + positions.byteLength + indices.byteLength);
  out.writeUInt32LE(positions.length / 3, 0);
  out.writeUInt32LE(indices.length, 4);
  Buffer.from(positions.buffer, positions.byteOffset, positions.byteLength).copy(out, 8);
  Buffer.from(indices.buffer, indices.byteOffset, indices.byteLength).copy(out, 8 + positions.byteLength);
  return out;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function ring(points: { x: number; z: number }[]) {
  if (points.length === 0) return [];
  const step = Math.max(1, Math.ceil(points.length / 72));
  const loop: [number, number][] = [];
  for (let index = 0; index < points.length; index += step) {
    const point = points[index];
    loop.push([Math.round(point.x * 10) / 10, Math.round(point.z * 10) / 10]);
  }
  return loop;
}

function measuredLine(value: unknown): string {
  const body = record(value);
  if (!body) return "No measured conditions are recorded for this room.";
  const zones = Array.isArray(body.zones) ? body.zones : [];
  const clusters = Array.isArray(body.clusters) ? body.clusters : [];
  const zoneText = zones.map((item) => {
    const zone = record(item);
    if (!zone) return "";
    const area = typeof zone.areaSf === "number" ? `${Math.round(zone.areaSf).toLocaleString("en-US")} sf` : "";
    return [text(zone.name), text(zone.id), area].filter(Boolean).join(" ");
  }).filter(Boolean).join(" · ");
  const read = clusters.filter((item) => record(item)?.roleReading === "read").length;
  return `${clusters.length} placed solids. ${read} carry a role reading. ${zoneText}`;
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const reference = url.searchParams.get("reference");
    if (reference === "primary" || reference === "secondary") {
      const record = readEnclosureReferenceManifest().meshes[reference];
      const bytes = readFileSync(path.join(enclosureReferenceDir(), record.file));
      return new NextResponse(new Uint8Array(bytes), {
        headers: { ...headers, "Content-Type": "application/octet-stream" },
      });
    }
    if (reference === "exterior") {
      const mesh = readEnclosureDemand("exterior");
      return NextResponse.json(encodeMesh(mesh.positions, mesh.indices), { headers });
    }
    if (reference === "void") {
      const stored = readStoredVoidMesh();
      if (!stored.mesh) return NextResponse.json({ error: stored.message }, { status: 404, headers });
      return new NextResponse(new Uint8Array(packReference(stored.mesh.positions, stored.mesh.indices)), {
        headers: { ...headers, "Content-Type": "application/octet-stream" },
      });
    }
    const mesh = url.searchParams.get("mesh");
    if (mesh) {
      if (!/^[a-f0-9]{40}$/.test(mesh)) return NextResponse.json({ error: "Unknown geometry revision." }, { status: 404, headers });
      const store = loadStore();
      const revision = store.document.revisions.find((item) => item.meshRef === mesh);
      if (!revision) return NextResponse.json({ error: "That revision has no stored mesh." }, { status: 404, headers });
      const { readFileSync } = await import("node:fs");
      const path = await import("node:path");
      const file = path.join(store.root, "meshes", `${mesh}.json`);
      return NextResponse.json(JSON.parse(readFileSync(file, "utf8")), { headers });
    }

    const document = record(readAtlasDocument());
    const rooms = Array.isArray(document?.rooms) ? document.rooms : [];
    const building = record(document?.building);
    const groups = Array.isArray(building?.recommendedGroups) ? building.recommendedGroups : [];
    const courtyard = record(building?.outdoorCourtyard);
    const assembly = selectedClusterAssembly();
    let inputs: Awaited<ReturnType<typeof readPipelineInputs>> | null = null;
    let store = loadStore();
    try {
      inputs = await readPipelineInputs();
    } catch (caught) {
      inputs = null;
      if (!(caught instanceof PipelineError)) throw caught;
    }

    const guides = rooms.map((item) => {
      const room = record(item);
      const roomId = text(room?.roomId);
      const need = record(room?.need);
      const measured = record(room?.measuredConditions);
      const measuredZones = Array.isArray(measured?.zones) ? measured.zones : [];
      const interventions = Array.isArray(room?.proposedInterventions) ? room.proposedInterventions : [];
      const zoneIds = [
        ...(Array.isArray(room?.zoneIds) ? room.zoneIds.filter((id): id is string => typeof id === "string") : []),
        ...measuredZones.map((item) => text(record(item)?.id)).filter(Boolean),
        ...(inputs?.roomZones.find((item) => item.roomId === roomId)?.zoneIds ?? []),
      ];
      return {
        roomId,
        name: text(room?.name),
        access: text(need?.access),
        spaces: text(need?.spaces),
        zoneIds: [...new Set(zoneIds)],
        criteria: Array.isArray(need?.criteria) ? need.criteria : [],
        measured: measuredLine(room?.measuredConditions),
        potential: text(room?.architecturalPotential),
        interventions: interventions.map((entry) => {
          const body = record(entry);
          const geometry = record(body?.geometry);
          let intent = null;
          let compiled = null;
          let revision = "";
          try {
            intent = intentFromAtlasRoom(roomId, entry, room);
            revision = intentRevision(intent);
            if (inputs) {
              const instruction = compileInstruction(intent, inputs, {
                intents: store.document.intents,
                zones: store.document.zones,
                scopes: store.document.scopes,
              });
              compiled = {
                id: instruction.id,
                status: instruction.status,
                withhold: instruction.withhold,
                scope: instruction.scope,
                scopeIds: instruction.scopeIds,
              };
            }
          } catch (caught) {
            compiled = {
              id: "",
              status: "withheld",
              withhold: [{ code: "intent-shape", message: caught instanceof Error ? caught.message : "The intention could not be compiled." }],
              scope: "room",
              scopeIds: [roomId],
            };
          }
          const regions = Array.isArray(geometry?.sourceRegions) ? geometry.sourceRegions.flatMap((region) => {
            const source = record(region);
            if (!source || typeof source.occupancyId !== "string") return [];
            return [{ occupancyId: source.occupancyId, regionId: typeof source.regionId === "string" ? source.regionId : null }];
          }) : [];
          return {
            id: text(body?.id),
            category: text(body?.category),
            name: text(body?.name),
            atlasApproved: body?.approved === true,
            intent,
            intentRevision: revision,
            compiled,
            regions,
            zoneIds: intent?.zoneIds ?? [],
            towardOccupancyIds: intent?.subjects.towardOccupancyIds ?? [],
          };
        }),
      };
    });

    const zones = assembly ? designerZoningForNetwork(assembly.selectedNetworkId).map((zone) => ({
      id: zone.id,
      name: zone.name,
      kind: zone.kind,
      baseFt: zone.baseFt,
      heightFt: zone.heightFt,
      ring: ring(zone.points),
    })) : [];

    return NextResponse.json({
      contract: "interpretation-decision-atlas-v1",
      assemblyId: text(document?.assemblyId),
      frameworkApproved: document?.frameworkApproved === true,
      interventionsApproved: document?.interventionsApproved === true,
      pipelineReady: inputs !== null,
      voidStanding: inputs?.voidStanding ?? null,
      voidMessage: inputs?.voidMessage ?? "The pipeline inputs could not be read.",
      ownershipConflicts: inputs?.ownershipConflicts ?? [],
      openSkyZoneIds: Array.isArray(courtyard?.zoneIds) ? courtyard.zoneIds.filter((id): id is string => typeof id === "string") : [],
      sharedFloor: record(building?.sharedFloor),
      groups: groups.map((item) => {
        const group = record(item);
        return {
          id: text(group?.id),
          name: text(group?.name),
          approved: group?.approved === true,
          members: Array.isArray(group?.members) ? group.members.filter((id): id is string => typeof id === "string") : [],
          basis: text(group?.basis),
          coordination: text(group?.coordination),
        };
      }),
      rooms: guides,
      zones,
      occupancy: (assembly?.occupancy ?? []).map((item) => ({
        occupancyId: item.occupancyId,
        zoneId: item.zoneId,
        programId: item.programId,
        finishedClusterId: item.finishedClusterId,
        transform: item.transform,
      })),
    }, { headers });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The Atlas could not be read.";
    return NextResponse.json({ error: message }, { status: 500, headers });
  }
}
