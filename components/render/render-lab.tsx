"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import styles from "./render-lab.module.css";

type Category = "exterior" | "interior" | "details";
type Program = "lobby" | "workspace" | "gathering" | "circulation";

type RenderRecord = {
  id: string;
  title: string;
  category: Category;
  program: Program | null;
  media: { file: string; kind: "image" | "video"; mime: string };
  geometryImage: { file: string; mime: string } | null;
  description: string;
  groupId: string | null;
  order: number;
  showInPresentation: boolean;
  updatedAt: string;
};

type Catalogue = { renders: RenderRecord[] };

const CATEGORIES: { id: Category; label: string }[] = [
  { id: "exterior", label: "Exterior" },
  { id: "interior", label: "Interior" },
  { id: "details", label: "Details" },
];

const PROGRAMS: { id: Program; label: string }[] = [
  { id: "lobby", label: "Lobby" },
  { id: "workspace", label: "Workspace" },
  { id: "gathering", label: "Gathering" },
  { id: "circulation", label: "Circulation" },
];

function imagesOf(catalogue: Catalogue | null) {
  return (catalogue?.renders ?? []).filter((item) => item.media.kind === "image");
}

function byOrder(a: RenderRecord, b: RenderRecord) {
  return a.order - b.order || a.id.localeCompare(b.id);
}

function mediaUrl(id: string, version: string, geometry = false) {
  const params = new URLSearchParams({ v: version });
  if (geometry) params.set("part", "geometry");
  return `/api/rendering/media/${id}?${params.toString()}`;
}

function presentationUrl(item: RenderRecord) {
  return `/rendering/media/${item.media.file}?v=${encodeURIComponent(item.updatedAt)}`;
}

function frameHref(search: URLSearchParams, mode?: "present") {
  const params = new URLSearchParams();
  if (search.get("wall") === "1") params.set("wall", "1");
  if (search.get("frame") === "1") params.set("frame", "1");
  if (mode) params.set("mode", mode);
  const query = params.toString();
  return query ? `/lab/rendering?${query}` : "/lab/rendering";
}

async function readCatalogue() {
  const response = await fetch("/api/rendering/catalogue", { cache: "no-store" });
  const body = await response.json() as Catalogue & { error?: string };
  if (!response.ok) throw new Error(body.error || "The render catalogue could not be read.");
  return {
    catalogue: body,
    writable: response.headers.get("x-render-catalogue-writable") === "true",
  };
}

let presentationImages: RenderRecord[] = [];
let presentationJob: Promise<RenderRecord[]> | null = null;
const heldMedia = new Map<string, HTMLImageElement>();

function presentationRecords(catalogue: Catalogue) {
  return imagesOf(catalogue).filter((item) => item.showInPresentation).sort(byOrder);
}

function holdMedia(src: string) {
  const existing = heldMedia.get(src);
  if (existing) return existing;
  const image = new Image();
  image.decoding = "async";
  image.src = src;
  heldMedia.set(src, image);
  return image;
}

/** The presentation stills already decoded for the workflow page. */
export function cachedPresentationRenders() {
  return presentationImages;
}

/** Read the catalogue and decode the stills so a later open shows a picture, not an empty frame. */
export function preloadPresentationRenders() {
  if (!presentationJob) {
    presentationJob = readCatalogue()
      .then(async ({ catalogue }) => {
        const images = presentationRecords(catalogue);
        presentationImages = images;
        if (typeof window !== "undefined") {
          for (const item of images) holdMedia(presentationUrl(item));
        }
        return images;
      })
      .catch((reason: unknown) => {
        presentationJob = null;
        throw reason;
      });
  }
  return presentationJob;
}

if (typeof window !== "undefined") void preloadPresentationRenders();

async function send(response: Response) {
  const body = await response.json() as { catalogue?: Catalogue; error?: string };
  if (!response.ok) throw new Error(body.error || "The render catalogue could not be saved.");
  return body.catalogue ?? null;
}

export function RenderStudio() {
  const search = useSearchParams();
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null);
  const [writable, setWritable] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ title: "", description: "", groupId: "", category: "exterior" as Category, program: "lobby" as Program, show: true });
  const [section, setSection] = useState<"all" | Category | Program>("all");
  const importFileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const next = await readCatalogue();
    setCatalogue(next.catalogue);
    setWritable(next.writable);
    return next.catalogue;
  }, []);

  useEffect(() => {
    let live = true;
    void readCatalogue().then((next) => {
      if (!live) return;
      setCatalogue(next.catalogue);
      setWritable(next.writable);
    }).catch((reason: unknown) => {
      if (live) setError(reason instanceof Error ? reason.message : "The render catalogue could not be read.");
    });
    return () => { live = false; };
  }, []);

  const images = useMemo(() => imagesOf(catalogue).sort(byOrder), [catalogue]);
  const selected = images.find((item) => item.id === selectedId) ?? null;
  const shown = images.filter((item) => {
    if (section === "all") return true;
    if (section === "exterior" || section === "details") return item.category === section;
    if (section === "interior") return item.category === "interior";
    return item.category === "interior" && item.program === section;
  }).sort(byOrder);

  useEffect(() => {
    if (!selected) return;
    setDraft({
      title: selected.title,
      description: selected.description,
      groupId: selected.groupId ?? "",
      category: selected.category,
      program: selected.program ?? "lobby",
      show: selected.showInPresentation,
    });
  }, [selected]);

  async function run(task: () => Promise<Catalogue | null>) {
    setError(null);
    try {
      const next = await task();
      if (next) setCatalogue(next);
      else await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The render catalogue could not be saved.");
    }
  }

  async function importFile(file: File) {
    if (file.size === 0) {
      setError("Choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > 8 * 1024 * 1024) {
      setError("Images must be 8 MB or smaller.");
      return;
    }
    const data = new FormData();
    data.set("file", file);
    data.set("title", file.name.replace(/\.[^.]+$/, "") || "Untitled");
    data.set("category", "exterior");
    data.set("showInPresentation", "true");
    await run(async () => {
      const response = await fetch("/api/rendering/media", { method: "POST", body: data });
      const body = await response.json() as { catalogue?: Catalogue; record?: { id: string }; error?: string };
      if (!response.ok) throw new Error(body.error || "The render catalogue could not be saved.");
      if (body.record) setSelectedId(body.record.id);
      return body.catalogue ?? null;
    });
  }

  async function saveDetails() {
    if (!selected) return;
    await run(async () => send(await fetch("/api/rendering/catalogue", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "update",
        id: selected.id,
        title: draft.title,
        category: draft.category,
        program: draft.category === "interior" ? draft.program : null,
        description: draft.description,
        groupId: draft.groupId.trim() ? draft.groupId.trim() : null,
        showInPresentation: draft.show,
      }),
    })));
  }

  async function replaceImage(form: HTMLFormElement) {
    if (!selected) return;
    const data = new FormData(form);
    data.set("id", selected.id);
    data.set("title", draft.title);
    data.set("category", draft.category);
    if (draft.category === "interior") data.set("program", draft.program);
    await run(async () => {
      const saved = await send(await fetch("/api/rendering/media", { method: "POST", body: data }));
      form.reset();
      return saved;
    });
  }

  async function move(record: RenderRecord, direction: -1 | 1) {
    const ids = images.filter((item) => item.category === record.category).sort(byOrder).map((item) => item.id);
    const index = ids.indexOf(record.id);
    const next = index + direction;
    if (index < 0 || next < 0 || next >= ids.length) return;
    const order = [...ids];
    const [item] = order.splice(index, 1);
    order.splice(next, 0, item);
    await run(async () => send(await fetch("/api/rendering/catalogue", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "reorder", category: record.category, ids: order }),
    })));
  }

  async function remove(record: RenderRecord) {
    if (!window.confirm(`Delete ${record.title}?`)) return;
    await run(async () => {
      const saved = await send(await fetch(`/api/rendering/media/${record.id}`, { method: "DELETE" }));
      setSelectedId((current) => current === record.id ? null : current);
      return saved;
    });
  }

  return (
    <div className={styles.studio}>
      <aside className={styles.nav} aria-label="Catalogue">
        <a className={styles.mode} href={frameHref(search, "present")}>Present</a>
        <h2>Catalogue</h2>
        {writable ? (
          <>
            <button className={styles.importButton} type="button" onClick={() => importFileRef.current?.click()}>Import image</button>
            <input
              ref={importFileRef}
              className={styles.file}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (file) void importFile(file);
              }}
            />
          </>
        ) : <p className={styles.note}>This server cannot store render media. Import on a writable machine, then commit the catalogue.</p>}
        <nav className={styles.tree} aria-label="Categories">
          <button type="button" data-on={section === "all" ? "true" : "false"} onClick={() => setSection("all")}>All Renders <span>{images.length}</span></button>
          <button type="button" data-on={section === "exterior" ? "true" : "false"} onClick={() => setSection("exterior")}>Exterior <span>{images.filter((item) => item.category === "exterior").length}</span></button>
          <button type="button" data-on={section === "interior" ? "true" : "false"} onClick={() => setSection("interior")}>Interior <span>{images.filter((item) => item.category === "interior").length}</span></button>
          {PROGRAMS.map((item) => (
            <button key={item.id} type="button" data-nested="true" data-on={section === item.id ? "true" : "false"} onClick={() => setSection(item.id)}>{item.label} <span>{images.filter((render) => render.program === item.id).length}</span></button>
          ))}
          <button type="button" data-on={section === "details" ? "true" : "false"} onClick={() => setSection("details")}>Details <span>{images.filter((item) => item.category === "details").length}</span></button>
        </nav>
        {error && !selected ? <p className={styles.note}>{error}</p> : null}
      </aside>
      <div className={styles.gallery} aria-label="Renders">
        {shown.length === 0 ? (
          <div className={styles.empty}>
            <p>{images.length === 0 ? "No renders in this catalogue." : "None in this view."}</p>
            {images.length === 0 && writable ? <button className={styles.importButton} type="button" onClick={() => importFileRef.current?.click()}>Import image</button> : null}
          </div>
        ) : (
          <div className={styles.thumbs}>
            {shown.flatMap((item, index) => {
              const previous = shown[index - 1];
              const group = item.groupId && item.groupId !== previous?.groupId ? item.groupId : null;
              const button = (
                <button key={item.id} type="button" data-on={item.id === selected?.id ? "true" : "false"} onClick={() => setSelectedId(item.id)}>
                  <span className={styles.thumb}><img src={mediaUrl(item.id, item.updatedAt)} alt="" /></span>
                  <span>{item.title}</span>
                </button>
              );
              return group ? [<p key={`${item.id}-group`} className={styles.group}>{group}</p>, button] : [button];
            })}
          </div>
        )}
      </div>
      {selected ? (
      <aside className={styles.inspector} aria-label="Selected render">
            <form className={styles.fields} onSubmit={(event) => { event.preventDefault(); void saveDetails(); }}>
              <h2>{selected.id}</h2>
              <label>Title<input value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} /></label>
              <label>Category
                <select value={draft.category} onChange={(event) => setDraft({ ...draft, category: event.target.value as Category })}>
                  {CATEGORIES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </label>
              {draft.category === "interior" ? (
                <label>Program
                  <select value={draft.program} onChange={(event) => setDraft({ ...draft, program: event.target.value as Program })}>
                    {PROGRAMS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </label>
              ) : null}
              <label>Description<textarea value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} rows={4} /></label>
              <label>Perspective group<input value={draft.groupId} onChange={(event) => setDraft({ ...draft, groupId: event.target.value })} placeholder="Same view" /></label>
              <button type="button" data-on={draft.show ? "true" : "false"} disabled={!writable} onClick={() => {
                const show = !draft.show;
                setDraft({ ...draft, show });
                void run(async () => send(await fetch("/api/rendering/catalogue", {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ action: "update", id: selected.id, showInPresentation: show }),
                })));
              }}>{draft.show ? "Shown in presentation" : "Hidden in presentation"}</button>
              <div className={styles.row}>
                <button type="submit" disabled={!writable}>Save</button>
                <button type="button" disabled={!writable} onClick={() => void move(selected, -1)}>Earlier</button>
                <button type="button" disabled={!writable} onClick={() => void move(selected, 1)}>Later</button>
                <button type="button" disabled={!writable} onClick={() => void remove(selected)}>Delete</button>
              </div>
            </form>
            {selected.geometryImage ? (
              <figure className={styles.geometry}>
                <img src={mediaUrl(selected.id, selected.updatedAt, true)} alt="" />
                <figcaption>Source geometry</figcaption>
              </figure>
            ) : null}
            {writable ? (
              <form className={styles.fields} onSubmit={(event) => { event.preventDefault(); void replaceImage(event.currentTarget); }}>
                <h2>Replace</h2>
                <label>Image<input name="file" type="file" accept="image/jpeg,image/png,image/webp" required /></label>
                <label>Source geometry<input name="geometry" type="file" accept="image/jpeg,image/png,image/webp" /></label>
                <button type="submit">Replace image</button>
              </form>
            ) : null}
            {error ? <p className={styles.note}>{error}</p> : null}
      </aside>
      ) : null}
    </div>
  );
}

function RenderPresentationBoard({
  embedded = false,
  studioHref = "/lab/rendering",
}: {
  embedded?: boolean;
  studioHref?: string;
}) {
  const [images, setImages] = useState<RenderRecord[]>(() => presentationImages.slice());
  const [category, setCategory] = useState<Category | "all">("all");
  const [program, setProgram] = useState<Program | "all">("all");
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(presentationImages.length > 0);

  useEffect(() => {
    let live = true;
    void preloadPresentationRenders().then((next) => {
      if (!live) return;
      setImages(next);
      setLoaded(true);
    }).catch((reason: unknown) => {
      if (!live) return;
      setLoaded(true);
      setError(reason instanceof Error ? reason.message : "The render catalogue could not be read.");
    });
    return () => { live = false; };
  }, []);

  const visible = useMemo(() => images.filter((item) => {
    if (category !== "all" && item.category !== category) return false;
    if (program !== "all" && item.program !== program) return false;
    return true;
  }), [images, category, program]);

  const current = visible[Math.min(index, Math.max(visible.length - 1, 0))] ?? null;

  useEffect(() => {
    if (embedded) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "ArrowRight") setIndex((value) => Math.min(value + 1, Math.max(visible.length - 1, 0)));
      if (event.key === "ArrowLeft") setIndex((value) => Math.max(value - 1, 0));
      if (event.key === "f" || event.key === "F") {
        if (!document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => undefined);
        else void document.exitFullscreen();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [embedded, visible.length]);

  function chooseCategory(next: Category | "all") {
    setCategory(next);
    setIndex(0);
  }

  function chooseProgram(next: Program | "all") {
    setProgram(next);
    setIndex(0);
  }

  const place = current ? Math.min(index, visible.length - 1) + 1 : 0;

  return (
    <div className={styles.present} data-embedded={embedded || undefined}>
      <nav className={styles.presentNav} aria-label="Renders">
        {embedded ? null : <a className={styles.mode} href={studioHref}>Studio</a>}
        <button type="button" data-on={category === "all" ? "true" : "false"} onClick={() => chooseCategory("all")}>All</button>
        {CATEGORIES.map((item) => (
          <button key={item.id} type="button" data-on={category === item.id ? "true" : "false"} onClick={() => chooseCategory(item.id)}>{item.label}</button>
        ))}
        {PROGRAMS.map((item) => (
          <button key={item.id} type="button" data-nested="true" data-on={program === item.id ? "true" : "false"} onClick={() => chooseProgram(program === item.id ? "all" : item.id)}>{item.label}</button>
        ))}
      </nav>
      <div className={styles.viewport}>
        {images.map((item) => {
          const on = current?.id === item.id;
          return (
            <img
              key={item.id}
              src={presentationUrl(item)}
              alt={on ? item.title : ""}
              data-on={on ? "true" : "false"}
            />
          );
        })}
        {current || !loaded ? null : <p className={styles.quiet}>{error ?? "No renders are visible."}</p>}
      </div>
      <footer className={styles.caption}>
        <button type="button" aria-label="Previous" disabled={!current || index <= 0} onClick={() => setIndex((value) => Math.max(value - 1, 0))}>Previous</button>
        <div>
          <strong>{current?.title ?? ""}</strong>
          {current ? <span>{CATEGORIES.find((item) => item.id === current.category)?.label}{current.program ? ` · ${PROGRAMS.find((item) => item.id === current.program)?.label}` : ""}</span> : null}
        </div>
        <p>{visible.length ? `${place} / ${visible.length}` : ""}</p>
        <button type="button" aria-label="Next" disabled={!current || index >= visible.length - 1} onClick={() => setIndex((value) => Math.min(value + 1, visible.length - 1))}>Next</button>
        {embedded ? null : <button type="button" onClick={() => void document.documentElement.requestFullscreen().catch(() => undefined)}>Full screen</button>}
      </footer>
    </div>
  );
}

function RenderPresentationLinked() {
  const search = useSearchParams();
  return <RenderPresentationBoard studioHref={frameHref(search)} />;
}

export function RenderPresentation({ embedded = false }: { embedded?: boolean } = {}) {
  if (embedded) return <RenderPresentationBoard embedded />;
  return <RenderPresentationLinked />;
}
