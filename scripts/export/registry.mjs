import { DEMO_CHAPTERS } from "../../lib/demo-workflow/chapters.ts";
import { chapterFolder } from "./names.mjs";

/**
 * Workflow sheets derived from the live chapter source.
 * Final View spreads are not listed here. Their labels come from the mounted
 * catalogue when a capture is running.
 */
export function buildWorkflowPages(chapters = DEMO_CHAPTERS) {
  const pages = [{
    id: "overview",
    chapter: "Workflow",
    title: "Workflow",
    folder: chapterFolder(null),
    folderOrder: 0,
    fileOrder: 1,
    route: "/#demo-workflow",
    state: "process overview",
    nested: false,
    kind: "overview",
  }];
  chapters.forEach((chapter, index) => {
    const folderOrder = index + 1;
    const chapterName = chapter.video ? chapter.title : `${chapter.index} ${chapter.title}`;
    const folder = chapterFolder(chapter);
    if (chapter.video) {
      pages.push({
        id: chapter.id,
        chapter: chapterName,
        title: chapter.title,
        folder,
        folderOrder,
        fileOrder: 1,
        route: "/#demo-workflow",
        state: chapter.title,
        nested: false,
        chapterIndex: index,
        kind: "video",
      });
      return;
    }
    pages.push({
      id: chapter.id,
      chapter: chapterName,
      title: "Introduction",
      folder,
      folderOrder,
      fileOrder: 1,
      route: "/#demo-workflow",
      state: `${chapterName} introduction`,
      nested: false,
      chapterIndex: index,
      kind: "introduction",
    });
    if (chapter.pages?.length) {
      chapter.pages.forEach((sheet, sheetIndex) => {
        pages.push({
          id: chapter.id,
          chapter: chapterName,
          title: sheet.name,
          folder,
          folderOrder,
          fileOrder: sheetIndex + 2,
          route: "/#demo-workflow",
          state: `${chapterName} / ${sheet.name}`,
          nested: false,
          chapterIndex: index,
          kind: "page",
          sheetIndex,
        });
      });
      return;
    }
    pages.push({
      id: chapter.id,
      chapter: chapterName,
      title: chapter.title,
      folder,
      folderOrder,
      fileOrder: 2,
      route: "/#demo-workflow",
      state: `${chapterName} focused board`,
      nested: false,
      chapterIndex: index,
      kind: "board",
    });
  });
  return pages;
}

/** Select by chapter id, page title, or the whole project. An empty filter keeps every page. */
export function selectPages(pages, { ids = [], titles = [] } = {}) {
  const idSet = new Set(ids.filter(Boolean));
  const titleSet = new Set(titles.filter(Boolean));
  if (!idSet.size && !titleSet.size) return pages;
  return pages.filter((page) => {
    if (idSet.size && !idSet.has(page.id) && !(page.id === "overview" && idSet.has("overview"))) return false;
    if (titleSet.size && !titleSet.has(page.title)) return false;
    return true;
  });
}

/**
 * Playback records that belong to a sheet.
 * A stored box on those records is an audit snapshot. Callers must not place from it.
 */
export function mediaForPage(mediaItems, page) {
  return mediaItems.filter((item) => item.chapter === page.chapter && item.page === page.title);
}
