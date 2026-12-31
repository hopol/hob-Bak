// The living wallpaper: a small pixel landscape whose sky follows the local time, with the Hob flame sitting by its camp.
// Everything is drawn on one low-resolution canvas that the browser scales up without smoothing.

const FLAME = [
  "......k.....",
  ".....kok....",
  ".....kook...",
  "..k.koook...",
  ".kokoooook..",
  ".kooooooook.",
  "kooyyyyyyook",
  "koyyeyyeyyok",
  "koyyeyyeyyok",
  "koyyyyyyyyok",
  ".kooyyyyook.",
  "..kkkkkkkk..",
];
const FLAME_PAL = { k: "#40261a", o: "#ff7a2e", y: "#ffcf4a", e: "#40261a" };
const TENT = [
  "..........l..........",
  ".........lld.........",
  "........lllkd........",
  ".......lllkkdd.......",
  "......llllkkddd......",
  ".....llllkkkkddd.....",
  "....lllllkkkkdddd....",
  "...llllllkkkkddddd...",
  "..lllllllkkkkdddddd..",
  ".lllllllkkkkkkdddddd.",
  "llllllllkkkkkkddddddd",
];
const DIGITS = {
  0: ["111", "101", "101", "101", "111"], 1: ["110", "010", "010", "010", "111"], 2: ["111", "001", "111", "100", "111"], 3: ["111", "001", "111", "001", "111"], 4: ["101", "101", "111", "001", "001"],
  5: ["111", "100", "111", "001", "111"], 6: ["111", "100", "111", "101", "111"], 7: ["111", "001", "001", "010", "010"], 8: ["111", "101", "111", "101", "111"], 9: ["111", "101", "111", "001", "111"], ":": ["0", "1", "0", "1", "0"],
};

// hour -> colours: sky (top, middle, horizon), mountains (far, near), forest, grass, haze strength
const HOURS = [
  [0, "#0a0f2c", "#161d47", "#2e3468", "#232a58", "#1a2048", "#0f1431", "#141c33"],
  [4.5, "#121846", "#2f2f6b", "#6a4a80", "#2f3266", "#232552", "#141838", "#18203a"],
  [6, "#3d4a94", "#c97a92", "#ffc08a", "#7d6a9c", "#584f80", "#2c3358", "#35494f"],
  [8, "#5aa5e6", "#a5d5f2", "#f3ecd6", "#9bb8d2", "#6f9db4", "#386b5c", "#5f9f5b"],
  [12, "#3f95e2", "#80c5f3", "#d6eff6", "#93b8d8", "#699fbf", "#33705a", "#69b058"],
  [16, "#4a98de", "#93c8ea", "#fbe5bd", "#9ab0cc", "#7291b0", "#3a6b58", "#73a552"],
  [18.3, "#4b4391", "#d86c86", "#ffb262", "#80568a", "#5a3f70", "#2e2850", "#3e3a52"],
  [19.8, "#1c1f56", "#50408a", "#c0688c", "#43386f", "#302a5a", "#1a1b3e", "#20243f"],
  [21.5, "#0c1132", "#1a2150", "#3a3b74", "#272d5e", "#1c224c", "#101535", "#151d36"],
  [24, "#0a0f2c", "#161d47", "#2e3468", "#232a58", "#1a2048", "#0f1431", "#141c33"],
];
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const css = (c) => `rgb(${c.map(Math.round).join(",")})`;

function paletteAt(hour) {
  const next = HOURS.findIndex((row) => row[0] > hour);
  const b = HOURS[next < 0 ? HOURS.length - 1 : next];
  const a = HOURS[Math.max(0, (next < 0 ? HOURS.length : next) - 1)];
  const t = b[0] === a[0] ? 0 : (hour - a[0]) / (b[0] - a[0]);
  const [top, mid, low, far, near, forest, grass] = a.slice(1).map((c, i) => mix(rgb(c), rgb(b[i + 1]), t));
  const light = (low[0] * 0.3 + low[1] * 0.6 + low[2] * 0.1) / 255;
  return { top, mid, low, far, near, forest, grass, night: Math.max(0, Math.min(1, (0.62 - light) / 0.36)) };
}

// small deterministic noise, so the landscape looks the same on every visit
const hash = (n) => { const x = Math.sin(n * 127.1) * 43758.5453; return x - Math.floor(x); };
function ridge(x, seed, size, rough) {
  let y = 0; let amp = 1; let sum = 0;
  for (let o = 0; o < 4; o++) {
    const p = x / size + seed * 17 + o * 31; const i = Math.floor(p); const f = p - i;
    y += (hash(i) + (hash(i + 1) - hash(i)) * f) * amp;
    sum += amp; amp *= rough; size /= 2;
  }
  return y / sum;
}

const FIXED = { "camp-day": 10.5, "camp-sunset": 18.3, "camp-night": 23 };

export function createScene(canvas, { onLayout, size } = {}) {
  const ctx = canvas.getContext("2d");
  const back = document.createElement("canvas");
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let mode = "camp"; let clock = true; let on = false;
  let W = 0; let H = 0; let S = 4; let pal = null; let fire = null; let ground = 0; let drawnAt = -1;
  let frame = 0; let timer = 0; let sparks = []; let comet = null; let look = 0; let hungry = false; let gulp = 0; let blink = 0;

  const hourNow = () => FIXED[mode] ?? (() => { const d = new Date(); return d.getHours() + d.getMinutes() / 60; })();

  function resize() {
    const box = size || canvas.parentElement.getBoundingClientRect();
    if (!box.width || !box.height) return;
    S = Math.max(2, Math.round(Math.min(box.height / 230, box.width / 130)));
    W = Math.ceil(box.width / S); H = Math.ceil(box.height / S);
    canvas.width = back.width = W; canvas.height = back.height = H;
    canvas.style.width = `${W * S}px`; canvas.style.height = `${H * S}px`;
    ground = Math.round(H * 0.8);
    const phone = !size && box.width <= 768;
    fire = { x: phone ? Math.round(W / 2 - 6) : Math.round(W * 0.76), y: ground + Math.round(phone ? H * 0.005 : H * 0.02) };
    onLayout?.({ left: fire.x * S, top: (fire.y - 11) * S, size: 12 * S });
    paintBack(); paint();
  }

  function paintBack() {
    const hour = hourNow();
    pal = paletteAt(hour); drawnAt = Math.floor(hour * 60);
    const g = back.getContext("2d"); const img = g.createImageData(W, H); const d = img.data;
    const put = (x, y, c) => { if (x < 0 || y < 0 || x >= W || y >= H) return; const i = (y * W + x) * 4; d[i] = c[0]; d[i + 1] = c[1]; d[i + 2] = c[2]; d[i + 3] = 255; };
    // sky: a few flat bands, dithered into each other
    const sky = H * 0.72; const bands = 14;
    const at = (t) => (t < 0.55 ? mix(pal.top, pal.mid, t / 0.55) : mix(pal.mid, pal.low, (t - 0.55) / 0.45));
    const colors = Array.from({ length: bands + 1 }, (_, i) => at(i / bands));
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = Math.min(1, y / sky) * bands; const i = Math.min(bands - 1, Math.floor(v));
      put(x, y, colors[v - i > BAYER[(y & 3) * 4 + (x & 3)] ? i + 1 : i]);
    }
    // sun by day, moon by night, both travelling from left to right
    const day = hour >= 5.5 && hour < 19.2;
    const t = day ? (hour - 5.5) / 13.7 : ((hour < 5.5 ? hour + 24 : hour) - 19.2) / 10.3;
    const cx = Math.round(W * (0.12 + t * 0.76)); const cy = Math.round(H * (0.6 - Math.sin(Math.PI * t) * 0.44)); const r = Math.max(6, Math.round(H * 0.034));
    const disc = day ? mix(rgb("#fff6cf"), rgb("#ffd07a"), Math.min(1, Math.abs(t - 0.5) * 2)) : rgb("#f2efdc");
    for (let y = -r * 3; y <= r * 3; y++) for (let x = -r * 3; x <= r * 3; x++) {
      const dist = Math.hypot(x, y); const px = cx + x; const py = cy + y;
      if (px < 0 || py < 0 || px >= W || py >= H) continue;
      const i = (py * W + px) * 4; const under = [d[i], d[i + 1], d[i + 2]];
      if (dist <= r) {
        const crater = !day && ((x + 3) ** 2 + (y + 2) ** 2 < 5 || (x - 3) ** 2 + (y - 3) ** 2 < 3 || (x - 4) ** 2 + (y + 4) ** 2 < 2);
        put(px, py, crater ? mix(disc, pal.top, 0.22) : disc);
      } else {
        const glow = (1 - (dist - r) / (r * 2)) * (day ? 0.55 : 0.22);
        if (glow > 0) put(px, py, mix(under, disc, Math.round(glow * 4 + BAYER[(py & 3) * 4 + (px & 3)] - 0.5) / 4));
      }
    }
    // two mountain ranges: lit on one side, shaded on the other, snow on the far one
    const range = (seed, size, base, high, color, snow) => {
      const lift = (x) => Math.round(H * (base - ridge(x, seed, size, 0.5) * high));
      const lit = mix(color, pal.low, 0.24); const dark = mix(color, pal.top, 0.2);
      for (let x = 0; x < W; x++) {
        const y0 = lift(x); const slope = lift(x + 2) - lift(x - 2);
        for (let y = y0; y < ground + 4; y++) {
          const fold = hash(Math.floor((x + (y - y0) * (slope > 0 ? 0.6 : -0.6)) / 4) + seed * 91) > 0.55;
          let c = slope > 0 ? (fold ? lit : color) : (fold ? dark : color);
          if (snow && y - y0 < (H * (base - 0.56) - (y0 - H * 0.44)) * 0.35 + hash(x + seed) * 3) c = mix(slope > 0 ? lit : color, [255, 255, 255], (slope > 0 ? 0.75 : 0.45) * (1 - pal.night * 0.72));
          const mist = Math.max(0, (y - H * (base - 0.06)) / (H * 0.2));
          put(x, y, mist > BAYER[(y & 3) * 4 + (x & 3)] ? mix(c, pal.low, 0.16) : c);
        }
      }
    };
    range(3, 74, 0.74, 0.36, pal.far, true);
    range(8, 46, 0.78, 0.2, pal.near, false);
    // forest edge
    for (let k = 0, x = -4; x < W + 6; k++) {
      const h = Math.round(H * (0.05 + hash(k + 5) * 0.075)); const foot = ground + 2 + Math.round(hash(k * 3) * 2);
      const tone = mix(pal.forest, pal.near, hash(k * 7) * 0.35);
      for (let y = 0; y < h; y++) {
        const tier = (y % 5) / 5; const half = Math.floor((y / h) * h * 0.26 + tier * 1.8);
        for (let dx = -half; dx <= half; dx++) put(x + dx, foot - h + y, dx > half * 0.3 ? mix(tone, pal.top, 0.18) : tone);
      }
      x += 3 + Math.floor(hash(k + 40) * 7);
    }
    // meadow
    const deep = mix(pal.grass, pal.forest, 0.55); const shine = mix(pal.grass, pal.low, 0.22);
    for (let x = 0; x < W; x++) {
      const y0 = ground + Math.round(Math.sin(x / 23) * 1.6 + Math.sin(x / 9) * 0.8);
      for (let y = y0; y < H; y++) {
        const depth = (y - ground) / (H - ground);
        put(x, y, y === y0 ? shine : depth > BAYER[(y & 3) * 4 + (x & 3)] * 1.5 ? deep : pal.grass);
      }
      if (hash(x * 1.7) > 0.8) for (let j = 0; j < 1 + hash(x) * 2; j++) put(x, y0 - 1 - j, pal.grass);
    }
    for (let k = 0; k < W / 5; k++) { // tufts and flowers
      const x = Math.floor(hash(k + 900) * W); const y = Math.round(ground + 5 + hash(k + 700) * (H - ground - 8));
      put(x, y, shine); put(x + 1, y - 1, shine); put(x + 2, y, shine);
      if (k % 6 === 0) put(x + 1, y - 2, mix(rgb(k % 12 ? "#ffd86b" : "#ff9db0"), pal.top, pal.night * 0.65));
    }
    // camp: tent and a log
    const art = (rows, x, y, colors) => rows.forEach((row, j) => [...row].forEach((ch, i) => { if (colors[ch]) put(x + i, y + j, colors[ch]); }));
    const shade = (hex) => mix(rgb(hex), pal.top, pal.night * 0.5);
    art(TENT, fire.x + (W < 160 ? 17 : 24), fire.y - 11, { l: shade("#f2e3c4"), d: shade("#c9a77b"), k: mix(rgb("#5a3a26"), rgb("#ff9a45"), pal.night * 0.5) });
    for (let i = -2; i < 14; i++) { put(fire.x + i, fire.y + 1, shade(i % 5 === 0 ? "#8a5b3a" : "#6d452b")); put(fire.x + i, fire.y + 2, shade("#4d2f1e")); }
    // firelight on the ground
    if (pal.night > 0.1) for (let y = fire.y - 6; y < Math.min(H, fire.y + 22); y++) for (let x = fire.x - 34; x < fire.x + 46; x++) {
      if (x < 0 || x >= W || y < ground - 2) continue;
      const dist = Math.hypot((x - fire.x - 6) / 1.8, y - fire.y); const i = (y * W + x) * 4;
      const glow = (1 - dist / 22) * pal.night * 0.5;
      if (glow > 0) put(x, y, mix([d[i], d[i + 1], d[i + 2]], rgb("#ff9a4a"), Math.round(glow * 5 + BAYER[(y & 3) * 4 + (x & 3)] - 0.5) / 5));
    }
    g.putImageData(img, 0, 0);
    if (!size) document.body.dataset.sky = pal.night > 0.4 ? "dark" : "light";
  }

  function paint() {
    if (!W) return;
    ctx.drawImage(back, 0, 0);
    const dot = (x, y, color, w = 1, h = 1) => { ctx.fillStyle = color; ctx.fillRect(Math.round(x), Math.round(y), w, h); };
    if (pal.night > 0.05) for (let i = 0; i < 90; i++) {
      const x = Math.floor(hash(i + 11) * W); const y = Math.floor(hash(i + 57) ** 1.5 * H * 0.5);
      const beat = 0.35 + 0.65 * Math.abs(Math.sin(frame / (9 + hash(i) * 14) + i));
      dot(x, y, `rgba(255,248,226,${(beat * pal.night * (0.45 + hash(i + 3) * 0.55)).toFixed(2)})`);
      if (i % 17 === 0 && beat > 0.8) { dot(x - 1, y, `rgba(255,248,226,${pal.night * 0.35})`, 3); dot(x, y - 1, `rgba(255,248,226,${pal.night * 0.35})`, 1, 3); }
    }
    // clouds
    const white = css(mix(mix(pal.low, [255, 255, 255], 0.62), pal.mid, pal.night * 0.85)); const under = css(mix(mix(pal.low, [255, 255, 255], 0.25), pal.mid, 0.25 + pal.night * 0.65));
    for (let i = 0; i < 4; i++) {
      const w = 22 + hash(i + 2) * 22; const span = W + w * 2;
      const x = ((hash(i + 60) * span + frame * (0.012 + hash(i) * 0.014)) % span) - w; const y = H * (0.12 + hash(i + 8) * 0.24);
      dot(x, y, white, w, 3); dot(x + w * 0.18, y - 2, white, w * 0.56, 2); dot(x + w * 0.34, y - 4, white, w * 0.26, 2); dot(x + 3, y + 3, under, w - 7, 1);
    }
    if (clock) paintClock(dot);
    if (comet) { for (let i = 0; i < 9; i++) dot(comet.x - i * 1.6, comet.y - i * 0.8, `rgba(255,250,230,${(1 - i / 9) * 0.9})`); }
    // smoke and sparks
    for (const s of sparks) dot(s.x, s.y, s.c);
    paintFlame(dot);
    // fireflies
    if (pal.night > 0.4) for (let i = 0; i < 9; i++) {
      const glow = Math.sin(frame / (12 + i) + i * 2); if (glow < 0.2) continue;
      dot(hash(i + 300) * W + Math.sin(frame / 30 + i) * 7, ground - 3 + hash(i + 310) * (H - ground) * 0.7 + Math.cos(frame / 22 + i) * 4, `rgba(222,255,140,${glow.toFixed(2)})`);
    }
  }

  function paintClock(dot) {
    const now = new Date(); const text = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    const phone = !size && W * S <= 768; const px = Math.max(3, Math.round(W / (phone ? 44 : 120))); const glyphs = [...text].map((ch) => DIGITS[ch]);
    const wide = glyphs.reduce((n, g) => n + (g[0].length + 1) * px, -px);
    let x = phone ? Math.round((W - wide) / 2) : Math.round(W * 0.955 - wide); const y = Math.round(H * (phone ? 0.085 : 0.085));
    for (const glyph of glyphs) {
      const colon = glyph[0].length === 1 && frame % 16 > 9;
      glyph.forEach((row, j) => [...row].forEach((bit, i) => { if (bit === "1") { dot(x + i * px, y + j * px + 1, "rgba(20,20,50,.14)", px, px); } }));
      glyph.forEach((row, j) => [...row].forEach((bit, i) => { if (bit === "1") { dot(x + i * px, y + j * px, colon ? "rgba(255,255,255,.5)" : "rgba(255,255,255,.94)", px, px); } }));
      x += (glyph[0].length + 1) * px;
    }
  }

  function paintFlame(dot) {
    const sway = [0, 0, 1, 1, 0, 0, -1, -1][Math.floor(frame / 3) % 8]; const big = hungry || gulp > 0; const shut = blink > 0 && !hungry;
    FLAME.forEach((row, j) => [...row].forEach((ch, i) => {
      if (ch === ".") return;
      let color = FLAME_PAL[ch]; const lean = j < 4 ? sway : j < 6 ? Math.trunc(sway / 2) : 0;
      if (ch === "e") color = FLAME_PAL.y;
      dot(fire.x + i + lean, fire.y - 11 + j - (big && j < 6 ? 1 : 0), color);
      if (big && j === 6) dot(fire.x + i, fire.y - 11 + j - 1, FLAME_PAL.o);
    }));
    if (big) { dot(fire.x, fire.y - 6, FLAME_PAL.k); dot(fire.x + 11, fire.y - 6, FLAME_PAL.k); }
    const ex = fire.x + look; const ey = fire.y - 4;
    for (const x of [4, 7]) shut ? dot(ex + x, ey + 1, FLAME_PAL.e) : dot(ex + x, ey, FLAME_PAL.e, 1, 2);
    if (hungry) dot(fire.x + 5, fire.y - 2, FLAME_PAL.e, 2, 2);
    else if (gulp > 0) dot(fire.x + 4 + (gulp % 2), fire.y - 2, FLAME_PAL.e, 3, 1);
  }

  function burst(count, force = 1) {
    for (let i = 0; i < count; i++) sparks.push({ x: fire.x + 3 + Math.random() * 6, y: fire.y - 9, vx: (Math.random() - 0.5) * 0.9 * force, vy: -0.6 - Math.random() * 0.9 * force, life: 14 + Math.random() * 16, c: ["#ffcf4a", "#ff9a3c", "#ff7a2e", "#fff1b8"][i % 4] });
  }

  function tick() {
    if (document.hidden || !on) return;
    frame++;
    if (frame % 7 === 0) burst(1, 0.5);
    sparks = sparks.filter((s) => { s.x += s.vx + Math.sin(frame / 4 + s.y) * 0.2; s.y += s.vy; s.life--; return s.life > 0; });
    blink = blink > 0 ? blink - 1 : Math.random() < 0.02 ? 2 : 0;
    if (gulp > 0) gulp--;
    if (comet) { comet.x += 5; comet.y += 2.5; if (comet.x > W + 20 || comet.y > H * 0.5) comet = null; }
    else if (pal.night > 0.7 && Math.random() < 0.0012) comet = { x: Math.random() * W * 0.6, y: H * 0.05 + Math.random() * 20 };
    if (Math.floor(hourNow() * 60) !== drawnAt) paintBack();
    paint();
  }

  const restart = () => { clearInterval(timer); timer = setInterval(calm.matches ? () => { if (on && !document.hidden) { if (Math.floor(hourNow() * 60) !== drawnAt) paintBack(); paint(); } } : tick, calm.matches ? 20000 : 110); };
  if (size) return { set(next) { mode = next; clock = false; resize(); } }; // a still picture
  calm.addEventListener("change", restart); restart();
  new ResizeObserver(resize).observe(canvas.parentElement);
  addEventListener("pointermove", (e) => {
    if (!fire) return;
    const dx = e.clientX - (fire.x + 6) * S; look = Math.abs(dx) < 30 ? 0 : dx > 0 ? 1 : -1;
  }, { passive: true });

  return {
    set(next, showClock) { on = next.startsWith("camp"); canvas.hidden = !on; mode = next; clock = showClock; if (on) { resize(); } },
    hungry(v) { hungry = v; },
    eat() { hungry = false; gulp = 12; burst(26, 1.5); },
    poke() { burst(12); blink = 3; },
  };
}

/** A small still picture of one setting, for the wallpaper list. The one that follows the time shows day and night. */
export function sceneThumb(mode) {
  const draw = (name) => { const canvas = document.createElement("canvas"); createScene(canvas, { size: { width: 640, height: 400 } }).set(name); return canvas; };
  const canvas = draw(mode === "camp" ? "camp-day" : mode);
  if (mode === "camp") {
    const ctx = canvas.getContext("2d"); const { width: w, height: h } = canvas;
    ctx.beginPath(); ctx.moveTo(w * 0.62, 0); ctx.lineTo(w, 0); ctx.lineTo(w, h); ctx.lineTo(w * 0.38, h); ctx.clip();
    ctx.drawImage(draw("camp-night"), 0, 0);
  }
  return canvas.toDataURL();
}
