/**
 * Binds a presentation record to a shared producer.
 * Timing, hold, and loop come from the inventory reading of the authored component.
 * A bound record is not a verified workflow recording.
 */
import { producerForKind, PRODUCERS } from "./producers.mjs";

export function bindMedia(item, film) {
  if (item.id === "video-physarum" && film) {
    return {
      producer: "physarum-sequence",
      parameters: {
        loop: false,
        hold: "last-frame",
        durationMs: Math.round(film.filmEndSeconds * 1000),
        clips: film.clips.map((clip) => ({ id: clip.id, at: clip.at, kind: clip.kind })),
        exportMethod: "mp4",
        source: null,
        readiness: "The clip list and film end come from the authored stage. The ending was not watched.",
        verificationScope: "authored-sequence",
      },
      dependencies: [
        { path: film.source, role: "component" },
        { path: film.graphics, role: "animation-parameters" },
        { path: "derived:physarum-film", role: "derived", sha256: film.digest },
      ],
      reason: "The Physarum film is the authored clip sequence. Retrieval of one file does not apply. A full-length movie was not encoded.",
    };
  }
  const producer = producerForKind(item.kind);
  if (!producer || !PRODUCERS[producer]) return null;
  const component = String(item.sourceComponent ?? "").split(" ")[0];
  const source = typeof item.source === "string" ? item.source : "";
  const file = /^(public|components|lib|app|data)\/\S+\.(gif|mp4|webm|png)$/.test(source) ? source : null;
  const dependencies = [];
  if (component.startsWith("components/") || component.startsWith("lib/") || component.startsWith("app/")) {
    dependencies.push({ path: component, role: "component" });
  }
  if (file) dependencies.push({ path: file, role: "media" });
  const readiness = file || producer !== "retrieve-original"
    ? "The authored component is the dependency. A workflow-page recording has not been made."
    : "The source is not one media file, so retrieval cannot run until a single file is named.";
  return {
    producer,
    parameters: {
      loop: Boolean(item.loop),
      hold: item.powerpoint?.hold ?? null,
      durationMs: item.durationMs ?? null,
      frames: item.frames ?? null,
      exportMethod: item.exportMethod,
      source: file,
      readiness,
      verificationScope: "producer-binding",
    },
    dependencies,
    reason: `Bound to ${producer} (${PRODUCERS[producer].status} on a fixture). ${readiness}`,
  };
}
