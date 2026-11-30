import { createHash } from "node:crypto";
import { openDrawing } from "@/lib/drawing/compose";
import { readEvaluatedSlice } from "@/lib/drawing/handoff";
import { readDrawingRecords } from "@/lib/drawing/records";
import { readEvaluatedCatalogue } from "@/lib/slicing/definitions";
import styles from "./preview-sheet.module.css";

function sheetHref(sliceId: string, framed: boolean) {
  const params = new URLSearchParams();
  if (framed) {
    params.set("wall", "1");
    params.set("frame", "1");
  }
  params.set("slice", sliceId);
  return `?${params.toString()}`;
}

function drawingHref(drawingId: string, framed: boolean) {
  const params = new URLSearchParams();
  if (framed) {
    params.set("wall", "1");
    params.set("frame", "1");
  }
  params.set("drawing", drawingId);
  return `?${params.toString()}`;
}

export function PreviewSheet({ sliceId, drawingId, framed }: { sliceId?: string; drawingId?: string; framed: boolean }) {
  const slices = readEvaluatedCatalogue().slices
    .map((slice) => readEvaluatedSlice(slice))
    .sort((a, b) => (a.drawingType === b.drawingType ? a.sliceId.localeCompare(b.sliceId) : a.drawingType === "floor-plan" ? -1 : 1));
  const cited = drawingId ? readDrawingRecords().find((record) => record.drawingId === drawingId) : undefined;
  const selected = slices.find((slice) => slice.sliceId === (cited?.sourceSliceId ?? sliceId))
    ?? (cited || sliceId ? null : slices.find((slice) => slice.drawingType === "floor-plan") ?? slices[0] ?? null);
  const opened = (selected?.sliceId ?? cited?.sourceSliceId) ? openDrawing((selected?.sliceId ?? cited?.sourceSliceId) as string) : null;
  const orphans = readDrawingRecords().filter((record) => !slices.some((slice) => slice.sliceId === record.sourceSliceId));
  return (
    <div className={styles.sheet} data-drawing-source="evaluated-slices">
      <nav className={styles.pick} aria-label="Saved slices">
        {slices.map((slice) => (
          <a key={slice.sliceId} href={sheetHref(slice.sliceId, framed)} data-on={slice.sliceId === selected?.sliceId} data-slice-id={slice.sliceId} data-slice-type={slice.drawingType} data-scope={slice.scope} data-view-label={slice.view.label}>
            {slice.sliceId} · {slice.drawingType === "floor-plan" ? "Plan" : "Section"}
          </a>
        ))}
        {orphans.map((record) => (
          <a key={record.drawingId} href={drawingHref(record.drawingId, framed)} data-on={record.drawingId === drawingId} data-drawing-id={record.drawingId} data-source-slice={record.sourceSliceId}>
            {record.drawingId} · saved
          </a>
        ))}
        {selected ? (
          <form action="/api/drawing/regenerate" method="post">
            <input type="hidden" name="sliceId" value={selected.sliceId} />
            {framed ? <input type="hidden" name="wall" value="1" /> : null}
            {framed ? <input type="hidden" name="frame" value="1" /> : null}
            <button type="submit">{opened?.svg ? "Regenerate" : "Generate"}</button>
          </form>
        ) : null}
        {opened?.record && opened.svg ? (
          <a href={`/api/drawing/export?sliceId=${opened.record.sourceSliceId}`} data-export="svg">
            {opened.record.drawingId} r{opened.record.revision} · SVG
          </a>
        ) : null}
      </nav>
      {opened?.record && opened.svg && opened.artifact ? (
        <div
          className={styles.drawing}
          data-slice-id={opened.record.sourceSliceId}
          data-drawing-id={opened.record.drawingId}
          data-drawing-revision={opened.record.revision}
          data-drawing-status={opened.record.status}
          data-show-subject={opened.artifact.showSubject ? "true" : "false"}
          data-show-context={opened.artifact.showContext ? "true" : "false"}
          data-view-label={opened.artifact.viewLabel}
          data-view-flipped={opened.artifact.keepNormalSide ? "true" : "false"}
          data-beyond={opened.artifact.beyondStatus ?? ""}
          data-opened="stored"
          data-artifact-sha={createHash("sha256").update(opened.svg).digest("hex")}
          data-source-revision={opened.artifact.sourceRevision}
          data-source-slice-updated-at={opened.artifact.sourceSliceUpdatedAt}
          data-scope={selected?.scope ?? ""}
          data-caption={selected?.sheet.caption ?? ""}
          dangerouslySetInnerHTML={{ __html: opened.svg }}
        />
      ) : <p className={styles.empty} data-opened="none" data-view-label={selected?.view.label ?? ""}>{selected ? "No saved drawing. Generate writes this sheet and keeps it until an explicit regenerate." : "No saved drawing."}</p>}
    </div>
  );
}
