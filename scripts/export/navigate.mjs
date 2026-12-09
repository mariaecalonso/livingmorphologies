import { uiClick } from "./capture.mjs";

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Shared chapter navigation. The archive exporters use one attempt and a 20s wait.
 * A measurement pass can ask for shorter waits and retries.
 */
export function createNavigator(page, chapters, options = {}) {
  const timeout = options.timeout ?? 20000;
  const settleMs = options.settleMs ?? 700;
  const retries = options.retries ?? 1;
  const place = { chapterId: null, sheet: -1, phase: "overview" };
  let hydrated = false;

  async function ensureHydrated() {
    if (hydrated) return;
    await page.waitForFunction(() => {
      const button = document.querySelector("#demo-workflow header button");
      return Boolean(button && Object.getOwnPropertyNames(button).some((name) => name.startsWith("__reactFiber")));
    }, { timeout: Math.max(timeout, 90000) });
    hydrated = true;
  }

  async function waitForChapter(phase, label) {
    await page.waitForFunction((phase, label) => {
      const article = document.querySelector("#demo-workflow article[data-phase]");
      return article?.getAttribute("data-phase") === phase && article.getAttribute("aria-label") === label;
    }, { timeout }, phase, label);
    if (settleMs) await sleep(settleMs);
  }

  async function attempt(run, label) {
    let last;
    for (let tryIndex = 0; tryIndex < retries; tryIndex += 1) {
      try {
        await run();
        return;
      } catch (error) {
        last = error;
        await sleep(600);
      }
    }
    const message = last instanceof Error ? last.message : String(last);
    throw new Error(`Could not open ${label}. ${message}`);
  }

  async function showOverview() {
    await attempt(async () => {
      await uiClick(page, `[...document.querySelectorAll("#demo-workflow button")].find((button) => button.textContent?.trim() === "Overview")`);
      await page.waitForFunction(() => Boolean(document.querySelector('#demo-workflow [role="group"][aria-label="Workflow"]')), { timeout });
    }, "Workflow");
  }

  async function showChapter(chapter) {
    const label = chapter.video ? chapter.title : `${chapter.index} ${chapter.title}`;
    await attempt(async () => {
      await uiClick(page, `document.querySelector('#demo-workflow header button[aria-label=${JSON.stringify(label)}]')`);
      if (chapter.video) {
        await page.waitForFunction(() => Boolean(document.querySelector('#demo-workflow [class*="videoPage"]')), { timeout });
        if (settleMs) await sleep(settleMs);
        return;
      }
      await waitForChapter("overview", label);
    }, label);
  }

  async function showSheet(chapter, sheetIndex) {
    const name = chapter.pages[sheetIndex].name;
    const expected = `${chapter.index} ${chapter.title}, ${name}`;
    await attempt(async () => {
      await uiClick(page, `document.querySelector('#demo-workflow header button[aria-label=${JSON.stringify(name)}]')`);
      await waitForChapter("focused", expected);
    }, expected);
  }

  async function showBoard(chapter) {
    const label = `${chapter.index} ${chapter.title}`;
    await attempt(async () => {
      await uiClick(page, `document.querySelector('#demo-workflow header button[aria-label="Open the chapter"]')`);
      await waitForChapter("focused", label);
    }, label);
  }

  async function openFirst(chapter) {
    const expected = `${chapter.index} ${chapter.title}, ${chapter.pages[0].name}`;
    await attempt(async () => {
      await uiClick(page, `document.querySelector('#demo-workflow article[data-phase] button')`);
      await waitForChapter("focused", expected);
    }, expected);
  }

  async function prepare(entry) {
    await ensureHydrated();
    const chapter = entry.chapterIndex == null ? null : chapters[entry.chapterIndex];
    if (!chapter) {
      if (place.chapterId !== "overview") await showOverview();
      place.chapterId = "overview";
      place.sheet = -1;
      place.phase = "overview";
      return;
    }
    if (place.chapterId !== chapter.id) {
      await showChapter(chapter);
      place.chapterId = chapter.id;
      place.sheet = -1;
      place.phase = chapter.video ? "video" : "overview";
    }
    if (entry.kind === "introduction" || entry.kind === "video") return;
    if (entry.kind === "board") {
      if (place.phase !== "focused") await showBoard(chapter);
      place.phase = "focused";
      return;
    }
    if (place.phase !== "focused") {
      await openFirst(chapter);
      place.sheet = 0;
      place.phase = "focused";
    }
    while (place.sheet < entry.sheetIndex) {
      await showSheet(chapter, place.sheet + 1);
      place.sheet += 1;
    }
  }

  function reset() {
    place.chapterId = null;
    place.sheet = -1;
    place.phase = "overview";
    hydrated = false;
  }

  return { prepare, reset, showOverview, showChapter, showSheet, showBoard, openFirst, place };
}

export async function readSpreadLabels(page) {
  return page.evaluate(() => [...document.querySelectorAll("#demo-workflow .final-row")].map((row) => row.getAttribute("aria-label")).filter(Boolean));
}
