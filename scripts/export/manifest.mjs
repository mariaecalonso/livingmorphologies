/**
 * A manifest describes the files this run wrote.
 * It does not merge notes from an older archive.
 */
export function runManifest({ directory, frame, pages, failures = [], limitations = [], extra = {} }) {
  return {
    generatedAt: new Date().toISOString(),
    directory,
    frame,
    identified: pages.length,
    exported: pages.filter((item) => item.verification !== "fail" && item.file).length,
    pages,
    failures,
    limitations,
    ...extra,
  };
}
