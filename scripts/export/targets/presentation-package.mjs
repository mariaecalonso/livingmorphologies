/**
 * Writes one PowerPoint slide and then puts the original background bytes back
 * into the package. PowerPoint compresses a picture when it is inserted.
 * The stored PNG is checked after that replacement.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { slidePoints } from "./presentation.mjs";

export function pointsForBox(box) {
  const { widthPt } = slidePoints();
  const scale = widthPt / 1920;
  return {
    left: box.x * scale,
    top: box.y * scale,
    width: box.w * scale,
    height: box.h * scale,
  };
}

export async function assembleDeck({ deck, background, pictures = [], videos = [], trailingBlankSlide = false }) {
  const { widthPt, heightPt } = slidePoints();
  const script = `
param([string]$Deck, [string]$Background)
$ErrorActionPreference = "Stop"
$ppt = New-Object -ComObject PowerPoint.Application
$ppt.Visible = -1
$compression = @()
foreach ($name in @("DoNotCompressImages","CompressPictures","SavePicturesWithDocument","DefaultSaveFormat")) {
  $property = $ppt.PSObject.Properties[$name]
  if ($property) { $compression += "$name=$($property.Value)" } else { $compression += "$name=unsupported" }
}
$pres = $ppt.Presentations.Add()
try {
  $pres.PageSetup.SlideWidth = ${widthPt}
  $pres.PageSetup.SlideHeight = ${heightPt}
  $slide = $pres.Slides.Add(1, 12)
  foreach ($shape in @($slide.Shapes)) { $shape.Delete() }
  $back = $slide.Shapes.AddPicture($Background, 0, -1, 0, 0, ${widthPt}, ${heightPt})
  $back.Name = "Background"
${videos.map((video, index) => `
  $video${index} = $slide.Shapes.AddMediaObject2(${psString(video.file)}, 0, -1, ${video.left}, ${video.top}, ${video.width}, ${video.height})
  $video${index}.Name = ${psString(video.name)}
  $video${index}.AnimationSettings.PlaySettings.PlayOnEntry = -1
  $video${index}.AnimationSettings.PlaySettings.LoopUntilStopped = 0
  $video${index}.AnimationSettings.PlaySettings.RewindMovie = 0
  $video${index}.AnimationSettings.PlaySettings.HideWhileNotPlaying = 0
  $video${index}.AnimationSettings.PlaySettings.PauseAnimation = 0
`).join("")}
${videos.filter((video) => video.holdFrame).map((video, index) => `
  $hold${index} = $slide.Shapes.AddPicture(${psString(video.holdFrame)}, 0, -1, ${video.left}, ${video.top}, ${video.width}, ${video.height})
  $hold${index}.Name = ${psString(video.holdName || `${video.name} hold`)}
`).join("")}
${pictures.map((picture, index) => `
  $picture${index} = $slide.Shapes.AddPicture(${psString(picture.file)}, 0, -1, ${picture.left}, ${picture.top}, ${picture.width}, ${picture.height})
  $picture${index}.Name = ${psString(picture.name)}
${(picture.shows ?? []).map((show) => `  $enter = $slide.TimeLine.MainSequence.AddEffect($picture${index}, 1, 0, 2)
  $enter.Timing.TriggerType = 2
  $enter.Timing.TriggerDelayTime = ${Number(show.startMs) / 1000}
  $enter.Timing.Duration = 0.05
${show.endMs == null ? "" : `  $leave = $slide.TimeLine.MainSequence.AddEffect($picture${index}, 1, 0, 2)
  $leave.Exit = -1
  $leave.Timing.TriggerType = 2
  $leave.Timing.TriggerDelayTime = ${Number(show.endMs) / 1000}
  $leave.Timing.Duration = 0.05
`}`).join("")}`).join("")}
  if (${trailingBlankSlide ? "$true" : "$false"}) { $null = $pres.Slides.Add(2, 12) }
  if (Test-Path $Deck) { Remove-Item $Deck -Force }
  $pres.SaveAs($Deck, 24)
  $shapes = @()
  foreach ($shape in $pres.Slides.Item(1).Shapes) {
    $link = ""
    try { $link = [string]$shape.LinkFormat.SourceFullName } catch { $link = "" }
    $play = ""
    try {
      $play = "entry=$([int]$shape.AnimationSettings.PlaySettings.PlayOnEntry);loop=$([int]$shape.AnimationSettings.PlaySettings.LoopUntilStopped);rewind=$([int]$shape.AnimationSettings.PlaySettings.RewindMovie)"
    } catch { $play = "" }
    $shapes += [pscustomobject]@{ Name = [string]$shape.Name; Link = $link; Left = [double]$shape.Left; Top = [double]$shape.Top; Width = [double]$shape.Width; Height = [double]$shape.Height; Play = $play }
  }
  [pscustomobject]@{ compression = $compression; shapes = $shapes; slideWidth = [double]$pres.PageSetup.SlideWidth; slideHeight = [double]$pres.PageSetup.SlideHeight } | ConvertTo-Json -Depth 4
} finally {
  try { $pres.Close() } catch {}
  $ppt.Quit()
}
`;
  const scriptPath = `${deck}.assemble.ps1`;
  await writeFile(scriptPath, script);
  const run = await powershell(scriptPath, [deck, background]);
  if (run.code !== 0) throw new Error(run.stderr || run.stdout || "PowerPoint did not save the slide.");
  if (videos.length) await startMediaOnEntry(deck);
  const holds = videos.filter((video) => video.holdFrame);
  if (holds.length) await scheduleHoldStills(deck, holds.map((video) => ({
    name: video.holdName || `${video.name} hold`,
    delayMs: Math.round(Number(video.holdAtSeconds ?? 30) * 1000),
  })));
  return JSON.parse(run.stdout);
}

/**
 * Reveals each named still at delayMs and leaves it in place.
 * The still is drawn above its video. PowerPoint does not keep the decoded
 * last frame, and hiding or stopping the video covers this still, so the film
 * stays visible underneath until the viewer advances.
 */
export async function scheduleHoldStills(deck, holds) {
  const slidePath = `${deck}.hold-slide.xml`;
  await extractEntry(deck, "ppt/slides/slide1.xml", slidePath);
  let xml = await readFile(slidePath, "utf8");
  const shapes = [...xml.matchAll(/<p:cNvPr id="(\d+)" name="([^"]+)"/g)].map((match) => ({ id: match[1], name: match[2] }));
  const blocks = holds.map((hold, index) => {
    const shape = shapes.find((entry) => entry.name === hold.name);
    if (!shape) throw new Error(`No hold shape named ${hold.name}.`);
    const effectId = 200 + index * 2;
    return `<p:par><p:cTn id="${effectId}" presetID="1" presetClass="entr" presetSubtype="0" fill="hold" nodeType="withEffect"><p:stCondLst><p:cond delay="${hold.delayMs}"/></p:stCondLst><p:childTnLst><p:set><p:cBhvr><p:cTn id="${effectId + 1}" dur="1" fill="hold"/><p:tgtEl><p:spTgt spid="${shape.id}"/></p:tgtEl><p:attrNameLst><p:attrName>style.visibility</p:attrName></p:attrNameLst></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set></p:childTnLst></p:cTn></p:par>`;
  }).join("");
  const marker = 'nodeType="mainSeq">';
  const at = xml.indexOf(marker);
  if (at < 0) throw new Error("The slide has no main animation sequence.");
  const listAt = xml.indexOf("<p:childTnLst>", at);
  if (listAt < 0) throw new Error("The main sequence has no effects.");
  const insertAt = listAt + "<p:childTnLst>".length;
  xml = xml.slice(0, insertAt) + blocks + xml.slice(insertAt);
  const script = `
param([string]$Deck, [string]$XmlPath)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($Deck, [System.IO.Compression.ZipArchiveMode]::Update)
$zipEntry = $zip.GetEntry("ppt/slides/slide1.xml")
if ($zipEntry -eq $null) { $zip.Dispose(); throw "Missing slide" }
$zipEntry.Delete()
$replacement = $zip.CreateEntry("ppt/slides/slide1.xml")
$writer = New-Object System.IO.StreamWriter($replacement.Open())
$writer.Write([System.IO.File]::ReadAllText($XmlPath))
$writer.Dispose()
$zip.Dispose()
Write-Output "scheduled"
`;
  await writeFile(slidePath, xml);
  const scriptPath = `${deck}.hold.ps1`;
  await writeFile(scriptPath, script);
  const run = await powershell(scriptPath, [deck, slidePath]);
  if (run.code !== 0) throw new Error(run.stderr || "Could not schedule the final frames.");
}

function psString(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

/** PowerPoint stores inserted video as a click effect. The slide should start both films. */
export async function startMediaOnEntry(deck) {
  const script = `
param([string]$Deck)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($Deck, [System.IO.Compression.ZipArchiveMode]::Update)
$zipEntry = $zip.GetEntry("ppt/slides/slide1.xml")
if ($zipEntry -eq $null) { $zip.Dispose(); throw "Missing slide" }
$reader = New-Object System.IO.StreamReader($zipEntry.Open())
$xml = $reader.ReadToEnd()
$reader.Dispose()
$start = $xml.IndexOf("<p:timing")
if ($start -lt 0) { $zip.Dispose(); throw "Slide has no timing" }
$timing = $xml.Substring($start)
$timing = $timing.Replace('delay="indefinite"', 'delay="0"')
$timing = $timing.Replace('presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="clickEffect"', 'presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="withEffect"')
$timing = $timing.Replace('presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="afterEffect"', 'presetID="1" presetClass="mediacall" presetSubtype="0" fill="hold" nodeType="withEffect"')
$timing = $timing.Replace('<p:cMediaNode vol="80000" numSld="999">', '<p:cMediaNode vol="80000" showWhenStopped="1">')
$timing = $timing.Replace('<p:cMediaNode vol="80000">', '<p:cMediaNode vol="80000" showWhenStopped="1">')
$xml = $xml.Substring(0, $start) + $timing
$zipEntry.Delete()
$replacement = $zip.CreateEntry("ppt/slides/slide1.xml")
$writer = New-Object System.IO.StreamWriter($replacement.Open())
$writer.Write($xml)
$writer.Dispose()
$zip.Dispose()
Write-Output "started"
`;
  const scriptPath = `${deck}.autostart.ps1`;
  await writeFile(scriptPath, script);
  const run = await powershell(scriptPath, [deck]);
  if (run.code !== 0) throw new Error(run.stderr || "Could not set the videos to start with the slide.");
}

/** Puts the original bytes back for pictures named on the slide. */
export async function restoreShapeImages(deck, namedFiles) {
  const slidePath = `${deck}.slide.xml`;
  const relPath = `${deck}.slide.rels`;
  await extractEntry(deck, "ppt/slides/slide1.xml", slidePath);
  await extractEntry(deck, "ppt/slides/_rels/slide1.xml.rels", relPath);
  const xml = await readFile(slidePath, "utf8");
  const rels = await readFile(relPath, "utf8");
  const shapes = [...xml.matchAll(/name="([^"]+)"[\s\S]{0,2500}?<a:blip r:embed="(rId\d+)"/g)].map((match) => ({ name: match[1], embed: match[2] }));
  const images = Object.fromEntries([...rels.matchAll(/Id="(rId\d+)"[^>]*Target="\.\.\/media\/([^"]+)"/g)].map((match) => [match[1], match[2]]));
  const restored = [];
  for (const item of namedFiles) {
    const shape = shapes.find((entry) => entry.name === item.name);
    const media = shape ? images[shape.embed] : null;
    if (!media) throw new Error(`No picture named ${item.name}.`);
    await restoreEmbeddedFile(deck, `ppt/media/${media}`, item.file);
    restored.push({ name: item.name, entry: `ppt/media/${media}` });
  }
  return restored;
}

export async function restoreEmbeddedFile(deck, entryName, sourcePath) {
  const script = `
param([string]$Deck, [string]$Entry, [string]$Source)
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::Open($Deck, [System.IO.Compression.ZipArchiveMode]::Update)
$current = $zip.GetEntry($Entry)
if ($current -eq $null) { $zip.Dispose(); throw "Missing $Entry" }
$current.Delete()
[void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $Source, $Entry, [System.IO.Compression.CompressionLevel]::Optimal)
$zip.Dispose()
Write-Output "restored"
`;
  const scriptPath = `${deck}.restore.ps1`;
  await writeFile(scriptPath, script);
  const run = await powershell(scriptPath, [deck, entryName, sourcePath]);
  if (run.code !== 0) throw new Error(run.stderr || `Could not restore ${entryName}`);
}

export async function listPackage(deck) {
  const script = `
param([string]$Deck)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($Deck)
$zip.Entries | ForEach-Object { Write-Output ($_.FullName + "|" + $_.Length) }
$zip.Dispose()
`;
  const scriptPath = `${deck}.list.ps1`;
  await writeFile(scriptPath, script);
  const run = await powershell(scriptPath, [deck]);
  if (run.code !== 0) throw new Error(run.stderr || "Could not read the package.");
  return run.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const split = line.lastIndexOf("|");
    return { name: line.slice(0, split), bytes: Number(line.slice(split + 1)) };
  });
}

export async function extractEntry(deck, entryName, dest) {
  const script = `
param([string]$Deck, [string]$Entry, [string]$Dest)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($Deck)
$zipEntry = $zip.GetEntry($Entry)
if ($zipEntry -eq $null) { $zip.Dispose(); throw "Missing $Entry" }
$stream = $zipEntry.Open()
$out = [System.IO.File]::Create($Dest)
$stream.CopyTo($out)
$out.Dispose()
$stream.Dispose()
$zip.Dispose()
`;
  const scriptPath = `${deck}.extract.ps1`;
  await writeFile(scriptPath, script);
  const run = await powershell(scriptPath, [deck, entryName, dest]);
  if (run.code !== 0) throw new Error(run.stderr || `Could not extract ${entryName}`);
}

export async function verifyEmbeddedImage(deck, entryName, expected) {
  const dest = `${deck}.${entryName.replaceAll("/", "-")}`;
  await extractEntry(deck, entryName, dest);
  const info = await sharp(dest).metadata();
  const bytes = await readFile(dest);
  const source = expected.source ? await readFile(expected.source) : null;
  return {
    entry: entryName,
    width: info.width,
    height: info.height,
    bytes: bytes.length,
    sha256: sha256(bytes),
    matchesDimensions: info.width === expected.width && info.height === expected.height,
    matchesSource: source ? sha256(bytes) === sha256(source) : null,
  };
}

export function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

/** Duration from the first mvhd atom. Returns seconds. */
export function mp4DurationSeconds(buffer) {
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    let size = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    if (size === 1 && offset + 16 <= buffer.length) size = Number(buffer.readBigUInt64BE(offset + 8));
    if (size < 8) break;
    if (type === "moov" || type === "trak" || type === "mdia") {
      const inner = mp4DurationSeconds(buffer.subarray(offset + 8, offset + size));
      if (inner) return inner;
    }
    if (type === "mvhd") {
      const version = buffer[offset + 8];
      if (version === 0) {
        const timescale = buffer.readUInt32BE(offset + 20);
        const duration = buffer.readUInt32BE(offset + 24);
        return timescale ? duration / timescale : 0;
      }
      const timescale = buffer.readUInt32BE(offset + 28);
      const duration = Number(buffer.readBigUInt64BE(offset + 32));
      return timescale ? duration / timescale : 0;
    }
    offset += size;
  }
  return 0;
}

function powershell(script, args) {
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args], { windowsHide: false });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}
