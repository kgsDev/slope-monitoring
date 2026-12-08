/**
 * KGS Landslide Monitoring Network — app.js
 * ArcGIS JS SDK 4.x  |  Chart.js  |  NOAA NEXRAD radar overlay
 *
 * Chart.js loaded dynamically after ArcGIS require() to avoid Dojo AMD conflict.
 * HTML markers use ArcGIS GraphicsLayer with SVG-based PictureMarkerSymbol so
 * they render inside the ArcGIS layer stack reliably.
 */

function loadChartJS() {
  // Chart.js UMD conflicts with Dojo's AMD loader — it gets intercepted and
  // window.Chart never gets set. Fix: use a temporary alias trick to shield
  // the global define from Dojo, then restore it after loading.
  if (window._chartReady) return Promise.resolve();

  return new Promise((resolve, reject) => {
    // Temporarily disable AMD define so Chart.js registers as a global
    const savedDefine = window.define;
    window.define = undefined;

    const s1 = document.createElement("script");
    s1.src = "https://cdn.jsdelivr.net/npm/chart.js@4.4.2/dist/chart.umd.min.js";
    s1.onload = () => {
      const s2 = document.createElement("script");
      s2.src = "https://cdn.jsdelivr.net/npm/chartjs-adapter-date-fns@3.0.0/dist/chartjs-adapter-date-fns.bundle.min.js";
      s2.onload = () => {
        // Restore Dojo's define now that both scripts have loaded
        window.define = savedDefine;
        window._chartReady = true;
        setTimeout(resolve, 20);
      };
      s2.onerror = () => { window.define = savedDefine; reject(new Error("adapter load failed")); };
      document.head.appendChild(s2);
    };
    s1.onerror = () => { window.define = savedDefine; reject(new Error("chart.js load failed")); };
    document.head.appendChild(s1);
  });
}

require([
  "esri/Map",
  "esri/views/MapView",
  "esri/layers/WebTileLayer",
  "esri/layers/MapImageLayer",
  "esri/layers/ImageryLayer",
  "esri/Graphic",
  "esri/layers/GraphicsLayer",
  "esri/widgets/Home",
  "esri/widgets/ScaleBar",
  "esri/widgets/Expand",
  "esri/widgets/Legend",
], function (Map, MapView, WebTileLayer, MapImageLayer, ImageryLayer, Graphic, GraphicsLayer, Home, ScaleBar, Expand, Legend) {

  // ─── State ───────────────────────────────────────────────────────────────────
  let stationsData    = [];
  let activeStationId = null;
  let radarVisible    = false;
  let radarLayer      = null;
  let charts          = {};
  let autoRefreshTimer = null;
  const AUTO_REFRESH_INTERVAL = 45 * 60 * 1000; // 45 minutes
  let timeSliderActive  = false;
  let historyData       = null;   // loaded once on first activation
  let timeSliderIndex   = null;   // null = live mode
  let symbolizeBy = 'moisture'; // 'moisture' | 'precip'

  // ─── Map Setup ───────────────────────────────────────────────────────────────
  const map  = new Map({ basemap: "topo-vector" });
  const view = new MapView({
    container: "map",
    map,
    center: [-83.2, 37.4],
    zoom: 8,
    ui: { components: ["zoom", "compass"] },
    popup: { autoOpenEnabled: false }
  });

  view.ui.add(new Home({ view }), "top-left");
  view.ui.add(new ScaleBar({ view, unit: "dual" }), "bottom-right");

  const stationLayer = new GraphicsLayer({ id: "stations" });
  map.add(stationLayer);

// ─── Basemap Selector ────────────────────────────────────────────────────────
  let kyImageryLayer = null;

  function switchBasemap(key) {
    const opts = {
      "topo-vector": { esriId: "topo-vector", kyImagery: false }, // default ESRI topo
      "ky-imagery":  { esriId: "gray-vector", kyImagery: true  }, // ESRI gray + KY APED imagery
    };
    const opt = opts[key];
    if (!opt) return;

    // Swap ESRI basemap
    map.basemap = opt.esriId;

    // Toggle KY APED imagery overlay
    if (opt.kyImagery) {
      if (!kyImageryLayer) {
        kyImageryLayer = new ImageryLayer({
          url: "https://kyraster.ky.gov/arcgis/rest/services/ImageServices/Ky_KYAPED_Phase3_3IN_WGS84WM/ImageServer",
          id: "ky-imagery",
          opacity: 1,
        });
        map.add(kyImageryLayer, 1); // above basemap, below stations
      } else {
        kyImageryLayer.visible = true;
      }
    } else {
      if (kyImageryLayer) kyImageryLayer.visible = false;
    }

    // Update button states
    basemapContent.querySelectorAll(".basemap-btn").forEach(btn => {
      btn.classList.toggle("active", btn.dataset.basemap === key);
    });

  }

  // ─── Build basemap widget ─────────────────────────────────────────────────
  const basemapContent = document.createElement("div");
  basemapContent.id = "basemap-selector";
  basemapContent.innerHTML = `
    <button class="basemap-btn active" data-basemap="topo-vector" title="ESRI Topographic basemap">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6">
        <path d="M2 15 L6 8 L10 12 L14 5 L18 15Z" stroke-linejoin="round"/>
        <path d="M2 15 h16" stroke-linecap="round" opacity="0.5"/>
      </svg>
      ESRI Topo
    </button>
    <button class="basemap-btn" data-basemap="ky-imagery" title="Kentucky APED 3-inch aerial">
      <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6">
        <path d="M10 2 L13 7 L18 8 L14 12 L15 18 L10 15 L5 18 L6 12 L2 8 L7 7 Z" stroke-linejoin="round"/>
      </svg>
      KY Aerial (Phase 3)
    </button>
    <div class="basemap-divider"></div>
    <button id="btn-symbolize" class="radar-toggle" title="Switch map symbology">
      <svg viewBox="0 0 20 20" fill="currentColor" width="14" height="14">
        <circle cx="7" cy="10" r="5"/><circle cx="14" cy="5" r="3" opacity=".6"/>
      </svg>
      <span id="symbolize-label">Saturation</span>
    </button>
    <button class="radar-toggle" id="susceptibility-toggle" title="Toggle Landslide Susceptibility Layer">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M3 20 L8 10 L13 15 L17 7 L21 20 Z" stroke-linejoin="round"/>
        <path d="M3 20 h18" stroke-linecap="round"/>
      </svg>
      Landslide Susceptibility
    </button>
    <button class="radar-toggle" id="radar-toggle" title="Toggle NEXRAD Weather Radar">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 2a10 10 0 0 1 10 10"/>
        <path d="M12 6a6 6 0 0 1 6 6"/>
        <path d="M12 10a2 2 0 0 1 2 2"/>
        <line x1="12" y1="12" x2="12" y2="2"/>
      </svg>
      Radar
    </button>
    <div class="basemap-divider"></div>
    <button class="basemap-btn" id="autorefresh-toggle" title="Auto-refresh station data every 45 minutes">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M23 4v6h-6"/>
        <path d="M1 20v-6h6"/>
        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/>
        <path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
      </svg>
      Auto-refresh
    </button>
    <button class="basemap-btn" id="timeslider-toggle" title="View historical soil saturation">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10"/>
        <polyline points="12,6 12,12 9,15"/>
        <path d="M16.5 4.5 L19 2 M19 2 v4 M19 2 h-4" stroke-linecap="round" stroke-linejoin="round"/>
      </svg>
      <span id="timeslider-label">Soil Saturation Time Slider</span>
    </button>
  `;

  // Wire all events to basemapContent, not document
  basemapContent.querySelectorAll(".basemap-btn[data-basemap]").forEach(btn => {
    btn.addEventListener("click", () => switchBasemap(btn.dataset.basemap));
  });

  basemapContent.querySelector("#radar-toggle").addEventListener("click", function () {
    radarVisible = !radarVisible;
    this.classList.toggle("active", radarVisible);
    document.getElementById("legend-radar-section").style.display = radarVisible ? 'block' : 'none';
    if (radarVisible) {
      legendAutoOpen();
      startRadarAnimation();
    } else {
      stopRadarAnimation();
      const existing = map.findLayerById('radar-anim');
      if (existing) map.remove(existing);
    }
  });

  basemapContent.querySelector("#autorefresh-toggle").addEventListener("click", function () {
    setAutoRefresh(!this.classList.contains("active"));
  });

  basemapContent.querySelector("#timeslider-toggle").addEventListener("click", function () {
    timeSliderActive ? deactivateTimeSlider() : activateTimeSlider();
  });

  document.getElementById("map-container").appendChild(basemapContent);

  document.getElementById("map-controls-toggle").addEventListener("click", function () {
    this.classList.toggle("active");
    basemapContent.classList.toggle("mobile-open");
  });

  document.getElementById('btn-symbolize').addEventListener('click', function () {
    symbolizeBy = symbolizeBy === 'moisture' ? 'precip' : 'moisture';
    document.getElementById('symbolize-label').textContent =
      symbolizeBy === 'moisture' ? 'Saturation' : '24H Precipitation';
    const isPrecip = symbolizeBy === 'precip';
    document.getElementById('legend-sat').style.display    = isPrecip ? 'none'  : 'flex';
    document.getElementById('legend-precip').style.display = isPrecip ? 'flex'  : 'none';
    document.getElementById('ts-mode-label').textContent =
      isPrecip ? '24H Precipitation' : 'Soil Saturation';
    document.getElementById('timeslider-label').textContent =
      isPrecip ? ' 24H Precipitation Time Slider' : ' Soil Saturation Time Slider';

    // If time slider is active, re-render at current position; otherwise use live data
    if (timeSliderActive && window._tsTimestamps) {
      const idx = parseInt(document.getElementById('time-slider-input').value);
      renderAtIndex(idx);
    } else {
      renderMarkers(stationsData);
    }
  });

    // ─── Legend Panel helpers ─────────────────────────────────────────────────
  function legendAutoOpen() {
    const body    = document.getElementById('legend-body');
    const chevron = document.getElementById('legend-chevron');
    const btn     = document.getElementById('legend-collapse-btn');
    if (!body.classList.contains('open')) {
      body.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
      chevron.style.transform = 'rotate(180deg)';
    }
  }

  document.getElementById('legend-collapse-btn').addEventListener('click', function () {
    const body    = document.getElementById('legend-body');
    const chevron = document.getElementById('legend-chevron');
    const isOpen  = body.classList.toggle('open');
    this.setAttribute('aria-expanded', isOpen);
    chevron.style.transform = isOpen ? 'rotate(180deg)' : 'rotate(0deg)';
  });

  // ─── Landslide Susceptibility Layer ────────────────────────────────────────────
  const susceptibilityLayer = new MapImageLayer({
    url: "https://kgs.uky.edu/arcgis/rest/services/Hazards/LandslideSusceptibility/MapServer",
    opacity: 0.55,
    visible: false,
    title: "Landslide Susceptibility"
  });
  map.add(susceptibilityLayer, 0); // below station markers, above basemap

  // ─── NEXRAD Radar Animation ───────────────────────────────────────────────────
  let radarFrames      = [];
  let radarFrameIndex  = 0;
  let radarAnimTimer   = null;
  let radarSpeed       = 1000; // ms per frame
  const RADAR_FRAMES   = 12;  // 12 x 5min = 60 min history

  function buildRadarLayer(timestamp, opacity) {
    const id  = timestamp ? `nexrad-${timestamp}` : 'nexrad-live';
    const url = timestamp
      ? `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/ridge::USCOMP-N0Q-${timestamp}/{level}/{col}/{row}.png`
      : `https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{level}/{col}/{row}.png`;
    return new WebTileLayer({ urlTemplate: url, opacity, id });
  }

  function getRadarTimestamps() {
    const ms5  = 5 * 60 * 1000;
    const now  = new Date();
    // Start 15 minutes ago to ensure tiles exist
    let t = Math.floor((now.getTime() - 15 * 60 * 1000) / ms5) * ms5;
    const stamps = [];
    for (let i = 0; i < RADAR_FRAMES; i++) {
      const d   = new Date(t - i * ms5);
      const pad = n => String(n).padStart(2, '0');
      const stamp = `${d.getUTCFullYear()}${pad(d.getUTCMonth()+1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
      stamps.unshift(stamp);
    }
    return stamps;
  }

  function startRadarAnimation() {
    stopRadarAnimation();
    radarFrames     = getRadarTimestamps();
    radarFrameIndex = radarFrames.length - 1; // start at most recent
    showRadarFrame(radarFrameIndex);

    radarAnimTimer = setInterval(() => {
      radarFrameIndex = (radarFrameIndex + 1) % radarFrames.length;
      showRadarFrame(radarFrameIndex);
    }, radarSpeed);

    updateRadarPlayButton(true);
  }

  function stopRadarAnimation() {
    if (radarAnimTimer) { clearInterval(radarAnimTimer); radarAnimTimer = null; }
    updateRadarPlayButton(false);
  }

  function showRadarFrame(idx) {
    const opacity = parseFloat(document.getElementById("radar-opacity").value);
    const stamp   = radarFrames[idx];

    // Remove existing radar layer
    const existing = map.findLayerById('radar-anim');
    if (existing) map.remove(existing);

    const layer = buildRadarLayer(stamp, opacity);
    layer.id    = 'radar-anim';
    map.add(layer, 0);

    // Update timestamp display
    const yr  = stamp.substring(0,4);
    const mo  = stamp.substring(4,6);
    const dy  = stamp.substring(6,8);
    const hr  = stamp.substring(8,10);
    const min = stamp.substring(10,12);
    const dt  = new Date(Date.UTC(yr, mo-1, dy, hr, min));
    const el  = document.getElementById("radar-time");
    if (el) el.textContent = dt.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' }) + ' UTC';
  }

  function updateRadarPlayButton(playing) {
    const btn = document.getElementById("radar-play");
    if (!btn) return;
    btn.innerHTML = playing
      ? `<svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12"><rect x="3" y="2" width="4" height="12"/><rect x="9" y="2" width="4" height="12"/></svg>`
      : `<svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12"><polygon points="3,2 13,8 3,14"/></svg>`;
  }

  // Update radar opacity while animating
  document.getElementById("radar-opacity").addEventListener("input", function () {
    const existing = map.findLayerById('radar-anim');
    if (existing) existing.opacity = parseFloat(this.value);
    if (radarLayer) radarLayer.opacity = parseFloat(this.value);
  });

  document.getElementById("radar-prev").addEventListener("click", function () {
    stopRadarAnimation();
    radarFrameIndex = (radarFrameIndex - 1 + radarFrames.length) % radarFrames.length;
    showRadarFrame(radarFrameIndex);
  });

  document.getElementById("radar-next").addEventListener("click", function () {
    stopRadarAnimation();
    radarFrameIndex = (radarFrameIndex + 1) % radarFrames.length;
    showRadarFrame(radarFrameIndex);
  });

  document.getElementById("radar-speed").addEventListener("change", function () {
    radarSpeed = parseInt(this.value);
    if (radarAnimTimer) startRadarAnimation(); // restart with new speed
  });

  document.getElementById("radar-play").addEventListener("click", function () {
    radarAnimTimer ? stopRadarAnimation() : startRadarAnimation();
  });

  setInterval(() => {
    if (radarVisible && radarLayer) {
      const opacity = radarLayer.opacity;
      map.remove(radarLayer);
      radarLayer = buildRadarLayer(opacity);
      map.add(radarLayer, 0);
    }
  }, 5 * 60 * 1000);

  // ─── Precipitation → Color ─────────────────────────────────────────────────
  function precipToColor(mm) {
    if (mm === null || mm === undefined) return [74, 90, 82]; // neutral gray
    const t = Math.max(0, Math.min(1, mm / 50));              // clamp 0–50mm
    const stops = [
      [0.00, [200, 210, 200]],   // dry — pale gray-green
      [0.10, [160, 195, 220]],   // trace — light blue
      [0.30, [ 80, 150, 210]],   // moderate — sky blue
      [0.60, [ 30,  90, 180]],   // heavy — medium blue
      [1.00, [ 10,  40, 120]],   // extreme — deep navy
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i], [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const f = (t - t0) / (t1 - t0);
        return [
          Math.round(c0[0] + f * (c1[0] - c0[0])),
          Math.round(c0[1] + f * (c1[1] - c0[1])),
          Math.round(c0[2] + f * (c1[2] - c0[2])),
        ];
      }
    }
    return [10, 40, 120];
  }

  // ─── Moisture → Color - don't use now - but keeping just in case ────────────────────────────────────────────────────────
  function moistureToColor(val) {
    if (val === null || val === undefined) return [74, 90, 82];
    const t = Math.max(0, Math.min(1, (val - 0.05) / 0.45));
    const stops = [
      [0.00, [107, 58,  42]],
      [0.20, [155, 90,  42]],
      [0.40, [196,129,  60]],
      [0.55, [201,168,  76]],
      [0.70, [138,181, 110]],
      [0.85, [ 93,186, 125]],
      [1.00, [ 42,122,  82]],
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i], [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const f = (t - t0) / (t1 - t0);
        return [
          Math.round(c0[0] + f * (c1[0] - c0[0])),
          Math.round(c0[1] + f * (c1[1] - c0[1])),
          Math.round(c0[2] + f * (c1[2] - c0[2])),
        ];
      }
    }
    return [93, 186, 125];
  }

    // ─── Saturation → Color ──────────────────────────────────────────────────────
  function saturationToColor(sat) {
    if (sat === null || sat === undefined) return [74, 90, 82];
    const t = Math.max(0, Math.min(1, sat));
    const stops = [
      [0.00, [107, 58,  42]],   //   0% — bone dry
      [0.30, [155, 90,  42]],   //  30%
      [0.50, [196,129,  60]],   //  50%
      [0.65, [201,168,  76]],   //  65% — dry/wet transition
      [0.80, [138,181, 110]],   //  80%
      [0.90, [ 93,186, 125]],   //  90%
      [1.00, [ 42,122,  82]],   // 100% — fully saturated
    ];
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i], [t1, c1] = stops[i + 1];
      if (t >= t0 && t <= t1) {
        const f = (t - t0) / (t1 - t0);
        return [
          Math.round(c0[0] + f * (c1[0] - c0[0])),
          Math.round(c0[1] + f * (c1[1] - c0[1])),
          Math.round(c0[2] + f * (c1[2] - c0[2])),
        ];
      }
    }
    return [42, 122, 82];
  }

  function colorToHex([r, g, b]) {
    return "#" + [r,g,b].map(v => v.toString(16).padStart(2,"0")).join("");
  }

  // ─── Build SVG marker (used as PictureMarkerSymbol via data URI) ─────────────
  function buildMarkerSVG(station) {
    const pct    = station.latest_moisture_pct;
    const rgb    = moistureToColor(station.latest_moisture_avg);
    const isActive = station.station_id === activeStationId;
    const stroke  = isActive ? "#ffffff" : "rgba(0,0,0,0.45)";
    const strokeW = isActive ? 3 : 1.5;
    const name    = station.name.replace(/^Station \d+ — /, "");

    // ── Marker geometry — change ONLY r to resize everything ──────────────
    const r      = 38;            // bubble radius — the one knob to turn
    const pad    = 6;             // space above bubble top (for drop shadow)
    const pinH   = 14;            // pin triangle height below bubble
    const pillH  = 20;            // name pill height
    const pillGap = 4;            // gap between pin tip and pill

    // Derived positions — all flow from r
    const pillW   = Math.max(Math.min(name.length, 28) * 7.6 + 20, 70);
    const svgW   = Math.max((r + pad) * 2, pillW + 8);
    const cx     = svgW / 2;
    const cy     = r + pad;
    const pinY   = cy + r;        // bottom of bubble = tip of pin base
    const pillY  = pinY + pinH + pillGap + pillH / 2;
    const svgH   = pillY + pillH / 2 + 2;

    // Font scales with bubble
    const fontSize    = Math.round(r * 0.58);
    const subFontSize = Math.round(r * 0.22);

    // Pill is horizontally centered on the pin, which is centered on the bubble, which is centered in the SVG — so pillX depends on svgW which depends on pillW
    const pillX   = cx - pillW / 2;

    let fill, label, subLabel;

    if (symbolizeBy === 'precip') {
      const mm  = station.rainfall_24h_mm ?? null;
      fill      = colorToHex(precipToColor(mm));
      label     = mm !== null ? mm.toFixed(1) : 'N/A';
      subLabel  = 'mm';
    } else {
      const sat    = station.latest_saturation_avg ?? null;
      const satPct = station.latest_saturation_pct ?? null;
      fill      = colorToHex(saturationToColor(sat));
      label     = satPct !== null ? `${satPct}%` : 'N/A';
      subLabel  = 'SAT';
    }

    return `<svg xmlns="http://www.w3.org/2000/svg" width="${svgW}" height="${svgH}" viewBox="0 0 ${svgW} ${svgH}">
      <defs>
        <filter id="sh" x="-40%" y="-40%" width="180%" height="180%">
          <feDropShadow dx="0" dy="1.5" stdDeviation="2.5" flood-color="rgba(0,0,0,0.6)"/>
        </filter>
        <filter id="lsh" x="-10%" y="-30%" width="120%" height="160%">
          <feDropShadow dx="0" dy="1" stdDeviation="1.5" flood-color="rgba(0,0,0,0.7)"/>
        </filter>
      </defs>
      <!-- Bubble -->
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}" filter="url(#sh)"/>
      <!-- Pin -->
      <polygon points="${cx},${pinY + pinH} ${cx - 8},${pinY} ${cx + 8},${pinY}"
               fill="${fill}" stroke="${stroke}" stroke-width="${strokeW - 0.5}"/>
      <!-- VWC value -->
      <text x="${cx}" y="${cy + fontSize * 0.35}" text-anchor="middle" font-family="'Courier New',monospace"
            font-size="${fontSize}" font-weight="bold" fill="white"
            paint-order="stroke" stroke="rgba(0,0,0,0.25)" stroke-width="1">${label}</text>
      <text x="${cx}" y="${cy + fontSize * 0.72}" text-anchor="middle" font-family="'Courier New',monospace"
            font-size="${subFontSize}" fill="rgba(255,255,255,0.8)" letter-spacing="1">${subLabel}</text>
      <!-- Name pill -->
      <rect x="${pillX}" y="${pillY - pillH/2}" width="${pillW}" height="${pillH}" rx="4"
            fill="rgba(0,0,0,0.72)" filter="url(#lsh)"/>
      <text x="${cx}" y="${pillY + 4}" text-anchor="middle" font-family="Arial,sans-serif"
            font-size="11" font-weight="600" fill="white" letter-spacing="0.3">${name.substring(0,28)}</text>
    </svg>`;
  }

  function svgToDataURI(svg) {
    return "data:image/svg+xml;base64," + btoa(unescape(encodeURIComponent(svg)));
  }

  // ─── Render Markers via GraphicsLayer ────────────────────────────────────────
  function renderMarkers(stations) {
    stationLayer.removeAll();

    // Draw N/A stations first (bottom), data-bearing stations last (top)
    const sorted = [...stations].sort((a, b) => {
      const aHasData = symbolizeBy === 'precip'
        ? a.rainfall_24h_mm != null
        : a.latest_saturation_avg != null;
      const bHasData = symbolizeBy === 'precip'
        ? b.rainfall_24h_mm != null
        : b.latest_saturation_avg != null;
      return Number(aHasData) - Number(bHasData); // false(0) before true(1)
    });

    sorted.forEach(station => {
      const svg = buildMarkerSVG(station);
      const graphic = new Graphic({
        geometry: {
          type: "point",
          longitude: station.lng,
          latitude:  station.lat,
        },
        symbol: {
          type: "picture-marker",
          url:    svgToDataURI(svg),
          // Size must match SVG canvas: r=38 → svgW=(38+6)*2=88, svgH≈120
          // Change these if you change r in buildMarkerSVG
          width:  `${Math.max(88, Math.min(station.name.replace(/^Station \d+ — /, "").length, 28) * 7.6 + 28)}px`,
          height: "120px",
          yoffset: "46px",  // = svgH - (pinY + pinH) = distance from bottom to pin tip
        },
        attributes: { station_id: station.station_id },
      });
      stationLayer.add(graphic);
    });
  }

  // ─── Click handler on the graphics layer ─────────────────────────────────────
  view.on("click", function (event) {
    view.hitTest(event).then(function (response) {
      const matches = response.results.filter(r =>
        r.graphic && r.graphic.layer === stationLayer
      );
      if (matches.length === 0) return;

      const stationIds = matches.map(r => r.graphic.attributes.station_id);
      openPanel(stationIds[0], stationIds); // pass the full stack, open first
    });
  });

  // Change cursor on hover
  view.on("pointer-move", function (event) {
    view.hitTest(event).then(function (response) {
      const hit = response.results.find(r =>
        r.graphic && r.graphic.layer === stationLayer
      );
      view.container.style.cursor = hit ? "pointer" : "default";
    });
  });

  // ─── Load Stations ───────────────────────────────────────────────────────────
  function loadStations() {
    document.getElementById("last-updated").textContent = "Loading…";
    fetch("api/get_stations.php")
      .then(r => r.json())
      .then(data => {
        document.getElementById("map-loading").classList.add("hidden");
        stationsData = data.stations || [];
        renderMarkers(stationsData);
        if (data.cached_at) {
          document.getElementById("last-updated").textContent =
            "Data Updated " + new Date(data.cached_at).toLocaleTimeString();
        }
      })
      .catch(err => console.error("Failed to load stations:", err));
  }

  function setAutoRefresh(enabled) {
    clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
    const btn = document.getElementById("autorefresh-toggle");
    btn.classList.toggle("active", enabled);
    if (enabled) {
      autoRefreshTimer = setInterval(() => {
        loadStations();
      }, AUTO_REFRESH_INTERVAL);
    }
  }

  // ─── Time Slider ─────────────────────────────────────────────────────────────
  function activateTimeSlider() {
    timeSliderActive = true;
    document.getElementById("legend-timeslider-section").style.display = 'block';
    document.getElementById("timeslider-toggle").classList.add("active");
    legendAutoOpen();

    if (historyData) {
      initSlider();
      return;
    }

    document.getElementById("time-slider-status").textContent = "Loading history…";
    fetch("api/get_history_summary.php")
      .then(r => r.json())
      .then(data => {
        historyData = data;
        initSlider();
      })
      .catch(err => {
        document.getElementById("time-slider-status").textContent = "Failed to load history";
        console.error("History load error:", err);
      });
  }

  function deactivateTimeSlider() {
    timeSliderActive = false;
    timeSliderIndex  = null;
    document.getElementById("legend-timeslider-section").style.display = 'none';
    document.getElementById("timeslider-toggle").classList.remove("active");
    renderMarkers(stationsData);
  }

  function initSlider() {
    if (!historyData || !historyData.length) return;

    // Collect all unique timestamps across all stations, sorted ascending
    const tsSet = new Set();
    historyData.forEach(s => s.series.forEach(([ts]) => tsSet.add(ts)));
    const timestamps = Array.from(tsSet).sort((a, b) => a - b);

    const slider = document.getElementById("time-slider-input");
    slider.min   = 0;
    slider.max   = timestamps.length - 1;
    slider.value = timestamps.length - 1; // start at most recent
    window._tsTimestamps = timestamps;

    renderAtIndex(timestamps.length - 1);
  }

function renderAtIndex(idx) {
    if (!historyData || !window._tsTimestamps) return;
    const ts = window._tsTimestamps[idx];
    const dt = new Date(ts * 1000);

    document.getElementById("time-slider-status").textContent =
      dt.toLocaleDateString(undefined, { month: "short", day: "numeric" }) + " " +
      dt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });

    document.getElementById('ts-mode-label').textContent =
      symbolizeBy === 'precip' ? 'Precipitation' : 'Soil Saturation';

    const dataAt = {};
    historyData.forEach(s => {
      let bestSat = null, bestDiff = Infinity, bestIdx = 0;
      s.series.forEach(([t, sat], i) => {
        const diff = Math.abs(t - ts);
        if (diff < bestDiff) { bestDiff = diff; bestSat = sat; bestIdx = i; }
      });

      // Rolling 24h precip: sum all points where timestamp is within 86400s before ts
      let precip24h = 0, hasP = false;
      for (let i = bestIdx; i >= 0; i--) {
        const [t, , p] = s.series[i];
        if (ts - t > 86400) break;
        if (p !== null) { precip24h += p; hasP = true; }
      }

      dataAt[s.station_id] = {
        sat:    bestSat,
        precip: hasP ? Math.round(precip24h * 100) / 100 : null,
      };
    });

    const historicalStations = stationsData.map(st => {
      const m = dataAt[st.station_id] ?? { sat: null, precip: null };
      return {
        ...st,
        latest_saturation_avg: m.sat,
        latest_saturation_pct: m.sat != null ? Math.round(m.sat * 1000) / 10 : null,
        // Only override rainfall in precip mode; keep live 24h total in sat mode
        ...(symbolizeBy === 'precip' ? { rainfall_24h_mm: m.precip } : {}),
      };
    });
    renderMarkers(historicalStations);
  }

  document.getElementById("time-slider-input").addEventListener("input", function () {
    renderAtIndex(parseInt(this.value));
  });

  // Snap back to live when dragged fully right
  document.getElementById("time-slider-input").addEventListener("change", function () {
    if (parseInt(this.value) === parseInt(this.max)) {
      renderMarkers(stationsData);
      document.getElementById("time-slider-status").textContent = "Live";
    }
  });

  // ─── Panel ───────────────────────────────────────────────────────────────────
  let panelStack = [];
  let panelIndex = 0;

 function openPanel(stationId, stack) {
  panelStack = stack && stack.length ? stack : [stationId];
  panelIndex = panelStack.indexOf(stationId);
  activeStationId = stationId;
  document.getElementById("detail-panel").classList.add("open");
  renderMarkers(stationsData);
  keepStationVisible(stationId);
  showPanelLoading();
  updatePagerUI();

    loadChartJS()
      .then(() => fetch(`api/get_station_data.php?id=${encodeURIComponent(stationId)}`))
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then(data => {
        if (data.error) { showPanelError(data.error); return; }
        renderPanelContent(data);
      })
      .catch(err => {
        console.error("Panel load error:", err);
        showPanelError(`Failed to load station data. (${err.message})`);
      });
  }

  function updatePagerUI() {
    let pager = document.getElementById('panel-pager');
    if (panelStack.length <= 1) {
      if (pager) pager.remove();
      return;
    }
    if (!pager) {
      pager = document.createElement('div');
      pager.id = 'panel-pager';
      pager.innerHTML = `
        <button id="pager-prev">‹</button>
        <span id="pager-count"></span>
        <button id="pager-next">›</button>`;
      const header = document.getElementById("panel-header");
      header.insertBefore(pager, header.querySelector(".panel-title")); // ← changed
      pager.querySelector('#pager-prev').addEventListener('click', () => pagePanel(-1));
      pager.querySelector('#pager-next').addEventListener('click', () => pagePanel(1));
    }
    pager.querySelector('#pager-count').textContent = `${panelIndex + 1} / ${panelStack.length}`;
}
  function pagePanel(delta) {
    panelIndex = (panelIndex + delta + panelStack.length) % panelStack.length;
    openPanel(panelStack[panelIndex], panelStack);
  }


  function closePanel() {
    activeStationId = null;
    document.getElementById("detail-panel").classList.remove("open");
    destroyCharts();
    renderMarkers(stationsData); // re-render to remove active ring
    const dlRow = document.getElementById('panel-download-row');
    if (dlRow) dlRow.remove();
  }

  document.getElementById("panel-close").addEventListener("click", closePanel);

  // ─── Panel expand / collapse (wide mode for bigger plots) ──────────────────
  // The choice is remembered per browser, so users who like the wide view keep it.
  const EXPAND_KEY = "slopePanelExpanded";

  function setPanelExpanded(expanded) {
    const panel = document.getElementById("detail-panel");
    const btn   = document.getElementById("panel-expand");
    panel.classList.toggle("expanded", expanded);
    btn.setAttribute("aria-pressed", String(expanded));
    btn.title = expanded ? "Collapse panel" : "Expand panel";
    btn.setAttribute("aria-label", btn.title);
    try { localStorage.setItem(EXPAND_KEY, expanded ? "1" : "0"); } catch (e) { /* storage blocked */ }
    if (expanded && activeStationId) keepStationVisible(activeStationId);
  }

  // ─── Keep the selected station out from under the panel ─────────────────────
  // After the panel finishes sliding/widening, if the station's marker is
  // covered, pan the map so the marker sits in the middle of the uncovered area.
  function keepStationVisible(stationId) {
    if (window.matchMedia("(max-width: 640px)").matches) return; // bottom sheet on phones

    const panel = document.getElementById("detail-panel");
    let done = false;
    const run = () => {
      if (done) return;
      done = true;
      panel.removeEventListener("transitionend", onEnd);
      if (activeStationId !== stationId) return;       // user moved on

      const station = stationsData.find(st => st.station_id === stationId);
      if (!station) return;

      const mapRect     = view.container.getBoundingClientRect();
      const visibleW    = panel.getBoundingClientRect().left - mapRect.left;
      if (visibleW < 200) return;                      // panel covers ~everything; nothing useful to do

      const pt = view.toScreen({
        type: "point", longitude: station.lng, latitude: station.lat,
        spatialReference: { wkid: 4326 }
      });
      if (!pt) return;

      const MARGIN = 60;                               // ~half a marker label
      if (pt.x >= MARGIN && pt.x <= visibleW - MARGIN) return;  // already visible

      // Shift the map center by how far the marker is from the visible area's middle
      const newCenter = view.toMap({
        x: view.width / 2 + (pt.x - visibleW / 2),
        y: view.height / 2
      });
      view.goTo({ center: newCenter }, { duration: 600, easing: "ease-in-out" })
        .catch(() => { /* interrupted by user — fine */ });
    };
    const onEnd = e => { if (e.target === panel && (e.propertyName === "width" || e.propertyName === "right")) run(); };
    panel.addEventListener("transitionend", onEnd);
    setTimeout(run, 450);  // fallback: no transition fired (e.g. pager click while already open)
  }

  document.getElementById("panel-expand").addEventListener("click", function () {
    setPanelExpanded(!document.getElementById("detail-panel").classList.contains("expanded"));
  });

  // Restore the last choice
  try { if (localStorage.getItem(EXPAND_KEY) === "1") setPanelExpanded(true); } catch (e) { /* ignore */ }

  // Esc: collapse wide mode first, then close the panel
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    const panel = document.getElementById("detail-panel");
    if (!panel.classList.contains("open")) return;
    if (panel.classList.contains("expanded")) setPanelExpanded(false);
    else closePanel();
  });

  document.querySelectorAll('.panel-tab').forEach(btn => {
    btn.addEventListener('click', function () {
      document.querySelectorAll('.panel-tab').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      this.classList.add('active');
      document.getElementById('tab-' + this.dataset.tab).classList.add('active');
    });
  });

  function showPanelLoading() {
    document.getElementById("panel-header").querySelector(".panel-title").textContent = "Loading…";
    document.getElementById("panel-header").querySelector(".panel-meta").textContent  = "";
  
    const loadingHTML = `<div id="panel-loading"><div class="spinner"></div><p>Fetching station data…</p></div>`;
    document.getElementById("tab-info").innerHTML = loadingHTML;
    document.getElementById("tab-data").innerHTML = "";
  
    // Switch to info tab while loading
    document.querySelectorAll('.panel-tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    document.querySelector('.panel-tab[data-tab="info"]').classList.add('active');
    document.getElementById('tab-info').classList.add('active');
  }

  function showPanelError(msg) {
    document.getElementById("panel-body").innerHTML = `<div class="panel-error">⚠ ${msg}</div>`;
  }

  // ─── Panel Content ───────────────────────────────────────────────────────────
  function renderPanelContent(data) {
    destroyCharts();
  
    // ── Header ────────────────────────────────────────────────────────────────
    document.getElementById("panel-header").querySelector(".panel-title").textContent = data.name;
    const dt = data.latest_datetime ? new Date(data.latest_datetime).toLocaleString() : "No data yet";
    document.getElementById("panel-header").querySelector(".panel-meta").textContent =`${data.region}  •  Last reading: ${dt}`;

    renderDownloadRow(data);
  
    // Switch to info tab first (it's the default)
    document.querySelectorAll('.panel-tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    document.querySelector('.panel-tab[data-tab="info"]').classList.add('active');
    document.getElementById('tab-info').classList.add('active');
  
    // ── Station Info Tab ──────────────────────────────────────────────────────
    renderInfoTab(data);
  
    // ── Sensor Data Tab ───────────────────────────────────────────────────────
    renderDataTab(data);
  }
  
  // ────────────────────────────────────────────────────────────────────────────
 // DOWNLOAD BUTTON ────────────────────────────────────────────────────────────
 // Renders the download button + format selector in the panel header.
 // If the station has no cached history (connectivity/telemetry gap), the
 // download controls are suppressed and a contact message is shown instead.
 // ────────────────────────────────────────────────────────────────────────────
  function renderDownloadRow(data) {
    // Remove any existing download row
    const existing = document.getElementById('panel-download-row');
    if (existing) existing.remove();

    // Accept either a full data object or a bare station id (back-compat)
    const stationId = (typeof data === 'string') ? data : data.station_id;
    const obj       = (typeof data === 'string') ? {} : data;

    // Data is considered downloadable only if the cache actually holds rows.
    // download_station.php returns an error on empty history, so this mirrors it.
    const hasData =
      Array.isArray(obj.history) && obj.history.length > 0 &&
      !!obj.latest_datetime;

    const row = document.createElement('div');
    row.id = 'panel-download-row';

    if (!hasData) {
      row.className = 'download-unavailable';
      row.innerHTML = `
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5"/>
          <path d="M8 5 v4" stroke-linecap="round"/>
          <circle cx="8" cy="11.5" r="1" fill="currentColor" stroke="none"/>
        </svg>
        <span>
          Recent data for this station is unavailable on this website — likely a telemetry or connectivity issue. 
          For a data export, please contact the <a href="https://kygs.uky.edu/research/landslides/" target="_blank" rel="noopener">KGS
          Landslide Hazards and Engineering Team</a>.
        </span>`;
      document.getElementById('panel-header').appendChild(row);
      return;   // no listeners to wire up
    }

    row.className = 'download-row';
    row.innerHTML = `
      <select class="download-format" id="download-format" title="Download format">
        <option value="csv">CSV</option>
        <option value="json">JSON</option>
      </select>
      <button class="download-btn" id="download-btn" title="Download 14-day data">
        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">
          <path d="M8 2 v8 M5 7 l3 3 3-3" stroke-linecap="round" stroke-linejoin="round"/>
          <path d="M2 12 v1 a1 1 0 0 0 1 1 h10 a1 1 0 0 0 1-1 v-1" stroke-linecap="round"/>
        </svg>
        Download 14-Day Data
      </button>
    `;

    document.getElementById('panel-header').appendChild(row);

    document.getElementById('download-btn').addEventListener('click', function () {
      const format = document.getElementById('download-format').value;
      const url    = `api/download_station.php?id=${encodeURIComponent(stationId)}&format=${format}`;

      const a  = document.createElement('a');
      a.href   = url;
      a.download = '';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    });
  }

  // ────────────────────────────────────────────────────────────────────────────
  // STATION INFO TAB
  // ────────────────────────────────────────────────────────────────────────────
  
  function renderInfoTab(data) {
    const si = data.site_info;
    const infoEl = document.getElementById('tab-info');
  
    // Photo or placeholder
    let photoHTML = '';
    if (si && si.image) {
      photoHTML = `<img src="img/${escHtml(si.image)}" alt="Photo of ${escHtml(data.name)}"
                        class="station-photo"
                        onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">
                  <div class="station-photo-placeholder" style="display:none">
                    ${cameraIcon()} No photo available
                  </div>`;
    } else {
      photoHTML = `<div class="station-photo-placeholder">
                    ${cameraIcon()} No photo available
                  </div>`;
    }
  
    // Build info rows
    let rows = '';
  
    if (si) {
      rows += infoRow('Geologic Unit',   si.geologic_unit  || '—');
      rows += infoRow('USDA-NRCS Soil Unit',       si.soil_unit      || '—');
      rows += infoRow('Elevation',       si.elevation_m != null ? si.elevation_m + ' m' : '—');
      rows += infoRow('Slope',           si.slope_deg  != null ? si.slope_deg + '°' : '—');
      rows += infoRow('Landslide Susceptibility<br>(via Susceptibility Map)',  si.susceptibility || '—');
      rows += infoRow('Sensor Depths',   buildDepthChips(data.ports));
      rows += infoRow('Installed',       si.date_installed || '—');
      rows += infoRow('Collaborator',    si.collaborator   || '—');    
    }
  
    // Coordinates always shown (from API/config)
    if (data.lat && data.lng) {
      rows += infoRow('Coordinates',
        `<span class="coords-text">${data.lat.toFixed(5)}, ${data.lng.toFixed(5)}</span>`);
    }
  
     // Station ID
    rows += infoRow('Station ID', `<span class="coords-text">${escHtml(data.station_id)}</span>`);
  
    if (!si && !data.lat) {
      rows = `<tr><td colspan="2" style="color:var(--text-muted);padding:16px;font-size:12px;">
                No site information available for this station.
              </td></tr>`;
    }
  
    rows += infoRow('<img src="img/CLIMBSLogo.png" alt="CLIMBS" style="height:28px;width:auto;background:white;border-radius:3px;padding:2px 6px;margin-top:2px;">','');

    infoEl.innerHTML = `
      ${photoHTML}
      <table class="site-info-table">
        <tbody>${rows}</tbody>
      </table>`;
  }
  
  function infoRow(label, value) {
    return `<tr><td>${label}</td><td>${value}</td></tr>`;
  }
  
  function buildDepthChips(ports) {
    if (!ports || !ports.length) return '—';

    const depthTypeLabel = { soil_moisture: 'VWC', matric_potential: 'Matric', soil_temp: 'Temp' };
    const groupNames = ['Upper', 'Deeper']; // extend if a station ever has >2 depth zones

    // Dedupe by depth+type, then sort shallow → deep
    const seen  = new Set();
    const clean = [];
    ports.forEach(p => {
      if (!p.depth_cm) return;
      const key = p.depth_cm + p.type;
      if (seen.has(key)) return;
      seen.add(key);
      clean.push(p);
    });
    clean.sort((a, b) => a.depth_cm - b.depth_cm);

    // Chunk into pairs — one physical depth = one VWC sensor + one matric sensor
    const groups = [];
    for (let i = 0; i < clean.length; i += 2) {
      groups.push(clean.slice(i, i + 2));
    }

    let html = '<div class="depth-groups">';
    groups.forEach((group, i) => {
      const label = groupNames[i] || `Depth ${i + 1}`;
      html += `<div class="depth-group">
        <div class="depth-group-label">${label}</div>
        <div class="depth-chips">`;
      group.forEach(p => {
        const typeLbl = depthTypeLabel[p.type] || (p.type.charAt(0).toUpperCase() + p.type.slice(1));
        html += `<span class="depth-chip">${escHtml(String(p.depth_cm))} cm — ${typeLbl}</span>`;
      });
      html += `</div></div>`;
    });
    html += '</div>';
    return html;
  }

  function susceptibilityBadge(val) {
    if (!val) return '<span class="susc-badge susc-unknown">—</span>';
    const v = val.trim().toLowerCase();
    if (v === 'data currently unavailable' || v === 'data unavailable') {
      return '<span class="susc-badge susc-unknown">Data unavailable</span>';
    }
    const cls = {
      'very low':  'susc-very-low',
      'low':       'susc-low',
      'moderate':  'susc-moderate',
      'high':      'susc-high',
      'very high': 'susc-very-high',
    }[v] || 'susc-unknown';
    return `<span class="susc-badge ${cls}">${escHtml(val)}</span>`;
  }
  
  function cameraIcon() {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
      <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/>
      <circle cx="12" cy="13" r="4"/>
    </svg>`;
  }
  
  function escHtml(s) {
    if (!s) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  
  // ────────────────────────────────────────────────────────────────────────────
  // SENSOR DATA TAB
  // ────────────────────────────────────────────────────────────────────────────
  
  function renderDataTab(data) {
    const sensors   = data.latest_sensors || [];
    const moistures = sensors.filter(s => s.type === "soil_moisture");
    const matrics   = sensors.filter(s => s.type === "matric_potential");
    const temps     = sensors.filter(s => s.type === "soil_temp");
    const precips   = sensors.filter(s => s.type === "precipitation");
    const airtemps  = sensors.filter(s => s.type === "air_temp");
    const humidities = sensors.filter(s => s.type === "humidity");
  
    let html = `
      <div style="padding:18px 20px;">
        <div class="section-label">Latest Readings</div>
        <div class="section-label" style="margin-top:-6px;margin-bottom:12px;font-size:10px;">
          Provisional data updated approximately every 45 minutes via Zentra Cloud 2.0 API
        </div>
        <div class="latest-grid">`;
  
    if (!sensors.length) {
      html += `<p style="color:var(--text-muted);font-size:12px;padding:8px 0;grid-column:1/-1;">
                No data cached — check back after a refresh cycle. This station may have cloud connectivity issues. Please contact the <a href="https://kygs.uky.edu/research/landslides/" style="color:var(--text-primary);"  target="_blank" rel="noopener">KGS Landslide Hazards and Engineering Team</a> for latest data.
              </p>`;
    }
  
    // Precipitation: show 24-hr total instead of latest interval reading
    if (precips.length > 0) {
      const rain24 = data.rainfall_24h_mm;
      if (rain24 !== null && rain24 !== undefined) {
        html += `
          <div class="sensor-card sc-precip">
            <div class="sc-type">Precipitation (24h)</div>
            <div class="sc-value">${rain24.toFixed(1)}</div>
            <div class="sc-unit">mm</div>
            <div class="sc-label">Last 24 hours total</div>
          </div>`;
      } else {
        // Fall back to latest reading if 24h can't be computed
        precips.forEach(s => html += sensorCard(s, "sc-precip"));
      }
    }

    // Avg Saturation card — always shown alongside precip
    const satPct = data.latest_saturation_pct ?? null;
    const satAvg = data.latest_saturation_avg ?? null;
    html += `
      <div class="sensor-card sc-moisture">
        <div class="sc-type">Avg Saturation</div>
        <div class="sc-value" style="color:${satPct !== null ? colorToHex(saturationToColor(satAvg)) : 'var(--text-muted)'}">
          ${satPct !== null ? satPct : '—'}
        </div>
        <div class="sc-unit">${satPct !== null ? '%' : ''}</div>
        <div class="sc-label">Avg across all depths</div>
      </div>`;

    moistures.forEach(s => html += sensorCard(s, "sc-moisture"));
    matrics.forEach(s   => html += sensorCard(s, "sc-matric"));
    temps.forEach(s     => html += sensorCard(s, "sc-temp"));
    airtemps.forEach(s  => html += sensorCard(s, "sc-airtemp"));
    humidities.forEach(s => html += sensorCard(s, "sc-humidity"));
  
    html += `</div>`;  // close latest-grid
  
    // Charts
    const chartTypes = [
      { key: "soil_moisture",    label: "Soil Moisture (m³/m³)",          id: "chart-moisture" },
      { key: "matric_potential", label: "Matric (Water) Potential (kPa)", id: "chart-matric"   },
      { key: "soil_temp",        label: "Soil Temperature (°C)",           id: "chart-temp"     },
      { key: "precipitation",    label: "Precipitation (mm)",              id: "chart-precip"   },
      { key: "air_temp",         label: "Air Temperature (°C)",            id: "chart-airtemp"  },
      { key: "humidity",         label: "Relative Humidity (%)",         id: "chart-humidity" },
    ];
  
    html += `<div class="chart-grid">`;
    chartTypes.forEach(ct => {
      const hasData = (data.history || []).some(row =>
        (row.sensors || []).some(s => s.type === ct.key)
      );
      if (!hasData) return;
      html += `
        <div class="chart-section">
          <div class="section-label">${ct.label} — 14-Day History</div>
          <div class="chart-wrapper"><div class="chart-canvas-box"><canvas id="${ct.id}"></canvas></div></div>
        </div>`;
    });
    html += `</div>`; // close chart-grid
  
    html += `</div>`; // close padding wrapper
  
    document.getElementById("tab-data").innerHTML = html;
  
    chartTypes.forEach(ct => {
      if (document.getElementById(ct.id)) {
        renderChart(ct.id, ct.key, data.history || [], ct.label);
      }
    });
  }

  function sensorCard(s, cls) {
    return `
      <div class="sensor-card ${cls}">
        <div class="sc-type">${typeLabel(s.type)}</div>
        <div class="sc-value">${formatVal(s.value, s.type)}</div>
        <div class="sc-unit">${s.unit || ""}</div>
        <div class="sc-label">${s.label || (s.depth_cm ? s.depth_cm + " cm" : "")}</div>
      </div>`;
  }

  function typeLabel(t) {
    return {
      soil_moisture: "Vol. Water Content", matric_potential: "Matric Potential",
      soil_temp: "Soil Temperature", precipitation: "Precipitation",
      atmospheric_pressure: "Atm. Pressure",
      air_temp: "Air Temperature",
      humidity: "Rel. Humidity",
    }[t] || t;
  }

  function formatVal(v, type) {
    if (v === null || v === undefined) return "—";
    if (type === "soil_moisture") return (v * 100).toFixed(1);
    return parseFloat(v).toFixed(1);
  }

  /*
  // ─── Charts ──────────────────────────────────────────────────────────────────
  const CHART_COLORS = {
    soil_moisture:    ["#55afd4", "#4a8fc4", "#3a6fa4", "#2a4f84"],  // blues
    matric_potential: ["#a07dd4", "#8a5fc4", "#7a4fb4", "#6a3fa4"],  // purples
    soil_temp:        ["#e0844a", "#c4703a", "#a85c2a", "#8c481a"],  // ambers
    precipitation:    ["#5ec47f", "#4aaa6a", "#369055", "#227640"],  // greens
    air_temp:           ["#55afd4", "#4a8fc4", "#3a6fa4", "#2a4f84"],  // blues
    humidity:           ["#5ec47f", "#4aaa6a", "#369055", "#227640"],  // greens
  };
  */
  const DEPTH_COLORS = ["#5ec47f","#e07070","#55afd4","#d4a840","#c47fce"]; // one color scheme for all
  //override with depth-based colors since that's more intuitive and the charts are small enough that we don't need separate schemes to differentiate them
  const CHART_COLORS = {
      soil_moisture:    DEPTH_COLORS,  // blues
      matric_potential: DEPTH_COLORS,  // purples
      soil_temp:        DEPTH_COLORS,  // ambers
      precipitation:    DEPTH_COLORS,  // greens
    };

  function renderChart(canvasId, sensorType, history, yLabel) {
    // Use plain object instead of Map for broadest compatibility
    const depthLabels = {}; // key -> label
    history.forEach(row => {
      (row.sensors || []).forEach(s => {
        if (s.type === sensorType) {
          const key = "port_" + s.port;
          if (!Object.prototype.hasOwnProperty.call(depthLabels, key)) {
            depthLabels[key] = s.label || ("Port " + s.port);
          }
        }
      });
    });
    const depthKeys = Object.keys(depthLabels);
    if (!depthKeys.length) return;

    const palette = CHART_COLORS[sensorType] || DEPTH_COLORS;
    const datasets  = depthKeys.map((key, i) => ({
      label:           depthLabels[key],
      data:            [],
      borderColor:     palette[i % palette.length],
      backgroundColor: palette[i % palette.length] + "22",
      borderWidth: 1.5, pointRadius: 0, tension: 0.3, fill: false,
    }));

    history.forEach(row => {
      const dt = new Date(row.datetime);
      depthKeys.forEach((key, di) => {
        const portNum = parseInt(key.replace("port_", ""));
        const sensor  = (row.sensors || []).find(s => s.type === sensorType && s.port === portNum);
        let val = sensor ? sensor.value : null;
        if (sensorType === "soil_moisture" && val !== null) val = parseFloat((val * 100).toFixed(2));
        datasets[di].data.push({ x: dt, y: val });
      });
    });

    const ctx = document.getElementById(canvasId)?.getContext("2d");
    if (!ctx) return;
    const yAxisLabel = sensorType === "soil_moisture"
      ? "VWC (%)"
      : sensorType === "matric_potential"
        ? "Water Potential"
        : (yLabel.match(/\(([^)]+)\)/)?.[1] || yLabel);

    try {
    charts[canvasId] = new Chart(ctx, {
      type: "line",
      data: { datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,   // height comes from .chart-canvas-box (grows in wide mode)
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            display: depthKeys.length > 1,
            labels: { color: "#9ab5a3", font: { family: "DM Mono", size: 12 }, boxWidth: 12 }
          },
          tooltip: {
            backgroundColor: "#151e1a", borderColor: "rgba(120,180,140,0.3)", borderWidth: 1,
            titleColor: "#e8f0eb", bodyColor: "#9ab5a3",
            titleFont: { family: "DM Mono", size: 12 },
            bodyFont:  { family: "DM Mono", size: 12 },
          }
        },
        scales: {
          x: {
            type: "time",
            time: { unit: "day", displayFormats: { day: "MMM d" } },
            grid:  { color: "rgba(120,180,140,0.07)" },
            ticks: { color: "#b8d4c0", font: { family: "DM Mono", size: 11 }, autoSkip: true, autoSkipPadding: 16, maxTicksLimit: 14, maxRotation: 0 }
          },
          y: {
            grid:  { color: "rgba(120,180,140,0.07)" },
            ticks: { color: "#b8d4c0", font: { family: "DM Mono", size: 11 } },
            title: { display: true, text: yAxisLabel, color: "#b8d4c0",
                     font: { family: "DM Mono", size: 11 } }
          }
        }
      }
    });
    } catch(chartErr) {
      console.error("Chart.js error on", canvasId, chartErr);
    }
  }

  function destroyCharts() {
    Object.values(charts).forEach(c => c.destroy());
    charts = {};
  }

  // ─── Init ────────────────────────────────────────────────────────────────────
  view.when(() => {
    loadStations();

    // Show/hide legend expand with the layer toggle
    basemapContent.querySelector("#susceptibility-toggle").addEventListener("click", function () {
      const isOn = !susceptibilityLayer.visible;
      susceptibilityLayer.visible = isOn;
      this.classList.toggle("active", isOn);
      document.getElementById("legend-susceptibility-section").style.display = isOn ? 'block' : 'none';
      if (isOn) legendAutoOpen();
    });

    // If a station ID was passed in the URL hash, open it once markers load
    const hashId = window.location.hash.replace('#', '');
    if (hashId) {
      // Wait for stations to load then zoom + open panel
      const pollForStation = setInterval(() => {
        const match = stationsData.find(s => s.station_id === hashId);
        if (!match) return;
        clearInterval(pollForStation);

        view.goTo({ target: [match.lng, match.lat], zoom: 14 }, { duration: 1200 });
        openPanel(hashId);
      }, 200);

      // Give up after 15 seconds if station never loads
      setTimeout(() => clearInterval(pollForStation), 15000);
    }
  });

}); // end require