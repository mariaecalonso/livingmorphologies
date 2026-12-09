import path from "node:path";

/** File and folder names for a Workflow sheet. Counts are not part of the name. */
export function slug(value) {
  return value.replace(/[<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim();
}

export function chapterFolder(chapter) {
  if (!chapter) return "00 Workflow";
  if (chapter.video) return "01b Video";
  return `${chapter.index} ${chapter.title}`;
}

/**
 * Relative path inside an export directory.
 * A PDF spread label already includes ".pdf". A PNG spread label is the stem.
 */
export function sheetRelative(entry, extension) {
  const labeled = entry.fileLabel ?? "";
  const filename = labeled
    ? (labeled.endsWith(`.${extension}`) ? labeled : `${labeled}.${extension}`)
    : `${String(entry.fileOrder).padStart(2, "0")} ${slug(entry.title)}.${extension}`;
  return path.join(entry.folder, filename).replaceAll("\\", "/");
}

export function spreadFileLabel(entry, index, label, extension) {
  const letter = String.fromCharCode(97 + index);
  const stem = `${String(entry.fileOrder).padStart(2, "0")}${letter} ${slug(`${entry.title} — ${label}`)}`;
  return extension === "pdf" ? `${stem}.pdf` : stem;
}
