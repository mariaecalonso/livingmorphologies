/**
 * Academic package orchestration. The professor's init and check scripts are called as they are.
 * Packages are created outside the repository.
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { d7SkillRoot } from "./local-paths.mjs";

const skill = d7SkillRoot();

export function initPackage({ out, year = "2026", title, authors }) {
  if (path.resolve(out).toLowerCase().includes(path.resolve(".").toLowerCase())) {
    throw new Error("The package directory must stay outside the repository.");
  }
  const printed = execFileSync("node", [
    path.join(skill, "scripts", "init.mjs"),
    "--out", out,
    "--year", String(year),
    "--title", title,
    "--authors", authors,
  ], { encoding: "utf8" });
  return printed.trim().split(/\r?\n/).at(-1);
}

export function resumePackage(packageRoot) {
  let report = "";
  let code = 0;
  try {
    report = execFileSync("node", [path.join(skill, "scripts", "check.mjs"), packageRoot], { encoding: "utf8" });
  } catch (error) {
    code = error.status ?? 1;
    report = `${error.stdout ?? ""}${error.stderr ?? ""}`;
  }
  return { code, report };
}
