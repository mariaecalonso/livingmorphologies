import type {
  ExecutionMode,
  GeometryInstruction,
  InterventionCategory,
  RegisteredCapability,
  Selection,
  VoidShellStanding,
} from "./contracts";
import { INTERVENTION_CATEGORIES, isVolumeCategory, PipelineError } from "./contracts";

const UNAVAILABLE_PRODUCES = {
  PROTECT: "constraint",
  PRESERVE: "constraint",
  DEVELOP: "derived-copy",
  EXTEND: "new-solid",
  CONNECT: "new-solid",
  CARVE: "opening",
  GLAZE: "glazing",
} as const;

export function createRegistry(): RegisteredCapability[] {
  const unavailable = INTERVENTION_CATEGORIES.map((category): RegisteredCapability => ({
    id: `unavailable.${category}`,
    categories: [category],
    scopes: ["room", "group", "building"],
    requires: [],
    produces: UNAVAILABLE_PRODUCES[category],
    defaultForCategory: [],
    available: false,
  }));
  const constraint: RegisteredCapability = {
    id: "pipeline.constraint",
    categories: ["PROTECT", "PRESERVE"],
    scopes: ["room", "group", "building"],
    requires: [],
    produces: "constraint",
    defaultForCategory: ["PROTECT", "PRESERVE"],
    available: true,
  };
  return [...unavailable, constraint];
}

export function registerCapability(registry: RegisteredCapability[], capability: RegisteredCapability): RegisteredCapability[] {
  if (!capability.id || capability.id.startsWith("unavailable.")) {
    throw new PipelineError("capability-id", "A geometry capability needs its own id.");
  }
  if (capability.categories.length === 0 || capability.categories.some((category) => !INTERVENTION_CATEGORIES.includes(category))) {
    throw new PipelineError("capability-category", "A capability must name approved intervention categories.");
  }
  if (capability.available && typeof capability.execute !== "function") {
    throw new PipelineError("capability-execute", "An available capability must supply an execute function. The pipeline will not invent a result.");
  }
  if (!capability.available && capability.execute) {
    throw new PipelineError("capability-execute", "An unavailable capability cannot carry an execute function.");
  }
  const defaults = new Set(capability.defaultForCategory);
  if ([...defaults].some((category) => !capability.categories.includes(category))) {
    throw new PipelineError("capability-default", "A default category must be one of the categories the capability serves.");
  }
  return [...registry.filter((item) => item.id !== capability.id), capability];
}

function requirementsMet(capability: RegisteredCapability, mode: ExecutionMode, voidStanding: VoidShellStanding): boolean {
  return capability.requires.every((requirement) => {
    if (requirement === "verified-void-shell") {
      if (mode === "experiment") return true;
      return voidStanding === "verified";
    }
    return false;
  });
}

export function selectOperation(
  registry: readonly RegisteredCapability[],
  instruction: GeometryInstruction,
  mode: ExecutionMode,
  voidStanding: VoidShellStanding,
): Selection {
  const category = instruction.category;
  const available = registry.filter((capability) => (
    capability.available
    && capability.categories.includes(category)
    && capability.scopes.includes(instruction.scope)
  ));
  const blockedMessage = mode === "production" && isVolumeCategory(category) && voidStanding !== "verified"
    ? "Production execution is blocked until the void outer shell is verified."
    : "The registered capability is missing a required input.";
  if (instruction.capabilityId) {
    const named = available.find((capability) => capability.id === instruction.capabilityId);
    if (!named) {
      return {
        status: "unavailable",
        category,
        message: `${instruction.capabilityId} is not an available ${category} operation.`,
      };
    }
    if (!requirementsMet(named, mode, voidStanding)) {
      return { status: "blocked", category, message: blockedMessage };
    }
    return { status: "selected", capability: named };
  }
  if (available.length === 0) {
    return {
      status: "unavailable",
      category,
      message: `${category} has no registered geometry capability. Generation was not simulated.`,
    };
  }
  const ready = available.filter((capability) => requirementsMet(capability, mode, voidStanding));
  if (ready.length === 0) {
    return { status: "blocked", category, message: blockedMessage };
  }
  if (ready.length > 1) {
    return {
      status: "blocked",
      category,
      message: `${category} has ${ready.length} operations (${ready.map((capability) => capability.id).join(", ")}). The instruction must name one.`,
    };
  }
  return { status: "selected", capability: ready[0] };
}

export function listedCategories(registry: readonly RegisteredCapability[]): InterventionCategory[] {
  return INTERVENTION_CATEGORIES.filter((category) => registry.some((capability) => capability.categories.includes(category)));
}
