/**
 * Chrome location for export capture.
 * Set CHROME_PATH when Chrome is not in a standard install location.
 */
import { existsSync } from "node:fs";
import path from "node:path";

const programFiles = process.env.PROGRAMFILES;
const programFilesX86 = process.env["PROGRAMFILES(X86)"];
const localAppData = process.env.LOCALAPPDATA;

export const CHROME_CANDIDATES = [
  programFiles && path.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
  programFilesX86 && path.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
  localAppData && path.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

export function resolveChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const found = CHROME_CANDIDATES.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("Chrome was not found. Set CHROME_PATH.");
  return found;
}
