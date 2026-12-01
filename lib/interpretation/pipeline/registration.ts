import { developCapability } from "@/lib/interpretation/engine/develop";
import { perimeterCapability } from "@/lib/interpretation/engine/perimeter";
import type { RegisteredCapability } from "./contracts";
import { createRegistry, registerCapability } from "./registry";

/** In-process registration for A01. HTTP cannot supply an execute function. */
export const CAPABILITY_REGISTRATION_CONTRACT = "interpretation-capability-registration-v1" as const;

export type CapabilityRegistration = {
  contract: typeof CAPABILITY_REGISTRATION_CONTRACT;
  id: string;
  categories: RegisteredCapability["categories"];
  scopes: RegisteredCapability["scopes"];
  requires: string[];
  produces: RegisteredCapability["produces"];
  defaultForCategory: RegisteredCapability["defaultForCategory"];
  available: boolean;
  execute: "in-process" | "absent";
};

let registry = createRegistry();
installAtStartup(perimeterCapability());
installAtStartup(developCapability());

function installAtStartup(capability: RegisteredCapability) {
  registry = registerCapability(registry, capability);
}

export function currentRegistry(): readonly RegisteredCapability[] {
  return registry;
}

export function installCapability(capability: RegisteredCapability): CapabilityRegistration {
  registry = registerCapability(registry, capability);
  return publishRegistration(capability);
}

export function publishRegistration(capability: RegisteredCapability): CapabilityRegistration {
  return {
    contract: CAPABILITY_REGISTRATION_CONTRACT,
    id: capability.id,
    categories: capability.categories,
    scopes: capability.scopes,
    requires: capability.requires,
    produces: capability.produces,
    defaultForCategory: capability.defaultForCategory,
    available: capability.available,
    execute: typeof capability.execute === "function" ? "in-process" : "absent",
  };
}

export function publishedRegistry(): CapabilityRegistration[] {
  return currentRegistry().map(publishRegistration);
}

export const REMOTE_REGISTRATION_REFUSAL = "A geometry capability is registered in process with installCapability. The HTTP API does not accept an execute function and will not mark a category available.";
