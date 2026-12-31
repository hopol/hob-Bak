// Run after `npm run build`: serves dist/web, opens the browser-only demo scenes (?mock=1)
// and records one flow per scene as timed screenshots; ffmpeg turns them into animated WebP
// files for the README. The mouse pointer and the click ripple are injected here only.
//
// Every clip is the whole Hob window (1440 × 900), laid on the light stage from readme-stage.mjs:
// gradient background, 4% margin, rounded corners and a soft shadow. Frames are captured at
// 2× (deviceScaleFactor) and encoded 1600px wide at 20fps.
//
//   CHROME_PATH=$(which google-chrome) node scripts/readme-animations.mjs              # record + encode
//   ... --lang=zh | --lang=en        only one language (default both, like readme-screenshots.mjs)
//   ... --only=cards,apps            only these scenes
//   ... --check                     reopen each file in a 1000px <img>, screenshot at 0/3/6/9s
//                                    into .scratch/v2/shots/336/
//   ... --readme                    render README.md and README.zh-CN.md at 1000px, full page
//
// Output: docs/screenshots/<scene>.webp (Chinese) and docs/screenshots/en/<scene>.webp (English).
import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { marked } from "marked";
import { tmpdir } from "node:os";
import { extname, join, relative, resolve, sep } from "node:path";
import { MORNING, renderStage, windowBox } from "./readme-stage.mjs";

const chrome = process.env.CHROME_PATH;
if (!chrome) throw new Error("Set CHROME_PATH to the Chrome or Chromium executable.");
const check = process.argv.includes("--check");
const readme = process.argv.includes("--readme");
const langArg = process.argv.find((arg) => arg.startsWith("--lang="))?.slice("--lang=".length) ?? "both";
if (!["zh", "en", "both"].includes(langArg)) throw new Error(`Unknown --lang: ${langArg}`);
const languages = langArg === "both" ? ["zh", "en"] : [langArg];
const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice("--only=".length).split(",");

const SHOTS = resolve(".scratch/v2/shots/336");
const ROOT = resolve("dist/web");
const SCALE = 2; // 抓帧倍数
const FPS = 20; // 目标帧率；文件超过 2MB 时依次降到 15、12
const BUNDLE_BUDGET = 2 * 1024 * 1024;
const CHECK_SECONDS = [0, 3, 6, 9];
const CHECK_WIDTH = 1000; // GitHub 正文的宽度
const VIEW = { width: 1440, height: 900 };

/** 编码的几档：先 20fps，超了降帧率，再降 WebP 质量。 */
const LADDER = [
  { fps: 20, quality: 80 },
  { fps: 15, quality: 80 },
  { fps: 15, quality: 70 },
  { fps: 12, quality: 68 },
];

/** 每段动图：等什么出现、怎么演。四段都录整个窗口。 */
const SCENES = {
  assistant: {
    scene: "readme-site-live",
    ready: async (page) => { await page.locator("textarea").first().waitFor(); },
    play: assistant,
  },
  cards: {
    scene: "readme-site-cards",
    ready: async (page, lang) => { await page.getByText(label(lang, "订位前确认三项", "Three things before I book"), { exact: true }).first().waitFor(); },
    play: cards,
  },
  apps: {
    scene: "readme-apps",
    ready: async (page, lang) => { await page.getByText(lang === "en" ? "Daily check-in" : "每日打卡", { exact: true }).first().waitFor(); },
    play: apps,
  },
  desktop: {
    scene: "readme-site-desktop",
    query: "&desktop=ready",
    ready: async (page) => { await page.locator(".now-screen .desktop-shot").waitFor(); },
    prepare: desktopPrepare,
    play: desktop,
  },
};

const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp", ".woff2": "font/woff2", ".woff": "font/woff" };

function serve(root) {
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      let path = resolve(root, `.${pathname}`);
      if (!path.startsWith(root + sep) && path !== root) throw new Error("bad path");
      if (pathname === "/") path = resolve(root, "index.html");
      const bytes = await readFile(path);
      res.writeHead(200, { "content-type": mime[extname(path)] ?? "application/octet-stream" });
      res.end(bytes);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", () => ok({ server, base: `http://127.0.0.1:${server.address().port}/` }));
  });
}

/** 录屏里看不到鼠标：画一个箭头指针，点下去时补一圈扩散的示意。只在录制脚本里注入。 */
async function installPointer(page) {
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.textContent = `
      #anim-cursor { position: fixed; left: 0; top: 0; width: 21px; height: 30px; opacity: 0; pointer-events: none; z-index: 2147483000;
        background: #14110f; clip-path: polygon(0 0, 0 100%, 28% 74%, 45% 100%, 58% 94%, 41% 69%, 100% 69%);
        filter: drop-shadow(0 0 1.2px #fff) drop-shadow(0 0 1.2px #fff) drop-shadow(0 1px 2px #0004); transition: transform 70ms linear, opacity 120ms linear; }
      #anim-ring { position: fixed; left: 0; top: 0; width: 48px; height: 48px; margin: -24px 0 0 -24px; border-radius: 50%; opacity: 0;
        border: 2px solid #14110f; background: #14110f14; pointer-events: none; z-index: 2147482999; }
      #anim-ring.hit { animation: anim-hit 460ms ease-out; }
      @keyframes anim-hit { from { opacity: .65; transform: scale(.3); } to { opacity: 0; transform: scale(1); } }
    `;
    document.head.append(style);
    const cursor = document.createElement("div");
    cursor.id = "anim-cursor";
    const ring = document.createElement("div");
    ring.id = "anim-ring";
    document.body.append(cursor, ring);
    const put = (x, y) => {
      cursor.style.transform = `translate(${x}px, ${y}px)`;
      cursor.style.opacity = "1";
    };
    addEventListener("mousemove", (event) => put(event.clientX, event.clientY), true);
    addEventListener("mousedown", (event) => {
      put(event.clientX, event.clientY);
      ring.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`;
      ring.classList.remove("hit");
      void ring.offsetWidth;
      ring.classList.add("hit");
    }, true);
  });
}

/** 指针沿着直线慢慢走，录下来才看得出是在移动，而不是瞬移。整窗下距离长，步子多一点。 */
async function glide(page, at, pointer, ms = 480) {
  const steps = 18;
  const from = { ...pointer };
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(from.x + ((at.x - from.x) * step) / steps, from.y + ((at.y - from.y) * step) / steps);
    await page.waitForTimeout(ms / steps);
  }
  pointer.x = at.x;
  pointer.y = at.y;
}

const centre = async (locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("element is not on screen");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

const label = (lang, zh, en) => (lang === "en" ? en : zh);

/** 每段动图共用的几个动作：滑过去点一下、打字。 */
function actions(page) {
  const pointer = { x: 700, y: 780 };
  const wait = (ms) => page.waitForTimeout(ms);
  const click = async (target, at = null) => {
    const point = at ?? (await centre(target));
    await glide(page, point, pointer);
    await wait(120);
    await page.mouse.down();
    await page.mouse.up();
  };
  const type = async (text, delay) => {
    for (const character of text) {
      await page.keyboard.type(character);
      await wait(delay);
    }
  };
  return { pointer, wait, click, type };
}

/** 主助手：用户一句话交给它 → 回一句并出任务卡 → 右栏实时过程在滚动 → 结果和要确认的问题回到对话 → 点「发送」。推进在 mock 的 sendMessage 里。 */
async function assistant({ page, lang }) {
  const { click, wait, type } = actions(page);
  const composer = page.locator("textarea").first();
  await wait(400);
  await click(composer);
  await wait(150);
  await type(label(lang, "三家摄影师的报价都在邮箱里，帮我比较一下，选一家。", "Three photography quotes are in my inbox. Compare them and pick one."), lang === "en" ? 15 : 40);
  await wait(200);
  await page.keyboard.press("Enter");
  const send = page.getByRole("button", { name: label(lang, "发送", "Send"), exact: true }).last();
  await page.getByText(label(lang, "回信草稿已写好，你同意后才会发送。", "The reply is drafted. It goes out only after you approve.")).first().waitFor();
  await wait(1800);
  await click(send);
  await wait(3000);
}

/** 对话里的卡片：点选、填空打字、提交，助手接着回复。 */
async function cards({ page, lang }) {
  const { click, wait } = actions(page);
  const optionB = page.getByRole("radio", { name: label(lang, "云麓小馆，菜式更多", "The Garden Room: bigger menu") });
  const optionA = page.getByRole("radio", { name: label(lang, "南巷家常菜，近，有包间", "Oak & Olive: close by, private room") });
  await wait(900);
  // A 本来就预选，点 B 再点回 A，才看得出选择在动
  await click(optionB);
  await wait(400);
  await click(optionA);
  await wait(350);
  await click(page.getByPlaceholder(label(lang, "例如：两位吃素", "e.g. two vegetarians")));
  await wait(150);
  await page.keyboard.type(label(lang, "两位吃素，靠窗更好", "Two vegetarians, near a window if possible"), { delay: lang === "en" ? 28 : 60 });
  await wait(250);
  await click(page.locator(".hc-date"));
  await wait(200);
  await page.keyboard.press("Escape");
  await wait(150);
  await page.keyboard.type("01152027", { delay: 70 });
  await wait(250);
  await click(page.getByRole("button", { name: label(lang, "提交", "Submit") }));
  await wait(2600);
}

/** 应用：点对话里的应用卡打开应用页，看到访问数据，「谁能打开」切到凭密钥，复制带密钥的链接。 */
async function apps({ page, lang }) {
  const { click, wait } = actions(page);
  await wait(900);
  await click(page.locator(".appcard").first());
  await wait(1300);
  await click(page.locator(".app-seg button").nth(1));
  await wait(1200);
  await click(page.getByRole("button", { name: label(lang, "复制带密钥的链接", "Copy link with key") }));
  await wait(2600);
}

/** 云桌面：右侧先放大，助手一行行点下载；接管以后页面停住，看一眼再交还，助手接着做。画面是 mock 里的账单页。 */
async function desktopPrepare({ page }) {
  await page.locator(".now-hit").first().hover();
  await page.locator(".now-acts .now-btn").first().click();
  await page.waitForTimeout(700);
  // 展开那一下要现加载云桌面那一块代码，第一次会空一拍，先演一遍再交还
  await take(page).click();
  await page.locator(".desktop-overlay .desktop-shot").waitFor();
  await page.locator(".desktop-bar .desktop-primary-btn").click();
  await page.locator(".desktop-bar .desktop-close-btn").click();
  await page.locator(".desktop-overlay").waitFor({ state: "detached" });
  await page.waitForTimeout(500);
}
const take = (page) => page.locator("button", { hasText: /^(接管|Take over)$/ }).first();

async function desktop({ page }) {
  const { click, wait, pointer } = actions(page);
  await wait(3600);
  const at = await centre(take(page));
  await glide(page, { x: at.x - 260, y: at.y + 260 }, pointer, 420);
  await click(take(page));
  await page.locator(".desktop-overlay .desktop-shot").waitFor();
  await wait(700);
  const shot = await page.locator(".desktop-overlay .desktop-shot").boundingBox();
  await glide(page, { x: shot.x + shot.width * 0.3, y: shot.y + shot.height * 0.55 }, pointer, 700);
  await wait(900);
  await click(page.locator(".desktop-bar .desktop-primary-btn"));
  await glide(page, { x: shot.x + shot.width * 0.5, y: shot.y + shot.height + 60 }, pointer, 500);
  await wait(3600);
}

async function record(browser, base, lang, name) {
  const spec = SCENES[name];
  const context = await browser.newContext({ viewport: VIEW, deviceScaleFactor: SCALE, timezoneId: MORNING, locale: lang === "en" ? "en-US" : "zh-CN" });
  await context.addInitScript(() => localStorage.setItem("hob.push-prompt-dismissed", "1"));
  await context.grantPermissions(["clipboard-read", "clipboard-write"]).catch(() => undefined);
  const page = await context.newPage();
  await page.goto(`${base}?mock=1&scene=${spec.scene}${lang === "en" ? "&lang=en" : ""}${spec.query ?? ""}`);
  await spec.ready(page, lang);
  await page.waitForTimeout(500);
  await installPointer(page);
  if (spec.prepare) await spec.prepare({ page, lang, browser });

  // 抓帧走 CDP 的 captureScreenshot：playwright 的 page.screenshot 整窗要 120ms 以上，
  // 这里 35ms 左右，20fps 的间隔取得到真帧，不用靠重复帧凑。帧是 2 倍的 JPEG，比 PNG 快也更小。
  const client = await context.newCDPSession(page);
  const frames = [];
  let stopped = false;
  const started = Date.now();
  const capture = (async () => {
    while (!stopped) {
      const at = Date.now() - started;
      const { data } = await client.send("Page.captureScreenshot", { format: "jpeg", quality: 90 });
      frames.push({ at, data });
    }
  })();
  try {
    await spec.play({ page, lang, browser });
  } finally {
    stopped = true;
    await capture;
  }
  const span = (Date.now() - started) / 1000;
  await context.close();
  return { frames, span };
}

/** 按固定间隔重新取样，录的时候偶尔慢一两帧也不会让整段忽快忽慢。 */
async function sampleFrames(frames, dir, fps) {
  await mkdir(dir, { recursive: true });
  const step = 1000 / fps;
  const end = frames.at(-1).at;
  let index = 0;
  let pick = 0;
  for (let time = 0; time <= end - step / 2; time += step) {
    while (pick + 1 < frames.length && frames[pick + 1].at <= time) pick += 1;
    await writeFile(join(dir, `f${String(index).padStart(4, "0")}.jpg`), Buffer.from(frames[pick].data, "base64"));
    index += 1;
  }
  return { count: index, seconds: Number((index / fps).toFixed(2)) };
}

function ffmpeg(args) {
  return new Promise((ok, fail) => {
    const child = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", ...args], { stdio: ["ignore", "ignore", "pipe"] });
    let error = "";
    child.stderr.on("data", (chunk) => (error += chunk));
    child.on("close", (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}\n${error.slice(-2000)}`))));
  });
}

/** 帧铺在舞台的窗口位置上，再用挖空窗口的 matte 盖一层，四角才圆、阴影才在。 */
async function encodeWebp(frames, file, stage, fps, quality, count) {
  await ffmpeg([
    "-y", "-framerate", String(fps), "-i", join(frames, "f%04d.jpg"),
    "-loop", "1", "-framerate", String(fps), "-i", stage.stage, "-loop", "1", "-framerate", String(fps), "-i", stage.matte,
    "-filter_complex",
    `[0:v]scale=${stage.width}:${stage.height}:flags=lanczos[frame];[1:v][frame]overlay=${stage.x}:${stage.y}[laid];[2:v][laid]overlay=0:0[out]`,
    "-map", "[out]", "-frames:v", String(count),
    "-c:v", "libwebp_anim", "-lossless", "0", "-quality", String(quality), "-compression_level", "6", "-method", "5",
    "-loop", "0", "-an", file,
  ]);
  return (await stat(file)).size;
}

/** 按 LADDER 依次试，超过 2MB 就降帧率、降质量。 */
async function encodeScene(frames, file, stage, dir, tag) {
  let result = null;
  for (const { fps, quality } of LADDER) {
    const work = join(dir, `${tag}-${fps}-${quality}`);
    const sampled = await sampleFrames(frames, work, fps);
    const size = await encodeWebp(work, file, stage, fps, quality, sampled.count);
    await rm(work, { recursive: true, force: true });
    result = { ...sampled, fps, quality, size };
    if (size <= BUNDLE_BUDGET) break;
    console.log(`  ${file}: ${kb(size)} at ${fps}fps/q${quality}, over 2MB, trying lower`);
  }
  return result;
}

/** 成品放进 <img>（1000px，和 GitHub 正文一样宽）里按秒截图，看动画是不是真的在播、每一步对不对。 */
async function freezeFrames(browser, base, src, prefix) {
  const page = await browser.newPage({ viewport: { width: CHECK_WIDTH + 40, height: 1400 }, deviceScaleFactor: 1 });
  await page.goto(`${base}.scratch/v2/shots/336/check.html`);
  await page.evaluate((src) => new Promise((ok) => {
    const img = document.getElementById("shot");
    img.onload = () => ok();
    img.src = src;
    if (img.complete && img.naturalWidth) ok();
  }), src);
  const started = Date.now();
  for (const second of CHECK_SECONDS) {
    await page.waitForTimeout(Math.max(0, started + second * 1000 - Date.now()));
    const path = resolve(SHOTS, `${prefix}-t${second}s.png`);
    await page.locator("#shot").screenshot({ path });
    console.log(`check ${path}: ${(await stat(path)).size} bytes`);
  }
  await page.close();
}

/** 用 marked 把两份 README 渲染成 HTML，1000px 整页截一张，看图片引用和新画面配不配。 */
async function renderReadmes(browser, base) {
  const page = await browser.newPage({ viewport: { width: CHECK_WIDTH, height: 1200 }, deviceScaleFactor: 1 });
  for (const [file, name] of [["README.zh-CN.md", "readme-zh"], ["README.md", "readme-en"]]) {
    const source = await readFile(resolve(file), "utf8");
    const body = await marked.parse(source);
    await page.setContent(`<!doctype html><meta charset="utf-8"><base href="${base}"><style>
      body { margin: 0; padding: 24px 0; width: ${CHECK_WIDTH}px; font: 16px/1.65 -apple-system,"Segoe UI","PingFang SC","Noto Sans SC",sans-serif; color: #1f2328; }
      .markdown-body { padding: 0 24px; }
      img { max-width: 100%; display: block; height: auto; }
      [align="center"] img { display: inline-block; vertical-align: middle; }
      h1,h2,h3 { line-height: 1.3; } table { border-collapse: collapse; } th,td { border: 1px solid #d1d9e0; padding: 4px 10px; }
      code { background: #f6f8fa; padding: .2em .4em; border-radius: 6px; font-size: 85%; }
      pre code { display: block; padding: 12px; overflow: auto; }
      blockquote { margin: 0; padding: 0 1em; color: #59636e; border-left: .25em solid #d1d9e0; }
      [align="center"] { text-align: center; }
    </style><div class="markdown-body">${body}</div>`, { waitUntil: "networkidle" });
    await page.evaluate(async () => {
      await Promise.all([...document.images].map((img) => img.decode().catch(() => undefined)));
      // 远程徽章可能连不上，别等太久
    });
    const path = resolve(SHOTS, `${name}.png`);
    await page.screenshot({ path, type: "png", fullPage: true });
    console.log(`readme ${path}: ${(await stat(path)).size} bytes`);
  }
  await page.close();
}

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;
const results = [];

let browser;
let framesDir;
let stageCleanup;
try {
  await mkdir(SHOTS, { recursive: true });
  const names = Object.keys(SCENES).filter((name) => !only || only.includes(name));
  // --check 时从仓库根目录托管：成品在 docs/screenshots 下，和 check.html 一起按相对路径取
  if (check) await writeFile(resolve(SHOTS, "check.html"), `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff}img{display:block;width:${CHECK_WIDTH}px}</style><img id="shot">`);
  const { server, base } = await serve(check || readme ? resolve(".") : ROOT);
  try {
    browser = await chromium.launch({ executablePath: chrome, args: ["--no-sandbox", "--disable-gpu"] });
    if (readme) {
      await renderReadmes(browser, base);
      names.length = 0;
    }
    let stage = null;
    for (const lang of languages) {
      const output = resolve(lang === "en" ? "docs/screenshots/en" : "docs/screenshots");
      if (!check && !readme) await mkdir(output, { recursive: true });
      for (const name of names) {
        const file = resolve(output, `${name}.webp`);
        if (check) {
          await stat(file).catch(() => { throw new Error(`${file} is missing: run the script without --check first`); });
          await freezeFrames(browser, base, `${base}${relative(resolve("."), file)}`, `${lang}-${name}`);
          continue;
        }
        const { frames, span } = await record(browser, base, lang, name);
        stage ??= await renderStage(browser, VIEW);
        stageCleanup = stage.cleanup;
        framesDir ??= await mkdtemp(join(tmpdir(), "hob-anim-"));
        const shot = await encodeScene(frames, file, stage, framesDir, `${lang}-${name}`);
        const { width, height } = windowBox(VIEW);
        results.push({ lang, name, file, canvas: stage.canvas, ...shot });
        console.log(`${file}: ${stage.canvas.width}x${stage.canvas.height} (window ${width}x${height}), ${shot.seconds}s, ${shot.fps}fps, ${shot.count} frames, ${kb(shot.size)}; captured ${(frames.length / span).toFixed(1)} fps`);
      }
    }
  } finally {
    await new Promise((ok) => server.close(ok));
  }
  if (!check && !readme) {
    console.log("\n| file | size | duration | fps | bytes |\n|---|---|---|---|---|");
    for (const row of results) console.log(`| ${row.file} | ${row.canvas.width} × ${row.canvas.height} | ${row.seconds}s | ${row.fps} | ${row.size} |`);
  }
} finally {
  await browser?.close();
  if (framesDir) await rm(framesDir, { recursive: true, force: true });
  await stageCleanup?.();
  await rm(resolve(SHOTS, "check.html"), { force: true });
}
