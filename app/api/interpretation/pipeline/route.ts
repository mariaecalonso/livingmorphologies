import { NextResponse } from "next/server";
import type { ArchitecturalIntent, ExecutionMode, PipelineScope } from "@/lib/interpretation/pipeline/contracts";
import { emptySubjects, isInterventionCategory, PipelineError } from "@/lib/interpretation/pipeline/contracts";
import { acceptedContext } from "@/lib/interpretation/pipeline/context";
import { readPipelineInputs } from "@/lib/interpretation/pipeline/inputs";
import {
  approveScope,
  bindInputs,
  decideGeometry,
  declareDependency,
  fileInstruction,
  recordIntentApproval,
  recordOriginals,
  resolveZoneOwner,
  runJob,
  undoAcceptance,
} from "@/lib/interpretation/pipeline/lifecycle";
import { intentRevision } from "@/lib/interpretation/pipeline/contracts";
import { currentRegistry, publishedRegistry, REMOTE_REGISTRATION_REFUSAL } from "@/lib/interpretation/pipeline/registration";
import { loadStore } from "@/lib/interpretation/pipeline/store";
import { retractEndorsement } from "@/lib/interpretation/pipeline/working";
import { readVoidVerification } from "@/lib/interpretation/pipeline/void-report";
import { enclosureSpatialReference } from "@/lib/interpretation/pipeline/geometric-input";
import { fileRevisionRequest, readRevisionRequests } from "@/lib/interpretation/pipeline/revision-request";
import { EXECUTION_PIPELINE_STAGES, LAB_WORKFLOW, LAB_WORKFLOW_CONTRACT } from "@/lib/interpretation/pipeline/workflow";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function failure(caught: unknown) {
  const message = caught instanceof Error ? caught.message : "The pipeline request failed.";
  const code = caught instanceof PipelineError ? caught.code : "pipeline";
  const status = code === "remote-registration" ? 405
    : code === "no-assembly" || code === "experiment-not-acceptance" || code === "production-blocked" || code === "zone-resolution" || code === "room-locations-withheld"
      ? 409
      : 400;
  return NextResponse.json({ error: message, code }, { status, headers });
}

function intentOf(value: unknown): ArchitecturalIntent {
  if (!value || typeof value !== "object") throw new PipelineError("intent-shape", "The intention is missing.");
  const body = value as Partial<ArchitecturalIntent>;
  if (typeof body.id !== "string" || typeof body.name !== "string" || !isInterventionCategory(body.category)) {
    throw new PipelineError("intent-shape", "An intention needs an id, a name, and an intervention category.");
  }
  if (body.scope !== "room" && body.scope !== "group" && body.scope !== "building") {
    throw new PipelineError("intent-shape", "The intention scope must be room, group, or building.");
  }
  return {
    id: body.id,
    category: body.category,
    name: body.name,
    scope: body.scope,
    scopeIds: Array.isArray(body.scopeIds) ? body.scopeIds.filter((id): id is string => typeof id === "string") : [],
    zoneIds: Array.isArray(body.zoneIds) ? body.zoneIds.filter((id): id is string => typeof id === "string") : [],
    subjects: body.subjects ?? emptySubjects(),
    capabilityId: typeof body.capabilityId === "string" ? body.capabilityId : null,
  };
}

function modeOf(value: unknown): ExecutionMode {
  if (value !== "experiment" && value !== "production") throw new PipelineError("mode", "The execution mode is experiment or production.");
  return value;
}

export async function GET() {
  try {
    const inputs = await readPipelineInputs();
    const voidVerification = await readVoidVerification();
    const store = loadStore();
    return NextResponse.json({
      contract: LAB_WORKFLOW_CONTRACT,
      workflow: LAB_WORKFLOW,
      executionPipeline: EXECUTION_PIPELINE_STAGES,
      inputs: {
        assemblyId: inputs.assemblyId,
        assemblyRevision: inputs.assemblyRevision,
        networkId: inputs.networkId,
        methodology: inputs.methodology,
        occupancyCount: inputs.occupancy.length,
        voidStanding: inputs.voidStanding,
        voidMessage: inputs.voidMessage,
        ownershipConflicts: inputs.ownershipConflicts,
      },
      voidVerification,
      capabilities: publishedRegistry(),
      context: acceptedContext(store),
      enclosureReference: enclosureSpatialReference(),
      revisionRequests: readRevisionRequests(),
      dependencies: store.document.dependencies,
      records: {
        intents: store.document.intents,
        scopes: store.document.scopes,
        zones: store.document.zones,
        instructions: store.document.instructions,
        jobs: store.document.jobs,
        revisions: store.document.revisions,
        heads: store.document.heads,
        workingHeads: store.document.workingHeads,
        decisions: store.document.decisions,
      },
    }, { headers });
  } catch (caught) {
    return failure(caught);
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json() as Record<string, unknown>;
    const action = body.action;
    if (action === "register-capability") {
      throw new PipelineError("remote-registration", REMOTE_REGISTRATION_REFUSAL);
    }
    if (action === "bind") {
      const inputs = await readPipelineInputs();
      let store = loadStore();
      store = bindInputs(store, inputs);
      store = recordOriginals(store);
      return NextResponse.json({ action, occupancyCount: store.document.occupancy.length, context: acceptedContext(store) }, { headers });
    }
    if (action === "approve-intent") {
      const intent = intentOf(body.intent);
      const actor = typeof body.actor === "string" ? body.actor : "";
      const store = recordIntentApproval(loadStore(), {
        intentId: intent.id,
        intentRevision: intentRevision(intent),
        actor,
        at: typeof body.at === "string" ? body.at : new Date().toISOString(),
      });
      return NextResponse.json({ action, intentId: intent.id, intentRevision: intentRevision(intent), approvals: store.document.intents.length }, { headers });
    }
    if (action === "approve-scope") {
      const scope = body.scope === "group" || body.scope === "building" ? body.scope : null;
      if (scope == null) throw new PipelineError("approval", "Scope approval is group or building.");
      const store = approveScope(loadStore(), {
        scope,
        scopeId: typeof body.scopeId === "string" ? body.scopeId : "",
        actor: typeof body.actor === "string" ? body.actor : "",
        at: typeof body.at === "string" ? body.at : new Date().toISOString(),
      });
      return NextResponse.json({ action, scopes: store.document.scopes }, { headers });
    }
    if (action === "resolve-zone") {
      if (typeof body.zoneId !== "string" || typeof body.roomId !== "string" || typeof body.actor !== "string") {
        throw new PipelineError("zone-resolution", "Name the zone, one assigned room, and the actor. The pipeline does not choose an owner.");
      }
      const inputs = await readPipelineInputs();
      const store = resolveZoneOwner(loadStore(), {
        zoneId: body.zoneId,
        roomId: body.roomId,
        actor: body.actor,
        at: typeof body.at === "string" ? body.at : new Date().toISOString(),
      }, inputs.ownershipConflicts);
      return NextResponse.json({ action, zones: store.document.zones }, { headers });
    }
    if (action === "file-intent") {
      const inputs = await readPipelineInputs();
      const filed = fileInstruction(loadStore(), intentOf(body.intent), inputs);
      return NextResponse.json({ action, instruction: filed.instruction }, { headers });
    }
    if (action === "declare-dependency") {
      if (typeof body.predecessorId !== "string" || typeof body.successorId !== "string" || typeof body.reason !== "string" || typeof body.actor !== "string") {
        throw new PipelineError("dependency", "A dependency needs both instructions, an architectural reason, and an actor.");
      }
      const declared = declareDependency(loadStore(), {
        predecessorId: body.predecessorId,
        successorId: body.successorId,
        reason: body.reason,
        actor: body.actor,
        at: typeof body.at === "string" ? body.at : new Date().toISOString(),
      });
      return NextResponse.json({ action, dependency: declared.dependency }, { headers });
    }
    if (action === "run") {
      if (typeof body.instructionId !== "string") throw new PipelineError("instruction-missing", "Name the instruction to run.");
      const ran = runJob(loadStore(), currentRegistry(), {
        instructionId: body.instructionId,
        mode: modeOf(body.mode),
        at: typeof body.at === "string" ? body.at : undefined,
      });
      return NextResponse.json({ action, job: ran.job }, { headers });
    }
    if (action === "request-revision") {
      if (typeof body.revisionId !== "string" || typeof body.actor !== "string") {
        throw new PipelineError("revision-request", "A revision request needs the experimental revision and an actor.");
      }
      const store = loadStore();
      const revision = store.document.revisions.find((item) => item.id === body.revisionId);
      if (!revision || revision.stale || (revision.standing !== "provisional" && revision.standing !== "endorsed") || revision.execution !== "experiment") {
        throw new PipelineError("revision-request", "Cursor can revise a provisional or endorsed experiment. This does not endorse or accept it.");
      }
      const instruction = store.document.instructions.find((item) => item.id === revision.instructionId);
      const continuesFrom = revision.baseRevisionIds.some((id) => Object.values(store.document.workingHeads).includes(id)) || Object.values(store.document.workingHeads).includes(revision.id)
        ? "endorsed"
        : "refined";
      const request = fileRevisionRequest({
        actor: body.actor,
        instructionId: revision.instructionId ?? "",
        revisionId: revision.id,
        intentId: instruction?.intentId ?? null,
        standing: revision.standing,
        continuesFrom,
        at: typeof body.at === "string" ? body.at : undefined,
      });
      return NextResponse.json({ action, request }, { headers });
    }
    if (action === "decide") {
      if (typeof body.revisionId !== "string" || (body.decision !== "accept" && body.decision !== "reject" && body.decision !== "endorse") || typeof body.actor !== "string") {
        throw new PipelineError("approval", "A geometry decision needs a revision, accept, reject, or endorse, and an actor.");
      }
      const verification = await readVoidVerification();
      const decided = decideGeometry(loadStore(), {
        revisionId: body.revisionId,
        decision: body.decision,
        actor: body.actor,
        at: typeof body.at === "string" ? body.at : undefined,
        voidStanding: verification.standing,
      });
      return NextResponse.json({ action, decision: decided.decision, context: acceptedContext(decided.store) }, { headers });
    }
    if (action === "retract") {
      if (typeof body.elementKey !== "string" || typeof body.actor !== "string") {
        throw new PipelineError("endorsement", "Retract needs the working element key and an actor.");
      }
      const retracted = retractEndorsement(loadStore(), {
        elementKey: body.elementKey,
        actor: body.actor,
        at: typeof body.at === "string" ? body.at : undefined,
      });
      return NextResponse.json({ action, decision: retracted.decision, context: acceptedContext(retracted.store) }, { headers });
    }
    if (action === "undo") {
      if (typeof body.elementKey !== "string" || typeof body.actor !== "string") {
        throw new PipelineError("undo", "Undo needs the element key and an actor.");
      }
      const undone = undoAcceptance(loadStore(), {
        elementKey: body.elementKey,
        actor: body.actor,
        at: typeof body.at === "string" ? body.at : undefined,
      });
      return NextResponse.json({ action, decision: undone.decision, context: acceptedContext(undone.store) }, { headers });
    }
    return NextResponse.json({ error: "Unknown pipeline action." }, { status: 400, headers });
  } catch (caught) {
    return failure(caught);
  }
}
