/**
 * Short diagnostic recording: navigation, a canvas simulation, and moving geometry.
 * The page is a local fixture. It is not the project walkthrough.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm, writeFile, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer from "puppeteer-core";
import { CHROME_CANDIDATES } from "../export/capture.mjs";
import { recordingProfile } from "../shared/recording.mjs";

export async function recordFixture({ ffmpeg, profileName = "panoramic", frames = 30 }) {
  const profile = recordingProfile(profileName);
  const dir = await mkdtemp(path.join(tmpdir(), "lm-record-"));
  const html = path.join(dir, "index.html");
  await writeFile(html, fixtureHtml());
  const browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || CHROME_CANDIDATES.find((candidate) => existsSync(candidate)),
    headless: true,
    args: ["--hide-scrollbars", `--window-size=${profile.width},${profile.height + 80}`],
  });
  const started = Date.now();
  const shots = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: profile.width, height: profile.height, deviceScaleFactor: 1 });
    await page.goto(`file:///${html.replace(/\\/g, "/")}`, { waitUntil: "load" });
    for (let index = 0; index < frames; index += 1) {
      if (index === 8) await page.click("#next");
      shots.push(await page.screenshot({ type: "jpeg", quality: 80 }));
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    await browser.close();
  }
  for (let index = 0; index < shots.length; index += 1) {
    await writeFile(path.join(dir, `frame-${String(index).padStart(4, "0")}.jpg`), shots[index]);
  }
  const output = path.join(dir, "fixture.mp4");
  await encode(ffmpeg, dir, output, profile.fps);
  const info = await stat(output);
  const probe = await ffprobe(ffmpeg, output);
  await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  return {
    profile,
    frames: shots.length,
    bytes: info.size,
    elapsedMs: Date.now() - started,
    memoryMb: Math.round(process.memoryUsage().rss / 1e6),
    probe,
    navigated: true,
  };
}

function encode(ffmpeg, dir, output, fps) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, [
      "-y", "-framerate", String(fps), "-i", path.join(dir, "frame-%04d.jpg"),
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", output,
    ], { stdio: "ignore" });
    child.on("error", reject);
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)));
  });
}

function ffprobe(ffmpeg, file) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ["-i", file], { stdio: ["ignore", "ignore", "pipe"] });
    let text = "";
    child.stderr.on("data", (chunk) => { text += chunk; });
    child.on("error", reject);
    child.on("exit", () => {
      const size = text.match(/(\d{3,5})x(\d{3,5})/);
      const fps = text.match(/(\d+(?:\.\d+)?) fps/);
      resolve({
        width: size ? Number(size[1]) : null,
        height: size ? Number(size[2]) : null,
        fps: fps ? Number(fps[1]) : null,
        playable: /Video: h264/.test(text),
      });
    });
  });
}

function fixtureHtml() {
  return `<!doctype html><meta charset="utf-8"><style>
    html,body{margin:0;background:#000;color:#fff;font:16px sans-serif}
    #stage{position:relative;width:100vw;height:100vh}
    canvas{width:70vw;height:80vh;display:block}
    #geom{position:absolute;right:8vw;top:20vh;width:12vw;height:12vw;background:#c77e5f;animation:move 1.2s linear infinite alternate}
    @keyframes move{from{transform:translateY(0)}to{transform:translateY(30vh)}}
    a{position:absolute;left:2vw;bottom:4vh;color:#49d7de}
  </style><div id="stage"><canvas id="sim"></canvas><div id="geom"></div>
  <a id="next" href="#b">Open section</a><p id="label">Section A</p></div>
  <script>
    document.getElementById("next").onclick=function(event){event.preventDefault();document.getElementById("label").textContent="Section B";};
    const canvas=document.getElementById("sim");
    const ctx=canvas.getContext("2d");
    const dots=Array.from({length:80},(_,i)=>({a:i/80*6.28,r:40+i%20}));
    function frame(t){
      const w=canvas.width=canvas.clientWidth,h=canvas.height=canvas.clientHeight;
      ctx.fillStyle="#061018";ctx.fillRect(0,0,w,h);
      ctx.strokeStyle="#49d7de";
      for(const dot of dots){
        const x=w*0.4+Math.cos(dot.a+t/400)*dot.r*3;
        const y=h*0.5+Math.sin(dot.a+t/400)*dot.r*2;
        ctx.beginPath();ctx.arc(x,y,2,0,6.28);ctx.stroke();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  </script>`;
}
