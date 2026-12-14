/**
 * Machine paths for academic packaging. Override with environment variables.
 * These scripts do not deploy and do not publish research catalogs.
 */
import os from "node:os";
import path from "node:path";

export function academicPackageRoot() {
  if (process.env.LM_ACADEMIC_PACKAGE) return path.resolve(process.env.LM_ACADEMIC_PACKAGE);
  return path.join(
    os.homedir(),
    "Desktop",
    "Living Morphologies Academic Package",
    "2026_LivingMorphologies_AuthorsUnconfirmed",
  );
}

export function ffmpegPath() {
  if (process.env.FFMPEG) return path.resolve(process.env.FFMPEG);
  const binary = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
  return path.join(
    os.homedir(),
    "Desktop",
    "Living Morphologies Academic Package",
    "ffmpeg",
    "node_modules",
    "ffmpeg-static",
    binary,
  );
}

export function d7SkillRoot() {
  if (process.env.LM_D7_SKILL) return path.resolve(process.env.LM_D7_SKILL);
  return path.join(os.homedir(), "Downloads", "D7_ProjectPackage_Skill", "D7_ProjectPackage_Skill");
}
