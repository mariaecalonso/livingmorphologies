/**
 * A request for Cursor to revise an experimental result.
 * Filing one does not endorse, reject, or accept the revision.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const CURSOR_REVISION_REQUEST_CONTRACT = "interpretation-cursor-revision-request-v1" as const;
const FILE = path.join(process.cwd(), "data", "interpretation", "cursor-revision-requests.json");

export type CursorRevisionRequest = {
  id: string;
  at: string;
  actor: string;
  instructionId: string;
  revisionId: string;
  intentId: string | null;
  standing: "provisional" | "endorsed";
  continuesFrom: "endorsed" | "refined";
  status: "open";
  note: string;
};

type Document = {
  contract: typeof CURSOR_REVISION_REQUEST_CONTRACT;
  requests: CursorRevisionRequest[];
};

function empty(): Document {
  return { contract: CURSOR_REVISION_REQUEST_CONTRACT, requests: [] };
}

export function readRevisionRequests(): CursorRevisionRequest[] {
  if (!existsSync(FILE)) return [];
  const body = JSON.parse(readFileSync(FILE, "utf8")) as Partial<Document>;
  if (body.contract !== CURSOR_REVISION_REQUEST_CONTRACT || !Array.isArray(body.requests)) return [];
  return body.requests;
}

export function fileRevisionRequest(input: Omit<CursorRevisionRequest, "id" | "at" | "status" | "note"> & { at?: string }): CursorRevisionRequest {
  const document = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) as Partial<Document> : empty();
  const requests = document.contract === CURSOR_REVISION_REQUEST_CONTRACT && Array.isArray(document.requests) ? document.requests : [];
  const open = requests.find((item) => item.revisionId === input.revisionId && item.status === "open");
  if (open) return open;
  const request: CursorRevisionRequest = {
    ...input,
    id: randomUUID(),
    at: input.at ?? new Date().toISOString(),
    status: "open",
    note: "Revise this experiment in Cursor. Continue from endorsed geometry when a working head exists. Do not endorse or accept it.",
  };
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, `${JSON.stringify({ contract: CURSOR_REVISION_REQUEST_CONTRACT, requests: [...requests, request] }, null, 2)}\n`);
  return request;
}
