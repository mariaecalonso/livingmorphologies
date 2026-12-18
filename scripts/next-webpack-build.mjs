/**
 * Production webpack build. Heap follows the build machine RAM and leaves
 * about 3.5 GB for native allocations. Hobby 8 GB stays near 4.5 GB;
 * Enhanced 16 GB can use about 12.5 GB — the previous 6 GB cap SIGKILL’d there.
 */
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const totalMb = Math.floor(os.totalmem() / 1024 / 1024);
const heapMb = Math.max(4096, Math.min(Math.floor(totalMb * 0.5), totalMb - 6144, 24576));
const heap = `--max-old-space-size=${heapMb}`;
const existing = process.env.NODE_OPTIONS?.trim();
const nodeOptions = existing && existing.includes("max-old-space-size") ? existing : [existing, heap].filter(Boolean).join(" ");

console.log(`next webpack heap ${heapMb} MB on ${totalMb} MB RAM`);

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
