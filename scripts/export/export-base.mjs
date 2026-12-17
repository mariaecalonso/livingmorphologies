/**
 * Capture origin for export producers.
 * There is no default port. Set EXPORT_BASE to the running lab, then verify
 * it is Living Morphologies before any producer writes a file.
 */

export function resolveExportBase() {
  const raw = process.env.EXPORT_BASE?.trim();
  if (!raw) {
    throw new Error("Set EXPORT_BASE to the origin of the lab to capture, for example http://127.0.0.1:43223. There is no default port.");
  }
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("EXPORT_BASE must be an http(s) origin.");
    }
    return `${url.protocol}//${url.host}`;
  } catch (error) {
    if (error instanceof Error && error.message.includes("EXPORT_BASE")) throw error;
    throw new Error(`EXPORT_BASE is not a valid origin: ${raw}`);
  }
}

export async function verifyExportTarget(base = resolveExportBase()) {
  const url = `${base}/lab/site?sheet=placement`;
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok) {
    throw new Error(`EXPORT_BASE ${base} returned ${response.status} for Cluster Placement.`);
  }
  const html = await response.text();
  const title = (html.match(/<title>([^<]+)<\/title>/i) || [])[1] || "";
  if (!/Cluster Placement/i.test(title) || !/Living Morphologies/i.test(title)) {
    throw new Error(`EXPORT_BASE ${base} is not the Living Morphologies lab (title: ${title || "none"}).`);
  }
  const expected = process.env.LM_EXPORT_EXPECT?.trim();
  if (expected && !title.includes(expected) && !html.includes(expected)) {
    throw new Error(`EXPORT_BASE ${base} did not match LM_EXPORT_EXPECT=${expected}.`);
  }
  return { base, url, title, status: response.status };
}

if (process.argv.includes("--check")) {
  console.log(JSON.stringify(await verifyExportTarget(), null, 2));
}
