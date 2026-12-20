import {
  CONNECTING_SPLASH_EARTH_DATA_URI,
  CONNECTING_SPLASH_LORA_WOFF2_DATA_URI,
} from "./ConnectingSplashAssets.ts";

export const CONNECTING_SPLASH_BACKGROUND_COLOR = "#000000";
export const CONNECTING_SPLASH_LAUNCH_TIMEOUT_MS = 600;
export const CONNECTING_SPLASH_READY_SCRIPT = "window.__baseSplashReady?.()";
export const CONNECTING_SPLASH_LAUNCH_SCRIPT = "window.__baseSplashLaunch?.()";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

// Independent of the server, renderer bundle, and saved appearance profile.
export function buildConnectingSplashHtml(input: {
  readonly productName: string;
  readonly wsl: boolean;
}): string {
  const productName = escapeHtml(input.productName);
  const message = input.wsl ? "Waiting for the WSL server…" : "Waiting for the local server…";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:">
<style>
  @font-face {
    font-family: "BaseSplashLora";
    src: url("${CONNECTING_SPLASH_LORA_WOFF2_DATA_URI}") format("woff2");
    font-weight: 400;
    font-style: normal;
    font-display: block;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: ${CONNECTING_SPLASH_BACKGROUND_COLOR};
    color: #efeee9;
    user-select: none;
    -webkit-app-region: drag;
    -webkit-font-smoothing: antialiased;
  }
  main {
    position: relative;
    width: 100%;
    height: 100%;
    display: grid;
    place-items: center;
    overflow: hidden;
  }
  .earth-layer {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    pointer-events: none;
  }
  .earth-layer canvas {
    width: 188px;
    height: 188px;
    display: block;
    transform: translateY(23px);
  }
  h1 {
    position: relative;
    z-index: 2;
    margin: 0;
    font-family: "BaseSplashLora", Georgia, serif;
    font-size: 36px;
    font-weight: 400;
    letter-spacing: -0.018em;
    line-height: 1;
    color: #efeee9;
    opacity: 0;
    transform: scale(0.975);
    transform-origin: 50% 50%;
    will-change: transform, opacity;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
  @media (prefers-reduced-motion: reduce) {
    .earth-layer { opacity: 0.45; }
    h1 { opacity: 1; transform: none; }
  }
</style>
</head>
<body>
<img id="earth-src" src="${CONNECTING_SPLASH_EARTH_DATA_URI}" alt="" style="display:none">
<main>
  <div class="earth-layer"><canvas id="earth-cv"></canvas></div>
  <h1 id="wordmark">${productName}</h1>
  <p class="sr-only" role="status">${message}</p>
</main>
<script>
(() => {
  const img = document.getElementById("earth-src");
  const cv = document.getElementById("earth-cv");
  const wordmark = document.getElementById("wordmark");
  const reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Measured 3D sphere center, radius, and solar light vector of assets/base/base-universal-1024.png
  const CX = 0.5056, CY = 0.6167, R = 0.3722;
  const TILT = 17 * Math.PI / 180;
  const SIN_T = Math.sin(TILT), COS_T = Math.cos(TILT);
  const ELEV0 = 70 * Math.PI / 180;
  const L0X = Math.sin(ELEV0) * SIN_T;
  const L0Y = -Math.sin(ELEV0) * COS_T;
  const L0Z = Math.cos(ELEV0);

  const S = 260;
  const work = document.createElement("canvas");
  work.width = S;
  work.height = S;
  const wctx = work.getContext("2d", { willReadFrequently: true });
  cv.width = S;
  cv.height = S;
  const ctx = cv.getContext("2d");

  let outImg = null;
  let pixels = null;
  let lastRenderedP = -1;

  function illum(d) {
    const tw = Math.max(0, Math.min(1, (d + 0.065) / 0.34));
    const smooth = tw * tw * (3 - 2 * tw);
    const lambert = Math.max(0, d);
    return smooth * (0.20 + 0.80 * Math.pow(lambert, 0.58));
  }

  function prepareEarth() {
    wctx.clearRect(0, 0, S, S);
    wctx.drawImage(img, 0, 0, S, S);
    const data = wctx.getImageData(0, 0, S, S).data;
    outImg = wctx.createImageData(S, S);
    const cx = CX * S, cy = CY * S, r = R * S;
    const list = [];

    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const idx = (y * S + x) * 4;
        const cr = data[idx], cg = data[idx + 1], cb = data[idx + 2];
        if (cr + cg + cb < 4) continue;
        let nx = (x - cx) / r, ny = (y - cy) / r;
        const rr = nx * nx + ny * ny;
        let nz = 0;
        if (rr < 1) {
          nz = Math.sqrt(1 - rr);
        } else {
          const inv = 1 / Math.sqrt(rr);
          nx *= inv;
          ny *= inv;
          nz = 0;
        }
        const d0 = nx * L0X + ny * L0Y + nz * L0Z;
        const i0 = Math.max(0.02, illum(d0));
        const limb = Math.pow(1 - nz, 2.2);
        list.push({ idx, nx, ny, nz, cr, cg, cb, i0, limb });
      }
    }
    pixels = list;
  }

  function renderEarthSetting(p) {
    if (!pixels) return;
    if (Math.abs(p - lastRenderedP) < 0.0005) return;
    lastRenderedP = p;

    if (p >= 1) {
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, S, S);
      return;
    }

    const elev = ELEV0 + p * (Math.PI - ELEV0);
    const se = Math.sin(elev);
    const lx = se * SIN_T, ly = -se * COS_T, lz = Math.cos(elev);
    const out = outImg.data;
    out.fill(0);

    for (let k = 0, n = pixels.length; k < n; k++) {
      const px = pixels[k];
      const dt = px.nx * lx + px.ny * ly + px.nz * lz;
      const it = illum(dt);
      let f = it / px.i0;
      if (f > 1) f = 1;

      const sunSide = Math.max(0, px.nx * SIN_T - px.ny * COS_T);
      const rimGate = Math.max(0, 1 - Math.abs(elev - Math.PI * 0.90) / 0.32);
      const limbBlue = px.limb * Math.pow(sunSide, 3) * rimGate * 0.24;

      if (f <= 0.002 && limbBlue <= 0.002) continue;

      const tw = Math.max(0, Math.min(1, (0.38 - f) / 0.38));
      const rf = f * (1 - 0.16 * tw);
      const gf = f * (1 - 0.05 * tw);
      const bf = Math.min(1, f * (1 + 0.12 * tw));

      const i = px.idx;
      out[i]     = Math.min(255, (px.cr * rf + 28 * limbBlue + 0.5) | 0);
      out[i + 1] = Math.min(255, (px.cg * gf + 115 * limbBlue + 0.5) | 0);
      out[i + 2] = Math.min(255, (px.cb * bf + 230 * limbBlue + 0.5) | 0);
      out[i + 3] = 255;
    }
    wctx.putImageData(outImg, 0, 0);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, S, S);
    ctx.drawImage(work, 0, 0, S, S);
  }

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function smoothstep(a, b, x) {
    const t = clamp01((x - a) / (b - a));
    return t * t * (3 - 2 * t);
  }
  function easeInOutCubic(t) {
    return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  }

  const DUSK_MS = 2200;
  const PUSH_MS = 340;

  let state = "dusk";
  let stateStart = 0;
  let lastTs = 0;
  let earthProgress = 0;
  let duskSpeedMult = 1;
  let rafScheduled = false;
  let launchPromise = null;
  let resolveLaunch = null;
  let pushStartOpacity = 1;
  let pushStartEarthP = 1;

  function scheduleFrame() {
    if (rafScheduled) return;
    rafScheduled = true;
    requestAnimationFrame(step);
  }

  window.__baseSplashReady = () => {
    if (reducedMotion || state !== "dusk") return;
    duskSpeedMult = Math.max(duskSpeedMult, 3.2);
  };

  window.__baseSplashLaunch = () => {
    if (reducedMotion) return Promise.resolve();
    if (launchPromise) return launchPromise;
    launchPromise = new Promise((resolve) => {
      resolveLaunch = resolve;
      state = "push";
      stateStart = performance.now();
      pushStartOpacity = Number(wordmark.style.opacity || 0);
      pushStartEarthP = earthProgress;
      scheduleFrame();
    });
    return launchPromise;
  };

  function step(ts) {
    rafScheduled = false;
    if (!lastTs) {
      lastTs = ts;
      stateStart = ts;
    }
    const dt = Math.min(48, ts - lastTs);
    lastTs = ts;

    if (state === "dusk") {
      earthProgress = Math.min(1, earthProgress + (dt * duskSpeedMult) / DUSK_MS);
      const p = Math.pow(easeInOutCubic(earthProgress), 0.92);
      renderEarthSetting(p);

      // Clean, crisp emergence with zero blur as Earth nears darkness
      const fade = smoothstep(0.62, 0.97, earthProgress);
      wordmark.style.opacity = fade.toFixed(3);
      wordmark.style.transform = "scale(" + (0.975 + 0.025 * fade).toFixed(4) + ")";

      if (earthProgress >= 1) {
        state = "hold";
        stateStart = ts;
        wordmark.style.opacity = "1";
        wordmark.style.transform = "scale(1)";
      }
      scheduleFrame();
    } else if (state === "hold") {
      const elapsed = ts - stateStart;
      const breath = 0.92 + 0.08 * Math.cos(elapsed * 0.0024);
      wordmark.style.opacity = breath.toFixed(3);
      scheduleFrame();
    } else if (state === "push") {
      const u = clamp01((ts - stateStart) / PUSH_MS);
      // If server booted before dusk finished, sweep remaining dusk out cleanly in the first 30%
      if (pushStartEarthP < 1) {
        const ep = pushStartEarthP + (1 - pushStartEarthP) * smoothstep(0, 0.30, u);
        renderEarthSetting(Math.pow(easeInOutCubic(ep), 0.92));
      }
      // Clean push: crisp optical scale push-in toward the viewer, zero blur
      const accel = Math.pow(u, 2.2);
      const sc = 1 + accel * 5.5;
      const fadeIn = pushStartOpacity < 1 ? pushStartOpacity + (1 - pushStartOpacity) * smoothstep(0, 0.20, u) : 1;
      const fadeOut = 1 - smoothstep(0.55, 0.96, u);
      wordmark.style.transform = "scale(" + sc.toFixed(3) + ")";
      wordmark.style.opacity = (fadeIn * fadeOut).toFixed(3);

      if (u >= 0.96) {
        wordmark.style.opacity = "0";
        if (resolveLaunch) {
          const done = resolveLaunch;
          resolveLaunch = null;
          done();
        }
        return;
      }
      scheduleFrame();
    }
  }

  function start() {
    prepareEarth();
    if (reducedMotion) {
      renderEarthSetting(0);
      return;
    }
    renderEarthSetting(0);
    scheduleFrame();
  }

  if (img.complete && img.naturalWidth > 0) start();
  else img.addEventListener("load", start, { once: true });
})();
</script>
</body>
</html>`;
}

export function buildConnectingSplashDataUrl(input: {
  readonly productName: string;
  readonly wsl: boolean;
}): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(buildConnectingSplashHtml(input))}`;
}
