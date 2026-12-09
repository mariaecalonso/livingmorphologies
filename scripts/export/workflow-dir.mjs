import path from "node:path";

/**
 * Finished Workflow PDFs and PNGs are kept outside the repository.
 * Override with WORKFLOW_EXPORT_DIR when a different local folder is required.
 */
export const WORKFLOW_EXPORT_DIR = process.env.WORKFLOW_EXPORT_DIR
  ? path.resolve(process.env.WORKFLOW_EXPORT_DIR)
  : "C:\\Users\\User\\Documents\\Living Morphologies\\Workflow";
