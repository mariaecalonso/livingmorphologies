/**
 * Compile individual PDFs into one document.
 * Pages are copied, not redrawn. Image streams stay the bytes copied with the page.
 * Bookmarks follow the supplied page order.
 */
import { readFile, writeFile } from "node:fs/promises";
import { PDFDocument, PDFHexString, PDFName, PDFNumber } from "pdf-lib";

export async function compilePdfs({ inputs, output, bookmarks }) {
  if (!inputs?.length) throw new Error("A compiled PDF needs at least one verified page.");
  const merged = await PDFDocument.create();
  const copied = [];
  for (const input of inputs) {
    const source = await PDFDocument.load(await readFile(input.file));
    const pages = await merged.copyPages(source, source.getPageIndices());
    for (let index = 0; index < pages.length; index += 1) {
      const page = merged.addPage(pages[index]);
      copied.push({
        title: input.title ?? `Page ${copied.length + 1}`,
        file: input.file,
        page: index,
        ref: page.ref,
        width: page.getWidth(),
        height: page.getHeight(),
      });
    }
  }
  const marks = bookmarks ?? copied.map((page, index) => ({ title: page.title, page: index }));
  addOutline(merged, marks.map((mark) => ({ title: mark.title, ref: copied[mark.page]?.ref })));
  const bytes = await merged.save({ useObjectStreams: false });
  await writeFile(output, bytes);
  return { output, pages: copied.map(({ ref, ...page }) => page), bookmarks: marks.map((mark) => mark.title) };
}

function addOutline(doc, items) {
  const usable = items.filter((item) => item.ref);
  if (!usable.length) return;
  const context = doc.context;
  const outlines = context.obj({});
  const outlinesRef = context.register(outlines);
  const refs = usable.map(() => context.nextRef());
  usable.forEach((item, index) => {
    const entry = context.obj({
      Title: PDFHexString.fromText(item.title),
      Parent: outlinesRef,
      Dest: [item.ref, PDFName.of("Fit")],
    });
    if (index > 0) entry.set(PDFName.of("Prev"), refs[index - 1]);
    if (index < usable.length - 1) entry.set(PDFName.of("Next"), refs[index + 1]);
    context.assign(refs[index], entry);
  });
  outlines.set(PDFName.of("Type"), PDFName.of("Outlines"));
  outlines.set(PDFName.of("First"), refs[0]);
  outlines.set(PDFName.of("Last"), refs[refs.length - 1]);
  outlines.set(PDFName.of("Count"), PDFNumber.of(usable.length));
  doc.catalog.set(PDFName.of("Outlines"), outlinesRef);
  doc.catalog.set(PDFName.of("PageMode"), PDFName.of("UseOutlines"));
}

export function streamBodies(buffer) {
  const text = Buffer.from(buffer).toString("latin1");
  return [...text.matchAll(/stream\r?\n([\s\S]*?)endstream/g)].map((match) => Buffer.from(match[1], "latin1"));
}
