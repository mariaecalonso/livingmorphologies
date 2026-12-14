import os from "node:os";
import path from "node:path";

/**
 * Finished Workflow PDFs and PNGs are kept outside the repository.
 * Override with WORKFLOW_EXPORT_DIR when the archive is not under the
 * current user's Documents folder.
 */
export const WORKFLOW_EXPORT_DIR = process.env.WORKFLOW_EXPORT_DIR
  ? path.resolve(process.env.WORKFLOW_EXPORT_DIR)
  : path.join(os.homedir(), "Documents", "Living Morphologies", "Workflow");
