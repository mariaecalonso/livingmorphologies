/**
 * Production webpack build with a 6 GB Node heap.
 * Leaves headroom on Vercel’s default 8 GB / 2 vCPU Hobby machine.
 * NODE_OPTIONS is set on this process; webpack compiles in-process.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const heap = "--max-old-space-size=6144";
const existing = process.env.NODE_OPTIONS?.trim();
const nodeOptions = existing && existing.includes("max-old-space-size") ? existing : [existing, heap].filter(Boolean).join(" ");

const child = spawn(process.execPath, [heap, nextBin, "build", "--webpack"], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_OPTIONS: nodeOptions,
    NEXT_TELEMETRY_DISABLED: process.env.NEXT_TELEMETRY_DISABLED || "1",
  },
});

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`next build exited with ${signal}`);
    process.exit(1);
  }
  process.exit(code ?? 1);
});
