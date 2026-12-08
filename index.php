<?php
/**
 * KGS Landslide Monitoring Network
 * index.php — Main map interface
 */
require_once __DIR__ . '/config.php';
?><!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title><?= htmlspecialchars(SITE_NAME) ?></title>
  <meta name="description" content="Interactive landslide soil moisture monitoring network — <?= htmlspecialchars(SITE_ORG) ?>">

  <!-- ArcGIS JS SDK 4.x -->
  <link rel="stylesheet" href="https://js.arcgis.com/4.29/esri/themes/light/main.css">
  <script src="https://js.arcgis.com/4.29/"></script>

  <!-- Chart.js is loaded dynamically inside app.js AFTER ArcGIS require()  -->
  <!-- completes — loading it here conflicts with Dojo's AMD module loader. -->

  <!-- Google Fonts -->
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>

  <link rel="stylesheet" href="css/style.css">
  <link rel="stylesheet" href="css/splash.css">
</head>
<body>
    <!-- GA4 updated Jan 3, 2023 - Google tag (gtag.js) -->
    <script async src="https://www.googletagmanager.com/gtag/js?id=G-GHBYG6LVJQ"></script>
    <script>
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());

      gtag('config', 'G-GHBYG6LVJQ');
      gtag('config', 'UA-3514165-12');
    </script>
<div id="app">

  <!-- ── Header ─────────────────────────────────────────────────────────── -->
  <header id="header">
      <div class="logo-stack">
        <a href="https://kgs.uky.edu" target="_blank" rel="noopener" class="kgs-logo-link" title="Kentucky Geological Survey">
          <img src="https://kgs.uky.edu/kygeode/img/UK-KGSlogos/KGS-new/kgs-logo-final.png"
              alt="Kentucky Geological Survey" class="kgs-logo">
        </a>
        <a href="https://kynsfepscor.uky.edu/climbs/" target="_blank" rel="noopener" class="climbs-logo-link" title="CLIMBS">
          <img src="img/CLIMBSLogo.png" alt="CLIMBS" class="climbs-logo">
        </a>
      </div>
      <div class="header-divider"></div>
      <div class="title-block">
      <h1><?= htmlspecialchars(SITE_NAME) ?></h1>
      <p><?= htmlspecialchars(SITE_ORG) ?> &nbsp;·&nbsp; <?= count(STATIONS) ?> Monitoring Stations</p>
      <p>Provisional data updated approximately every 45 minutes</p>
    </div>
    <div class="header-right">
      <span id="last-updated"></span>
      <button class="info-btn" id="splash-reopen" title="About this application" aria-label="About">
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
          <circle cx="10" cy="10" r="8"/>
          <line x1="10" y1="9" x2="10" y2="14"/>
          <circle cx="10" cy="6.5" r="0.5" fill="currentColor" stroke="none"/>
        </svg>
      </button>
    </div>
  </header>

  <!-- ── Map ────────────────────────────────────────────────────────────── -->
  <div id="map-container">
    <div id="map"></div>
    <div id="map-loading">
      <div class="spinner"></div>
    </div>

    <!-- Mobile map controls toggle -->
    <button id="map-controls-toggle" title="Map Controls">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="3" y1="6" x2="21" y2="6"/>
        <line x1="3" y1="12" x2="21" y2="12"/>
        <line x1="3" y1="18" x2="21" y2="18"/>
      </svg>
    </button>

    <!-- ── Unified Map Legend Panel ─────────────────────────────── -->
    <div id="map-legend-panel">
      <!-- Always-visible header: color bar + collapse toggle -->
      <div id="legend-header">
        <div id="legend-bar-row">
          <div id="legend-sat" style="display:flex;align-items:center;gap:8px;">
            <span class="legend-label">Dry</span>
            <div class="legend-bar"></div>
            <span class="legend-label">Wet</span>
            <span class="legend-unit">(% Saturation)</span>
          </div>
          <div id="legend-precip" style="display:none;align-items:center;gap:8px;">
            <span class="legend-label">0 mm</span>
            <div class="legend-bar-precip"></div>
            <span class="legend-label">50+ mm</span>
            <span class="legend-unit">(24h Precip)</span>
          </div>
        </div>
        <button id="legend-collapse-btn" title="Toggle legend panel" aria-expanded="false">
          <svg id="legend-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12">
            <polyline points="4,10 8,6 12,10"/>
          </svg>
        </button>
      </div>

      <!-- Collapsible body: sections appear when features are active -->
      <div id="legend-body">

        <!-- Time slider section (visible when time slider is active) -->
        <div id="legend-timeslider-section" class="legend-section" style="display:none;">
          <div class="legend-section-divider"></div>
          <div class="legend-section-content">
            <span class="legend-section-label">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" width="11" height="11">
                <circle cx="8" cy="8" r="6"/>
                <polyline points="8,4 8,8 6,10"/>
              </svg>
              14-Day History — <span id="ts-mode-label">Soil Saturation</span>
            </span>
            <div class="legend-slider-row">
              <input type="range" id="time-slider-input" min="0" max="100" value="100" aria-label="time slider">
              <span id="time-slider-status" class="legend-status">Loading…</span>
            </div>
            <span class="legend-hint">◀ drag left for history</span>
          </div>
        </div>

        <!-- Radar section (visible when radar is active) -->
        <div id="legend-radar-section" class="legend-section" style="display:none;">
          <div class="legend-section-divider"></div>
          <div class="legend-section-content">
            <span class="legend-section-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="11" height="11">
                <path d="M12 2a10 10 0 0 1 0 20"/>
                <path d="M12 6a6 6 0 0 1 0 12"/>
                <path d="M12 10a2 2 0 0 1 0 4"/>
              </svg>
              NEXRAD Radar
            </span>
            <div class="legend-radar-row">
              <label class="legend-sub-label">Opacity</label>
              <input type="range" id="radar-opacity" min="0.1" max="1" step="0.05" value="0.7">
              <div class="radar-sep"></div>
              <button id="radar-prev" title="Previous frame">
                <svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12"><polygon points="13,2 3,8 13,14"/></svg>
              </button>
              <button id="radar-play" title="Play/Pause">
                <svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12"><rect x="3" y="2" width="4" height="12"/><rect x="9" y="2" width="4" height="12"/></svg>
              </button>
              <button id="radar-next" title="Next frame">
                <svg viewBox="0 0 16 16" fill="currentColor" width="12" height="12"><polygon points="3,2 13,8 3,14"/></svg>
              </button>
              <span id="radar-time" style="font-family:var(--font-mono);font-size:10px;color:var(--text-muted);min-width:70px;text-align:center;"></span>
              <div class="radar-sep"></div>
              <label class="legend-sub-label">Speed</label>
              <select id="radar-speed" style="background:var(--bg-card);border:1px solid var(--border-bright);color:var(--text-secondary);border-radius:3px;font-size:10px;padding:2px 4px;font-family:var(--font-mono);">
                <option value="1500">Slow</option>
                <option value="1000" selected>Normal</option>
                <option value="500">Fast</option>
              </select>
            </div>
          </div>
        </div>

        <!-- Susceptibility section (visible when susceptibility layer is active) -->
        <div id="legend-susceptibility-section" class="legend-section" style="display:none;">
          <div class="legend-section-divider"></div>
          <div class="legend-section-content">
            <span class="legend-section-label">Landslide Susceptibility</span>
            <div class="legend-susc-row">
              <span class="susc-swatch susc-very-low"></span><span class="legend-sub-label">Low</span>
              <span class="susc-swatch susc-low"></span><span class="legend-sub-label">Low - Moderate</span>
              <span class="susc-swatch susc-moderate"></span><span class="legend-sub-label">Moderate</span>
              <span class="susc-swatch susc-high"></span><span class="legend-sub-label">Moderate - High</span>
              <span class="susc-swatch susc-very-high"></span><span class="legend-sub-label">High</span>
            </div>
          </div>
        </div>

      </div><!-- /legend-body -->
    </div><!-- /map-legend-panel -->

    <!-- ── Station Detail Panel ──────────────────────────────────────── -->
    <div id="detail-panel">
      <div id="panel-header" style="position:relative">
        <div class="panel-title">Select a Station</div>
        <div class="panel-meta"></div>
        <button id="panel-expand" title="Expand panel" aria-label="Expand panel" aria-pressed="false">
          <svg class="icon-expand" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M10 2.5h3.5V6M13.5 2.5 9 7M6 13.5H2.5V10M2.5 13.5 7 9"/>
          </svg>
          <svg class="icon-collapse" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M13.5 6H10V2.5M10 6l4.5-4.5M2.5 10H6v3.5M6 10l-4.5 4.5"/>
          </svg>
        </button>
        <button id="panel-close" title="Close">×</button>
      </div>
      <div id="panel-tabs">
        <button class="panel-tab active" data-tab="info">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">
            <circle cx="8" cy="5" r="1.5" fill="currentColor" stroke="none"/>
            <path d="M8 8 v5" stroke-linecap="round"/>
            <circle cx="8" cy="8" r="6.5"/>
          </svg>
          Station Info
        </button>
        <button class="panel-tab" data-tab="data">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M2 12 L5 8 L8 10 L11 5 L14 7" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          Sensor Data
        </button>
      </div>
      <div id="panel-body" style="flex:1;overflow-y:auto;">
        <div id="tab-info"  class="tab-pane active"></div>
        <div id="tab-data"  class="tab-pane"></div>
      </div>
    </div>

  </div><!-- /map-container -->
</div><!-- /app -->

<script>
  window.STATION_CONFIG = <?= json_encode(array_map(fn($s) => [
    'station_id' => $s['id'],
    'name'       => $s['name'],
    'lat'        => $s['lat'],
    'lng'        => $s['lng'],
    'region'     => $s['region'],
  ], STATIONS)) ?>;
</script>

<script>
  // Splash dismiss
  document.addEventListener('DOMContentLoaded', function() {
      var overlay = document.getElementById('splash-overlay');
      var btn     = document.getElementById('splash-close');

      // Hide splash immediately if ?nosplash param is present
      var params = new URLSearchParams(window.location.search);
      if (params.has('nosplash')) {
          overlay.style.display = 'none';
      }

      function dismiss() {
        overlay.classList.add('splash-hiding');
        setTimeout(function() { overlay.style.display = 'none'; }, 400);
      }
      btn.addEventListener('click', dismiss);

      var reopenBtn = document.getElementById('splash-reopen');
      reopenBtn.addEventListener('click', function() {
        overlay.classList.remove('splash-hiding');
        overlay.style.display = 'flex';
      });
      overlay.addEventListener('click', function(e) {
        if (e.target === overlay) dismiss();
      });
      document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape') dismiss();
      });
  });
</script>
<script src="js/app.js"></script>


<!-- ── Splash Modal ──────────────────────────────────────────────────────── -->
<div id="splash-overlay" role="dialog" aria-modal="true" aria-labelledby="splash-title">
  <div id="splash-modal">

    <div id="splash-header">
      <div class="splash-logo-row" style="display:flex;align-items:center;gap:16px;">
        <a href="https://kygs.uky.edu" target="_blank">
          <img src="https://kgs.uky.edu/kygeode/img/UK-KGSlogos/KGS-new/kgs-logo-final.png"
            alt="Kentucky Geological Survey main page logo" class="splash-logo">
         </a>
         <a href="https://kynsfepscor.uky.edu/climbs/" target="_blank" rel="noopener" class="climbs-logo-link" title="CLIMBS main logo">
          <img src="img/CLIMBSLogo.png" alt="CLIMBS" 
            style="height:44px;width:auto;background:white;border-radius:4px;padding:3px 8px;filter:none;">
          </a>
      </div>
      <div class="splash-tag">Real-Time Monitoring Network</div>
      <h1 id="splash-title"><?= htmlspecialchars(SITE_NAME) ?></h1>
      <p><?= htmlspecialchars(SITE_TAGLINE) ?></p>
      <br>
      <p class="splash-subtitle">Data displayed on this service is provisional and should be used for informational purposes only. 
        For more information about the network, data, or landslide hazards in Kentucky, please contact the 
        <a href="https://kygs.uky.edu/research/landslides/" target="_blank" rel="noopener">KGS Landslide Hazards and Engineering Team</a>.</p>
    </div>

    <div id="splash-body">
      <div class="splash-card" style="margin-bottom:12px;">
        <div class="splash-card-icon">
          <!-- Soil layers icon -->
          <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="4" y="6"  width="24" height="6" rx="2" fill="currentColor" opacity="0.9"/>
            <rect x="4" y="14" width="24" height="6" rx="2" fill="currentColor" opacity="0.6"/>
            <rect x="4" y="22" width="24" height="4" rx="2" fill="currentColor" opacity="0.35"/>
          </svg>
        </div>
        <div class="splash-card-text">
          <strong><?= count(STATIONS) ?> Monitoring Stations</strong>
          <span>Weather station and soil moisture sensors logging volumetric water content and matric potential at two depths. 
            Values on map show the average soil saturation across all depths at that station — the ratio of current soil moisture to the maximum recorded value at each sensor.
            Click the "Saturation" button in the basemap switcher to toggle coloring by 24h rainfall instead.
            <a href="stations.php" target="_blank" rel="noopener" style="color: inherit; text-decoration: underline;">View details for all stations.</a></span>
        </div>
      </div>

      <div class="splash-grid">

        <div class="splash-card">
          <div class="splash-card-icon">
            <!-- Terrain/layers icon -->
            <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M4 24 L10 14 L16 19 L21 10 L28 24 Z" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>
              <line x1="4" y1="24" x2="28" y2="24" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.5"/>
            </svg>
          </div>
          <div class="splash-card-text">
            <strong>Landslide Susceptibility Layer</strong>
            <span>Toggle the Landslide Susceptibility button to overlay KGS's landslide susceptibility model — a lidar-derived, 
              machine-learning classification of slopes prone to landslides. 
              <a href="https://kgs.uky.edu/kgsmap/helpfiles/landslidesusc_help.shtm" target="_blank" rel="noopener" style="color: inherit; text-decoration: underline;">More information</a>.</span>
          </div>
        </div>

        <div class="splash-card">
          <div class="splash-card-icon">
            <!-- Clock/history -->
            <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
              <circle cx="16" cy="16" r="11" stroke="currentColor" stroke-width="2.5"/>
              <polyline points="16,9 16,16 21,20" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
          </div>
          <div class="splash-card-text">
            <strong>14-Day History</strong>
            <span>Click any station bubble to view sensor readings for the most recent two-week period. 
              The time slider allows you to step back through the 14-day soil saturation or 24-hour precipitation history.</span>
          </div>
        </div>

        <div class="splash-card">
          <div class="splash-card-icon">
            <!-- Radar arcs -->
            <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path d="M16 16 A4 4 0 0 1 20 16"  stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
              <path d="M16 16 A8 8 0 0 1 24 16"  stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.7"/>
              <path d="M16 16 A12 12 0 0 1 28 16" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.4"/>
              <line x1="16" y1="4" x2="16" y2="16" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            </svg>
          </div>
          <div class="splash-card-text">
            <strong>Live NEXRAD Radar</strong>
            <span>Toggle the Radar button to overlay real-time precipitation map from the National Weather Service NEXRAD network.</span>
          </div>
        </div>

      <div class="splash-card">
        <div class="splash-card-icon">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M23 4v6h-6"/>
            <path d="M1 20v-6h6"/>
            <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10"/>
            <path d="M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
          </svg>
        </div>
        <div class="splash-card-text">
          <strong>Auto-Refresh</strong>
          <span>Toggle Auto-refresh in the map controls to automatically reload station moisture data every 45 minutes. NEXRAD radar tiles refresh automatically on the same interval whenever the radar overlay is active</span>
        </div>
      </div>

      <div class="splash-card">
        <div class="splash-card-icon">
          <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <circle cx="16" cy="16" r="11" stroke="currentColor" stroke-width="2.5"/>
            <polyline points="16,8 16,16 11,20" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M22 5 L25 2 M25 2 v4 M25 2 h-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="splash-card-text">
          <strong>Time Slider</strong>
          <span>Step back through up to 14 days of soil saturation or 24-hour precipitation history (radar data does not go back in time) using the Time Slider control. 
            Drag left to travel back in time — marker colors update to reflect conditions at that time. Drag fully right to return to live data</span>
        </div>
      </div>

      <div class="splash-card">
        <div class="splash-card-icon">
          <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <rect x="4" y="8" width="11" height="8" rx="2" fill="currentColor" opacity="0.8"/>
            <rect x="17" y="8" width="11" height="8" rx="2" fill="currentColor" opacity="0.4"/>
            <path d="M4 22 h24" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.5"/>
            <path d="M8 22 v3 M16 22 v3 M24 22 v3" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.5"/>
          </svg>
        </div>
        <div class="splash-card-text">
          <strong>Basemap Switcher</strong>
          <span>Switch between ESRI Topo and Kentucky Aerial 3-inch imagery using the basemap control at the top of the map. The aerial layer uses a neutral gray base to fill areas outside KY coverage</span>
        </div>
      </div>
    </div>

    <div class="splash-card" style="margin-bottom:12px;">
      <div class="splash-card-icon">
        <!-- Document/sensor icon -->
        <svg viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
          <rect x="6" y="3" width="16" height="20" rx="2" stroke="currentColor" stroke-width="2.5"/>
          <path d="M10 9 h8 M10 13 h8 M10 17 h5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
          <path d="M18 21 v5 l3-1.5 3 1.5 V21" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" opacity="0.7"/>
        </svg>
      </div>
      <div class="splash-card-text">
        <strong>Sensor Specifications</strong>
        <span>Network instruments include TEROS 12 soil moisture, TEROS 21 matric potential, TEROS 32 field tensiometer, and ATMOS 41 weather station sensors.
          <a href="sensor_specs.pdf" target="_blank" rel="noopener" style="color: inherit; text-decoration: underline;">Download sensor specs (PDF)</a>.
        </span>
      </div>
    </div>

     <div class="splash-how">
        <div class="splash-how-title">Reading the Map</div>
        <div class="splash-how-row">
          <div class="splash-swatch-row">
            <span class="swatch" style="background:#6b3a2a"></span>
            <span class="swatch" style="background:#c4813c"></span>
            <span class="swatch" style="background:#c9a84c"></span>
            <span class="swatch" style="background:#8ab56e"></span>
            <span class="swatch" style="background:#5dba7d"></span>
            <span class="swatch" style="background:#2a7a52"></span>
          </div>
          <div class="splash-swatch-labels">
            <span>Dry</span>
            <span style="margin-left:auto">Wet</span>
          </div>
          <p>Bubble color reflects average soil saturation across all depths at that station — the ratio of current soil moisture to the maximum recorded value at each sensor. 100% means the soil is as wet as it has been observed; values above ~65% indicate conditions favorable for landslide initiation. Raw volumetric water content (VWC, m³/m³) is available in the station detail panel.</p>
        </div>
      </div>

      <div class="splash-footer-note">
        Data refreshed approximately every 45 minutes via Zentra Cloud 2.0 API.
        NEXRAD radar shows live precipitation only and cannot be synced to the time slider.
        Network operated by the <a href="https://kygs.uky.edu/research/landslides/" target="_blank" rel="noopener">Kentucky Geological Survey Landslides Hazards and Engineering Team</a>, University of Kentucky.
        &nbsp;·&nbsp; <a href="sensor_specs.pdf" target="_blank" rel="noopener">Sensor Specifications (PDF)</a>
      </div>

    </div><!-- /splash-body -->

    <div id="splash-actions">
      <button id="splash-close">
        Explore the Network
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M4 10h12M10 4l6 6-6 6"/>
        </svg>
      </button>
    </div>

  </div><!-- /splash-modal -->
</div><!-- /splash-overlay -->


</body>
</html>