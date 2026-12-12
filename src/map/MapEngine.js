function getCurrentWaypoints() {
  return importedWaypoints || generatedWaypoints;
}

function getCurrentPhotos() {
  return importedPhotos || generatedPhotos;
}

// Camera specifications and Aspect Ratio settings (v1.85.0) — encapsulated in MissionStore.state

function setCameraAspectRatio(ratio, skipUpdate = false) {
  const normRatio = (ratio === '16:9') ? '16:9' : '4:3';
  MissionStore.state.CAMERA_ASPECT_RATIO = normRatio;
  if (normRatio === '16:9') {
    MissionStore.state.CAMERA_HFOV = 69.7;
    MissionStore.state.CAMERA_VFOV = 44.2;
  } else {
    MissionStore.state.CAMERA_HFOV = 69.7;
    MissionStore.state.CAMERA_VFOV = 55.2;
  }
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem('aalaapi_camera_aspect_ratio', normRatio); } catch (e) {}
  }
  if (typeof document !== 'undefined') {
    const aspectSelect = document.getElementById('camera-aspect-ratio');
    if (aspectSelect && aspectSelect.value !== normRatio) {
      aspectSelect.value = normRatio;
    }
    const badge = document.getElementById('camera-aspect-ratio-badge');
    if (badge) {
      if (normRatio === '16:9') {
        badge.textContent = '16:9 Widescreen';
        badge.style.background = 'rgba(245, 158, 11, 0.15)';
        badge.style.borderColor = 'rgba(245, 158, 11, 0.3)';
        badge.style.color = '#fbbf24';
      } else {
        badge.textContent = '4:3 Native';
        badge.style.background = 'rgba(6, 182, 212, 0.15)';
        badge.style.borderColor = 'rgba(6, 182, 212, 0.3)';
        badge.style.color = 'var(--accent-cyan)';
      }
    }
    const layerOpticsBadge = document.getElementById('layer-optics-aspect-display');
    if (layerOpticsBadge) {
      if (normRatio === '16:9') {
        layerOpticsBadge.textContent = '16:9 Widescreen';
        layerOpticsBadge.style.background = 'rgba(245, 158, 11, 0.15)';
        layerOpticsBadge.style.borderColor = 'rgba(245, 158, 11, 0.3)';
        layerOpticsBadge.style.color = '#fbbf24';
      } else {
        layerOpticsBadge.textContent = '4:3 Native';
        layerOpticsBadge.style.background = 'rgba(6, 182, 212, 0.15)';
        layerOpticsBadge.style.borderColor = 'rgba(6, 182, 212, 0.3)';
        layerOpticsBadge.style.color = 'var(--accent-cyan)';
      }
    }
    const hfovEl = document.getElementById('camera-hfov');
    const vfovEl = document.getElementById('camera-vfov');
    if (hfovEl) hfovEl.value = String(CAMERA_HFOV);
    if (vfovEl) vfovEl.value = String(CAMERA_VFOV);
  }
  if (typeof flightLayers !== 'undefined' && Array.isArray(flightLayers)) {
    flightLayers.forEach(l => {
      l.cameraAspectRatio = normRatio;
    });
  }
  if (!skipUpdate) {
    const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
    if (activeLayer) {
      activeLayer.cameraAspectRatio = normRatio;
      if (activeLayer.pattern === 'target-splat') {
        if (typeof applyTargetSplatAutoDimensions === 'function' && activeLayer.targetAutoDimensions !== false) {
          applyTargetSplatAutoDimensions(activeLayer);
        } else if (typeof updateTargetSplatDiagram === 'function') {
          updateTargetSplatDiagram(activeLayer);
        }
      }
    }
    if (typeof updateGrid === 'function') updateGrid();
  }
}

// Localhost / offline environment detection utility
function isLocalhostEnvironment() {
  if (typeof window === 'undefined' || !window.location) return false;
  const host = (window.location.hostname || '').toLowerCase();
  const proto = (window.location.protocol || '').toLowerCase();
  return (
    proto === 'file:' ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.local')
  );
}

// Standard satellite, street and night map layers
let streetLayer;
let esriStreetLayer;
let satelliteLayer;
let topoLayer;
let nasaNightLightsLayer;

// FAA Airspace Overlay layers
let vfrSectionalLayer;
let classAirspaceLayer;
let specialUseAirspaceLayer;
let uasFacilityMapLayer;
let uasFacilityMapEnabled = false; // tracks layer-control checkbox state
const LAANC_MIN_ZOOM = 12;         // only load LAANC features at this zoom level or above

let obstaclesLayer;
let obstaclesEnabled = false; // tracks layer-control checkbox state
const OBSTACLES_MIN_ZOOM = 12; // only load obstacles at this zoom level or above

let powerLinesLayer;
let powerLinesEnabled = false; // tracks layer-control checkbox state
const POWER_LINES_MIN_ZOOM = 11; // only load power lines at this zoom level or above

// Remote ID Airspace Overlay
let remoteIdAirspaceLayer;

// FAA Temporary Flight Restrictions (TFR) & NOTAM Ingestion State (shared fields in MissionStore.state)
let tfrAirspaceLayer = null;
let tfrEnabled = false;

// NOAA Weather Overlays (shared weather station fields in MissionStore.state)
let weatherRadarLayer;
let weatherWarningsLayer;
let weatherStationLayer;
let cloudCoverLayer;

// Initialize the application when the DOM is fully loaded
document.addEventListener("DOMContentLoaded", () => {
  // Initialize Theme (Light / Dark)
  initTheme();

  // Safety Disclaimer Check
  const accepted = localStorage.getItem('aalaapi_sky_disclaimer_accepted');
  const disclaimerModal = document.getElementById('disclaimer-modal');
  if (accepted !== 'true') {
    if (disclaimerModal) {
      disclaimerModal.classList.remove('hidden');
    }
  }

  // Wires up Disclaimer elements
  const agreeCheckbox = document.getElementById('disclaimer-agree-checkbox');
  const proceedBtn = document.getElementById('disclaimer-proceed-btn');
  if (agreeCheckbox && proceedBtn && disclaimerModal) {
    agreeCheckbox.addEventListener('change', (e) => {
      proceedBtn.disabled = !e.target.checked;
      if (e.target.checked) {
        proceedBtn.style.opacity = '1.0';
        proceedBtn.style.cursor = 'pointer';
      } else {
        proceedBtn.style.opacity = '0.5';
        proceedBtn.style.cursor = 'not-allowed';
      }
    });

    proceedBtn.addEventListener('click', () => {
      localStorage.setItem('aalaapi_sky_disclaimer_accepted', 'true');
      disclaimerModal.classList.add('hidden');
      showWelcomeTourBanner();
    });
  } else if (accepted === 'true') {
    showWelcomeTourBanner();
  }

  // Restore unit system selection
  const savedUnit = localStorage.getItem('aalaapi_sky_unit_system') || 'imperial';
  const unitSystemEl = document.getElementById('unit-system');
  if (unitSystemEl) {
    unitSystemEl.value = savedUnit;
    MissionStore.state.cachedUnitSystem = savedUnit;
  }

  // Restore all range sliders and configurations from localStorage
  restoreSettingsFromLocalStorage();

  initMap();
  initUIEventListeners();
  initMobileNav();
  initGeolocation(); // Wires up the Locate Me button — does NOT auto-request permission
  initAutoPlan();
  initPatternSelectorCards();
  initHeadingHelpDrawer();
  // No updateGrid() here — map starts clean; user clicks map or uses Auto-Plan/Import to begin
  syncDisplayValues();
  togglePatternParameters();

  if (typeof updateSolarEphemeris === 'function') {
    updateSolarEphemeris();
    if (typeof setInterval === 'function' && !solarEphemerisTickerInterval) {
      MissionStore.state.solarEphemerisTickerInterval = setInterval(() => {
        if (typeof updateSolarEphemeris === 'function') {
          updateSolarEphemeris();
        }
      }, 60000);
    }
  }
});

// Initialize Leaflet Map
function initMap() {
  // Default to Grand Village of the Illinois / Utica, IL (Historic Miami-Illinois tribe settlement & rural cornfield)
  const defaultLat = 41.3215;
  const defaultLng = -88.9950;

  // Use the last known location as the starting view if cached, so mobile
  // users land on their area without needing a GPS fix on every session.
  let startLat = defaultLat;
  let startLng = defaultLng;
  try {
    const cached = JSON.parse(localStorage.getItem('aalaapi_sky_last_location'));
    if (cached && typeof cached.lat === 'number' && typeof cached.lon === 'number') {
      startLat = cached.lat;
      startLng = cached.lon;
    }
  } catch (e) { /* ignore — fall back to default */ }

  // Initialize Map
  MissionStore.state.map = L.map('map', {
    zoomControl: false // We will add zoom control on top-left instead of default top-left
  }).setView([startLat, startLng], 17);
  if (typeof window !== 'undefined') window.map = map;
  if (typeof global !== 'undefined') global.map = map;

  // Add zoom control to top-left
  L.control.zoom({ position: 'topleft' }).addTo(map);

  // Defensive guard for Leaflet zoom animations: prevent 'Cannot read properties of null (reading _latLngToNewLayerPoint)'
  // if a popup or tooltip was detached or unmapped while a zoom animation fired.
  if (typeof L !== 'undefined') {
    if (L.Popup && L.Popup.prototype && L.Popup.prototype._animateZoom) {
      const _origPopupAnimateZoom = L.Popup.prototype._animateZoom;
      L.Popup.prototype._animateZoom = function(opt) {
        if (!this._map) {
          if (this._source && this._source._map) {
            this._map = this._source._map;
          } else {
            return;
          }
        }
        return _origPopupAnimateZoom.call(this, opt);
      };
    }
    if (L.Tooltip && L.Tooltip.prototype && L.Tooltip.prototype._animateZoom) {
      const _origTooltipAnimateZoom = L.Tooltip.prototype._animateZoom;
      L.Tooltip.prototype._animateZoom = function(opt) {
        if (!this._map) {
          if (this._source && this._source._map) {
            this._map = this._source._map;
          } else {
            return;
          }
        }
        return _origTooltipAnimateZoom.call(this, opt);
      };
    }
  }

  // Map Tile & Spatial Asset Proxy Interceptor (Issue #91)
  if (typeof L !== 'undefined' && L.TileLayer && !L.TileLayer.prototype._proxyHookInstalled) {
    L.TileLayer.prototype._proxyHookInstalled = true;
    const _origGetTileUrl = L.TileLayer.prototype.getTileUrl;
    L.TileLayer.prototype.getTileUrl = function(coords) {
      const tileUrl = _origGetTileUrl.call(this, coords);
      if (!tileUrl) return tileUrl;
      if (typeof getBridgeProxyUrl === 'function') {
        return getBridgeProxyUrl(tileUrl);
      }
      return tileUrl;
    };
  }

  // Setup Tile Layers
  streetLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 22,
    maxNativeZoom: 19,
    className: 'aalaapi-base-tile-layer aalaapi-base-street',
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  });

  esriStreetLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 22,
    maxNativeZoom: 19,
    className: 'aalaapi-base-tile-layer aalaapi-base-street',
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, DeLorme, NAVTEQ, TomTom, Intermap, iPC, USGS, FAO, NPS, NRCAN, GeoBase, Kadaster NL, Ordnance Survey, Esri Japan, METI, Esri China (Hong Kong), and the GIS User Community'
  });

  satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
    maxZoom: 22,
    maxNativeZoom: 19,
    className: 'aalaapi-base-tile-layer aalaapi-base-satellite',
    attribution: 'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community'
  });

  topoLayer = L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    className: 'aalaapi-base-tile-layer aalaapi-base-topo',
    attribution: 'Map data: &copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="http://viewfinderpanoramas.org">SRTM</a> | Map style: &copy; <a href="https://opentopomap.org">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/">CC-BY-SA</a>)'
  });

  // NASA Earth at Night (Black Marble / VIIRS Night Lights) Overlay (v1.161.0 - Issue #143, fixed v1.163.1)
  nasaNightLightsLayer = L.tileLayer('https://gibs.earthdata.nasa.gov/wmts/epsg3857/best/VIIRS_Black_Marble/default//GoogleMapsCompatible_Level8/{z}/{y}/{x}.png', {
    maxZoom: 22,
    maxNativeZoom: 8,
    minZoom: 1,
    opacity: 0.65,
    attribution: 'Imagery &copy; NASA Earth Applied Sciences / GIBS Black Marble'
  });

  if (typeof window !== 'undefined') {
    window.nasaNightLightsLayer = nasaNightLightsLayer;
  }
  if (typeof global !== 'undefined') {
    global.nasaNightLightsLayer = nasaNightLightsLayer;
  }

  // Default to Satellite View (best for drone planning)
  satelliteLayer.addTo(map);

  // If NASA Night Lights overlay was enabled in settings, add it to map
  if (typeof isNightAutoNasaEnabled === 'function' && isNightAutoNasaEnabled()) {
    nasaNightLightsLayer.addTo(map);
  }

  // Initialize Airspace Overlays
  // VFR tile layer — always available (standard L.tileLayer, no Esri dependency)
  vfrSectionalLayer = L.tileLayer('https://tiles.arcgis.com/tiles/ssFJjBXIUyZDrSYZ/arcgis/rest/services/VFR_Sectional/MapServer/WMTS/tile/1.0.0/VFR_Sectional/default/default028mm/{z}/{y}/{x}', {
    maxZoom: 22,
    maxNativeZoom: 11, // FAA tiles only go to zoom 11 globally; browser upscales beyond that
    minZoom: 4,
    attribution: 'FAA VFR Sectional Chart'
  });
  vfrSectionalLayer.setOpacity(0.55); // Default opacity so base map shows through

  // Esri FeatureServer layers — only initialize if esri-leaflet CDN loaded successfully
  if (typeof L !== 'undefined' && L.esri) {
    classAirspaceLayer = L.esri.featureLayer({
      url: 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Class_Airspace/FeatureServer/0',
      style: function (feature) {
        const type = feature.properties.CLASS;
        let color = '#3b82f6'; // default blue
        if (type === 'B') color = '#2563eb'; // Class B: deep blue
        else if (type === 'C') color = '#a855f7'; // Class C: magenta/purple
        else if (type === 'D') color = '#ec4899'; // Class D: hot pink
        else if (type === 'E') color = '#10b981'; // Class E: emerald green
        return { color: color, weight: 1.5, fillOpacity: 0.15 };
      },
      onEachFeature: function (feature, layer) {
        const props = feature.properties;
        const title = `<b>Class ${props.CLASS} Controlled Airspace</b><br>Ceiling: ${props.CEILING || 'Unknown'}<br>Floor: ${props.FLOOR || 'Unknown'}<br>Sector: ${props.SECTOR || 'Main'}`;
        layer.bindPopup(title);
      }
    });

    specialUseAirspaceLayer = L.esri.featureLayer({
      url: 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Special_Use_Airspace/FeatureServer/0',
      style: function (feature) {
        const type = feature.properties.TYPE_CODE;
        let color = '#ef4444'; // Red for restricted/prohibited
        if (type === 'WARNING_AREA' || type === 'MOA') color = '#f59e0b'; // Amber for warning/MOAs
        return { color: color, weight: 1.5, fillOpacity: 0.2 };
      },
      onEachFeature: function (feature, layer) {
        const props = feature.properties;
        const title = `<b>Special Use Airspace</b><br>Name: ${props.NAME}<br>Type: ${props.TYPE_CODE}<br>Ceiling: ${props.CEILING || 'Unknown'}<br>Floor: ${props.FLOOR || 'Unknown'}`;
        layer.bindPopup(title);
      }
    });

    uasFacilityMapLayer = L.esri.featureLayer({
      url: 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/FAA_UAS_FacilityMap_Data/FeatureServer/0',
      // Start with an impossible where clause so no data loads until the user zooms in
      where: '1=0',
      style: function (feature) {
        const ceiling = feature.properties.CEILING;
        let color = '#10b981'; // Green for 400ft ceiling
        if (ceiling === 0) color = '#ef4444'; // Red for 0ft ceiling (highly restricted)
        else if (ceiling <= 100) color = '#f97316'; // Orange (50-100ft)
        else if (ceiling <= 200) color = '#f59e0b'; // Amber (150-200ft)
        else if (ceiling <= 300) color = '#eab308'; // Yellow (250-300ft)
        return { color: color, weight: 1, fillOpacity: 0.15, dashArray: '3, 3' };
      },
      onEachFeature: function (feature, layer) {
        const props = feature.properties;
        const title = `<b>UAS Facility Map Grid (LAANC)</b><br>Max Allowed Height: <b>${props.CEILING} ft</b><br>Airport: ${props.AIRPORT_NAME || 'N/A'}`;
        layer.bindPopup(title);
        if (props.CEILING !== undefined) {
          layer.bindTooltip(`${props.CEILING}ft`, { permanent: true, direction: 'center', className: 'uasfm-grid-label' });
        }
      }
    });

    obstaclesLayer = L.esri.featureLayer({
      url: 'https://services6.arcgis.com/ssFJjBXIUyZDrSYZ/arcgis/rest/services/Digital_Obstacle_File/FeatureServer/0',
      where: '1=0', // Start with impossible clause like LAANC
      pointToLayer: function (geojson, latlng) {
        return L.circleMarker(latlng, {
          radius: 5,
          fillColor: "#f97316", // orange
          color: "#fff",
          weight: 1,
          opacity: 1,
          fillOpacity: 0.8
        });
      },
      onEachFeature: function (feature, layer) {
        const props = feature.properties;
        const title = `<b>FAA Obstacle</b><br>Type: ${props.Type_Code || 'Unknown'}<br>Height (AGL): <b>${props.AGL || 'N/A'} ft</b><br>Height (AMSL): ${props.AMSL || 'N/A'} ft`;
        layer.bindPopup(title);
      }
    });

    powerLinesLayer = L.esri.featureLayer({
      url: 'https://services1.arcgis.com/Hp6G80Pky0om7QvQ/arcgis/rest/services/Electric_Power_Transmission_Lines/FeatureServer/0',
      where: '1=0', // Start with impossible clause like LAANC
      style: function (feature) {
        return {
          color: "#fde047", // yellow
          weight: 2,
          opacity: 0.8
        };
      },
      onEachFeature: function (feature, layer) {
        const props = feature.properties;
        let title = '<b>Power Transmission Line</b>';
        if (props.OWNER) title += '<br>Owner: ' + props.OWNER;
        if (props.VOLTAGE) title += '<br>Voltage: <b>' + props.VOLTAGE + ' kV</b>';
        if (props.STATUS) title += '<br>Status: ' + props.STATUS;
        if (props.TYPE) title += '<br>Type: ' + props.TYPE;
        layer.bindPopup(title);
      }
    });
  } else {
    Logger.warn('Esri Leaflet not loaded — FAA FeatureServer airspace layers unavailable. VFR Sectional Chart (tile layer) still available.');
  }

  // Initialize NOAA Weather Overlays (WMS)
  weatherRadarLayer = L.tileLayer.wms('https://opengeo.ncep.noaa.gov/geoserver/ows', {
    layers: 'conus:conus_bref_qcd',
    format: 'image/png',
    transparent: true,
    opacity: 0.45,
    attribution: 'NOAA/NWS NEXRAD'
  });

  weatherWarningsLayer = L.tileLayer.wms('https://opengeo.ncep.noaa.gov/geoserver/ows', {
    layers: 'wwa:hazards',
    format: 'image/png',
    transparent: true,
    opacity: 0.35,
    attribution: 'NOAA/NWS Hazards'
  });

  // Satellite Cloud Cover Overlay (NOAA GOES / IEM Infrared - Free, Open, Zero API Key)
  cloudCoverLayer = L.tileLayer('https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/goes_east_conus_ch13/{z}/{x}/{y}.png', {
    maxZoom: 22,
    maxNativeZoom: 8,
    opacity: 0.50,
    attribution: 'NOAA GOES / IEM'
  });

  const isLocal = isLocalhostEnvironment();
  const osmStreetLabel = isLocal ? "Street Map (OSM - Disabled on Localhost)" : "Street Map (OpenStreetMap)";

  // Add Layer Control — include only layers that successfully initialized
  const baseMaps = {
    "Satellite View": satelliteLayer,
    "Street Map (Esri)": esriStreetLayer,
    [osmStreetLabel]: streetLayer,
    "Topography Map": topoLayer
  };

  const overlays = {
    "NASA Earth at Night (VIIRS Lights)": nasaNightLightsLayer,
    "VFR Sectional Chart (US Only)": vfrSectionalLayer
  };
  if (classAirspaceLayer) overlays["Controlled Airspace (Class B/C/D/E) (US Only)"] = classAirspaceLayer;
  if (specialUseAirspaceLayer) overlays["Restricted & Special Use Airspace (US Only)"] = specialUseAirspaceLayer;
  if (uasFacilityMapLayer) overlays["UAS Facility Maps (LAANC) (US Only)"] = uasFacilityMapLayer;
  if (obstaclesLayer) overlays["Obstacles & Antennas (FAA) (US Only)"] = obstaclesLayer;
  if (powerLinesLayer) overlays["Power Lines (HIFLD) (US Only)"] = powerLinesLayer;

  // Temporary Flight Restrictions (TFR) & NOTAM Airspace Overlay
  tfrAirspaceLayer = L.geoJSON(null, {
    style: function(feature) {
      const props = feature.properties || {};
      const isStadium = props.isStadium || (props.TYPE === 'STADIUM' || props.LEGAL === 'STADIUM' || (props.TITLE && props.TITLE.toLowerCase().includes('stadium')) || (props.NAME && (props.CITY || props.OBJECTID)));
      if (isStadium) {
        return {
          color: '#a78bfa',
          weight: 1.8,
          dashArray: '5, 4',
          fillColor: '#8b5cf6',
          fillOpacity: 0.12
        };
      }
      const status = props.temporalStatus || (props.isActiveTfr === false ? 'STANDBY' : 'ACTIVE');
      if (status === 'UPCOMING') {
        return {
          color: '#f59e0b',
          weight: 2.0,
          dashArray: '8, 5',
          fillColor: '#f59e0b',
          fillOpacity: 0.08
        };
      }
      if (status === 'EXPIRED') {
        return {
          color: '#64748b',
          weight: 1.5,
          dashArray: '3, 4',
          fillColor: '#64748b',
          fillOpacity: 0.04
        };
      }
      return {
        color: '#dc2626',
        weight: 2.2,
        dashArray: '6, 4',
        fillColor: '#ef4444',
        fillOpacity: 0.22
      };
    },
    pointToLayer: function(feature, latlng) {
      const props = feature.properties || {};
      const isStadium = props.isStadium || (props.TYPE === 'STADIUM' || props.LEGAL === 'STADIUM' || (props.TITLE && props.TITLE.toLowerCase().includes('stadium')) || (props.NAME && (props.CITY || props.OBJECTID)));
      if (isStadium) {
        // 3 Nautical Miles = 5556 meters
        return L.circle(latlng, {
          radius: 5556,
          color: '#a78bfa',
          weight: 1.8,
          dashArray: '5, 4',
          fillColor: '#8b5cf6',
          fillOpacity: 0.12
        });
      }
      const status = props.temporalStatus || (props.isActiveTfr === false ? 'STANDBY' : 'ACTIVE');
      if (status === 'UPCOMING') {
        return L.circleMarker(latlng, {
          radius: 6,
          color: '#ffffff',
          weight: 1.5,
          fillColor: '#f59e0b',
          fillOpacity: 0.9
        });
      }
      return L.circleMarker(latlng, {
        radius: 6,
        color: '#ffffff',
        weight: 1.5,
        fillColor: '#ef4444',
        fillOpacity: 0.9
      });
    },
    onEachFeature: function(feature, layer) {
      const props = feature.properties || {};
      const notamId = props.notam_id || props.NOTAM_KEY || feature.id || 'FAA TFR';
      const title = props.title || props.TITLE || props.NAME || props.TxtName || 'Temporary Flight Restriction';
      const isStandbyStadium = (props.isStadium || props.TYPE === 'STADIUM' || props.type === 'STADIUM' || (props.NAME && (props.CITY || props.OBJECTID))) && props.isActiveTfr === false;
      const status = props.temporalStatus || (isStandbyStadium ? 'STANDBY' : (props.isActiveNow ? 'ACTIVE' : (props.isUpcoming ? 'UPCOMING' : 'ACTIVE')));
      const type = isStandbyStadium ? 'STADIUM' : (props.type || props.LEGAL || props.TYPE_CODE || 'RESTRICTION');
      const state = props.state || props.STATE || '';
      const cDist = props.distanceKm != null ? formatTfrDistance(props.distanceKm, props.isInside, props.compassDir) : '';
      const schedule = props.scheduleText || props.effectiveTime || '';
      const countdown = props.countdownText || '';
      
      let popupHtml = `<div style="font-size:0.78rem; line-height:1.4; min-width:210px;">`;
      if (isStandbyStadium) {
        const locationStr = [props.city || props.CITY, state].filter(Boolean).join(', ');
        popupHtml += `<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:4px;"><span style="background:rgba(139,92,246,0.25); color:#c4b5fd; border:1px solid rgba(139,92,246,0.4); font-size:0.65rem; font-weight:700; padding:1px 6px; border-radius:4px;">STADIUM ADVISORY</span><span style="color:#34d399; font-size:0.7rem; font-weight:600;">Standby</span></div>`;
        popupHtml += `<div style="font-weight:700; color:#fff; font-size:0.92rem; margin-bottom:4px;">🏟️ ${title}</div>`;
        if (locationStr) popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Location: <b>${locationStr}</b></div>`;
        popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Rule: <b>14 CFR § 99.7 (3 NM • 3,000 ft AGL)</b></div>`;
        popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Window: <b>Event start -1h to end +1h (30k+ seats)</b></div>`;
      } else {
        const statusBadgeStyle = status === 'UPCOMING'
          ? 'background:rgba(6,182,212,0.2); color:#38bdf8; border:1px solid rgba(6,182,212,0.4);'
          : (status === 'EXPIRED'
            ? 'background:rgba(100,116,139,0.2); color:#94a3b8; border:1px solid rgba(100,116,139,0.4);'
            : 'background:#ef4444; color:#fff;');
        popupHtml += `<div style="display:flex; align-items:center; justify-content:space-between; margin-bottom:4px;">` +
          `<div style="display:flex; align-items:center; gap:6px;"><span style="background:rgba(255,255,255,0.08); color:var(--text-main); font-size:0.65rem; font-weight:700; padding:1px 5px; border-radius:4px; border:1px solid var(--border-color);">TFR NOTAM</span><strong style="color:var(--text-main); font-size:0.85rem;">${notamId}</strong></div>` +
          `<span style="${statusBadgeStyle} font-size:0.62rem; font-weight:700; padding:1px 5px; border-radius:4px;">${status}</span>` +
          `</div>`;
        popupHtml += `<div style="font-weight:600; color:#38bdf8; margin-bottom:4px;">${title}</div>`;
        if (type) popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Type: <b>${type}</b> ${state ? `(${state})` : ''}</div>`;
        if (countdown) {
          const cColor = status === 'UPCOMING' ? 'var(--accent-cyan)' : (status === 'ACTIVE' ? '#f59e0b' : 'var(--text-muted)');
          popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Timing: <b style="color:${cColor};">⏱️ ${countdown}</b></div>`;
        }
        if (schedule) popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Schedule: <b>${schedule}</b></div>`;
        if (props.altitude) popupHtml += `<div style="color:var(--text-muted); font-size:0.72rem;">Altitudes: <b>${props.altitude}</b></div>`;
      }
      if (cDist) popupHtml += `<div style="color:${props.isInside ? '#ef4444' : '#34d399'}; font-weight:700; font-size:0.74rem; margin-top:4px;">Proximity: ${cDist}</div>`;
      popupHtml += `<div style="margin-top:8px; display:flex; gap:6px;">`;
      popupHtml += `<button type="button" class="btn-sm" style="padding:2px 8px; font-size:0.68rem; background:var(--accent-cyan); color:#0f172a; font-weight:700; border:none; border-radius:4px; cursor:pointer;" onclick="openTfrBriefingModal('${notamId}')">📄 View Briefing</button>`;
      popupHtml += `</div>`;
      popupHtml += `</div>`;
      layer.bindPopup(popupHtml);
    }
  });
  overlays["Temporary Flight Restrictions (TFR / NOTAM) (US Only)"] = tfrAirspaceLayer;
  
  // Weather Overlays
  weatherStationLayer = L.layerGroup().addTo(map);
  overlays["Weather Observation Station (NWS)"] = weatherStationLayer;
  overlays["Weather Radar (NEXRAD) (US Only)"] = weatherRadarLayer;
  overlays["Weather Warnings (NWS Hazards) (US Only)"] = weatherWarningsLayer;
  overlays["☁️ Satellite Cloud Cover (IR)"] = cloudCoverLayer;

  // Live Remote ID Airspace Overlay (Drones & Takeoff Locations)
  remoteIdAirspaceLayer = L.layerGroup().addTo(map);
  overlays["Live Remote ID Airspace (Drone & Takeoff)"] = remoteIdAirspaceLayer;
  if (typeof RemoteIdRadar !== 'undefined' && RemoteIdRadar) {
    RemoteIdRadar.layerGroup = remoteIdAirspaceLayer;
  }

  // Live Manned Aircraft Airspace Overlay (ADS-B / Mode S)
  const adsbAirspaceLayer = L.layerGroup().addTo(map);
  overlays["Manned Aircraft (ADS-B Airspace)"] = adsbAirspaceLayer;
  if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
    AdsbAirspaceManager.layerGroup = adsbAirspaceLayer;
  }

  // Predictive Trajectory Cones Overlay (ADS-B 2D) - positioned next to Manned Aircraft (ADS-B Airspace)
  const adsbConeLayer = L.layerGroup();
  const savedShowCones = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_adsb_show_cones') : null;
  if (savedShowCones !== 'false') {
    adsbConeLayer.addTo(map);
  }
  overlays["Manned Aircraft (Predictive Cones)"] = adsbConeLayer;
  if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
    AdsbAirspaceManager.coneLayerGroup = adsbConeLayer;
    AdsbAirspaceManager.showCones = (savedShowCones !== 'false');
  }

  // Photo Inspection & Ground Coverage Footprint Overlays (2D)
  if (!photoFootprintsGroup) {
    MissionStore.state.photoFootprintsGroup = L.layerGroup();
  }
  if (!photoInspectionGroup) {
    MissionStore.state.photoInspectionGroup = L.layerGroup().addTo(map);
  }

  // By default, 2D Photo Coverage Footprints start OFF unless user explicitly enabled them in localStorage
  const savedShow2dFootprints = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_show_2d_photo_footprints') : null;
  if (savedShow2dFootprints === 'true') {
    photoFootprintsGroup.addTo(map);
  }

  overlays["Photo Coverage Footprints (2D)"] = photoFootprintsGroup;
  overlays["Photo Inspection Pins (2D)"] = photoInspectionGroup;

  // Stitched Orthomosaic Field Preview Overlay (2D) (Issue #305)
  if (!stitchedOrthomosaicGroup) {
    stitchedOrthomosaicGroup = L.layerGroup().addTo(map);
  }
  overlays["🗺️ Field Stitched Orthomosaic (2D)"] = stitchedOrthomosaicGroup;

  // Solar & Lunar Ephemeris & Shadow Vector Overlay (2D) (v1.157.0 - Issue #141, v1.161.0 - Issue #143)
  if (!solarOverlaysGroup) {
    MissionStore.state.solarOverlaysGroup = L.layerGroup().addTo(map);
  }
  overlays["☀️/🌙 Celestial Vector & Shadow Casting (2D)"] = solarOverlaysGroup;

  // Ground Observer Acoustic Contours Overlay (2D) (v1.164.0)
  if (!acousticOverlaysGroup) {
    MissionStore.state.acousticOverlaysGroup = L.layerGroup();
  }
  if (typeof window !== 'undefined') {
    window.acousticOverlaysGroup = acousticOverlaysGroup;
  }
  const savedShow2dAcoustic = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_show_2d_acoustic_contours') : null;
  if (savedShow2dAcoustic === 'true') {
    acousticOverlaysGroup.addTo(map);
    const toggle2dEl = (typeof document !== 'undefined') ? document.getElementById('acoustic-map-overlay-toggle') : null;
    if (toggle2dEl) toggle2dEl.checked = true;
  }
  overlays["🔊 Ground Noise Contours (dBA) (2D)"] = acousticOverlaysGroup;

  // Digital Elevation Model (DEM) Grid & Terrain Heatmap (2D) (v1.193.0 - Issue #168)
  let demGridOverlayGroup = (typeof window !== 'undefined' && window.demGridOverlayGroup) ? window.demGridOverlayGroup : null;
  if (!demGridOverlayGroup) {
    demGridOverlayGroup = L.layerGroup();
  }
  if (typeof window !== 'undefined') {
    window.demGridOverlayGroup = demGridOverlayGroup;
  }
  const savedShow2dDemGrid = (typeof localStorage !== 'undefined') ? localStorage.getItem('aalaapi_show_2d_dem_grid') : null;
  if (savedShow2dDemGrid === 'true') {
    demGridOverlayGroup.addTo(map);
  }
  overlays["⛰️ Elevation DEM Grid & Terrain Heatmap (2D)"] = demGridOverlayGroup;

  // Defensive override on prototype BEFORE instantiation: enforce touch-first, explicit click-to-open
  // across all platforms and completely prevent hover expansion on desktop per Section 19.
  if (typeof L !== 'undefined' && L.Control && L.Control.Layers) {
    L.Control.Layers.prototype._expandIfNotCollapsed = function () { return this; };
  }

  const layerControl = L.control.layers(baseMaps, overlays, { position: 'topleft', collapsed: true }).addTo(map);

  // Configure Click-to-Toggle and Touch-First Interaction (Issue #282)
  // Disable Leaflet's default hover-expansion on desktop, and ensure reliable touch toggle on Android.
  const layerContainer = (layerControl && typeof layerControl.getContainer === 'function') ? layerControl.getContainer() : null;
  if (layerContainer) {
    // 1. Remove hover expansion listeners
    if (typeof L !== 'undefined' && L.DomEvent) {
      try {
        L.DomEvent.off(layerContainer, 'mouseover');
        L.DomEvent.off(layerContainer, 'mouseout');
        L.DomEvent.off(layerContainer, 'mouseenter');
        L.DomEvent.off(layerContainer, 'mouseleave');
      } catch (_) {}
    }
    // Defensive override: enforce explicit click-to-open across all platforms
    layerControl._expandIfNotCollapsed = function () { return this; };

    // 2. Click/Tap-to-Toggle on toggle link
    const toggleLink = layerControl._layersLink || layerContainer.querySelector('.leaflet-control-layers-toggle');
    if (toggleLink) {
      if (typeof L !== 'undefined' && L.DomEvent) {
        try {
          L.DomEvent.off(toggleLink, 'click');
          L.DomEvent.off(toggleLink, 'focus');
        } catch (_) {}
      }

      const toggleLayersMenu = (e) => {
        if (e) {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          if (typeof e.stopPropagation === 'function') e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        }
        if (layerContainer.classList.contains('leaflet-control-layers-expanded')) {
          layerControl.collapse();
        } else {
          layerControl.expand();
        }
      };

      if (typeof L !== 'undefined' && L.DomEvent) {
        L.DomEvent.on(toggleLink, 'click', toggleLayersMenu);
        L.DomEvent.on(toggleLink, 'pointerdown', L.DomEvent.stopPropagation);
        L.DomEvent.on(toggleLink, 'touchstart', L.DomEvent.stopPropagation);
      } else {
        toggleLink.addEventListener('click', toggleLayersMenu);
      }
    }

    // 3. Stop touch/pointer propagation on layer container to prevent map click dismissing the menu prematurely on mobile
    if (typeof L !== 'undefined' && L.DomEvent) {
      L.DomEvent.on(layerContainer, 'pointerdown', L.DomEvent.stopPropagation);
      L.DomEvent.on(layerContainer, 'touchstart', L.DomEvent.stopPropagation);
    }

    // 4. Inject mobile-friendly Header & Close Button into layers list section
    const listSection = layerControl._section || layerContainer.querySelector('.leaflet-control-layers-list');
    if (listSection && !listSection.querySelector('.leaflet-control-layers-header')) {
      const headerEl = document.createElement('div');
      headerEl.className = 'leaflet-control-layers-header';
      headerEl.innerHTML = `
        <span class="leaflet-control-layers-title">🗺️ Map Layers &amp; Overlays</span>
        <button type="button" class="leaflet-control-layers-close-btn" aria-label="Close Map Layers" title="Close Map Layers">✕</button>
      `;
      const closeBtn = headerEl.querySelector('.leaflet-control-layers-close-btn');
      if (closeBtn) {
        const handleClose = (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          layerControl.collapse();
        };
        closeBtn.addEventListener('click', handleClose);
        closeBtn.addEventListener('touchend', handleClose);
      }
      listSection.insertBefore(headerEl, listSection.firstChild);
    }

    // 5. Inject Sticky Footer & Full-Width Done/Close Button at bottom of layers list (v1.242.10 - Issue #283)
    if (listSection && !listSection.querySelector('.leaflet-control-layers-footer')) {
      const footerEl = document.createElement('div');
      footerEl.className = 'leaflet-control-layers-footer';
      footerEl.innerHTML = `
        <button type="button" class="leaflet-control-layers-done-btn" aria-label="Close Map Layers Menu" title="Close Map Layers">✕ Close Menu</button>
      `;
      const doneBtn = footerEl.querySelector('.leaflet-control-layers-done-btn');
      if (doneBtn) {
        const handleClose = (e) => {
          if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
          layerControl.collapse();
        };
        doneBtn.addEventListener('click', handleClose);
        doneBtn.addEventListener('touchend', handleClose);
      }
      listSection.appendChild(footerEl);
    }

    // 6. Keyboard Escape support to collapse layers menu when expanded (v1.242.10 - Issue #283)
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && layerContainer.classList.contains('leaflet-control-layers-expanded')) {
          layerControl.collapse();
        }
      });
    }
  }

  // On-map DEM Elevation Legend (v1.193.0 - Issue #168)
  const demLegendControl = L.control({ position: 'bottomleft' });
  demLegendControl.onAdd = function () {
    const div = L.DomUtil.create('div', 'map-legend glass dem-grid-legend');
    L.DomEvent.disableClickPropagation(div);
    div.id = 'dem-grid-legend-container';
    div.style.display = 'none';
    div.style.padding = '6px 10px';
    div.style.fontSize = '0.72rem';
    div.style.marginBottom = '6px';
    div.innerHTML = `
      <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 4px;">
        <span style="font-weight: 700; color: var(--accent-cyan);">⛰️ Terrain Heatmap</span>
        <span id="dem-legend-source-badge" class="badge" style="font-size: 0.62rem; background: rgba(56, 189, 248, 0.15); color: #38bdf8; border: 1px solid rgba(56, 189, 248, 0.3); padding: 1px 5px; border-radius: 999px;">DEM</span>
      </div>
      <div style="display: flex; align-items: center; gap: 6px; font-size: 0.65rem; color: var(--text-muted);">
        <span id="dem-legend-min-val">0m</span>
        <div style="flex: 1; min-width: 90px; height: 6px; border-radius: 3px; background: linear-gradient(to right, rgba(16,185,129,0.7), rgba(245,158,11,0.75), rgba(239,68,68,0.8));"></div>
        <span id="dem-legend-max-val">100m</span>
      </div>
    `;
    return div;
  };
  demLegendControl.addTo(map);

  // If running on localhost or file://, disable the OpenStreetMap radio button with styled indicator & tooltip
  if (isLocal) {
    const applyOsmDisabledStyle = () => {
      const container = (layerControl && typeof layerControl.getContainer === 'function') ? layerControl.getContainer() : null;
      if (!container) return;
      const labels = container.querySelectorAll('.leaflet-control-layers-base label');
      labels.forEach(lbl => {
        if (lbl.textContent.includes('Disabled on Localhost') || (lbl.textContent.includes('OSM') && lbl.textContent.includes('Street'))) {
          const input = lbl.querySelector('input');
          if (input) {
            input.disabled = true;
          }
          lbl.style.opacity = '0.45';
          lbl.style.cursor = 'not-allowed';
          lbl.title = 'OpenStreetMap tiles are disabled on localhost/file:// due to OSM Tile Usage Policy (missing Referer / 403 Access Blocked). Use Street Map (Esri) or Satellite View instead.';
          const span = lbl.querySelector('span');
          if (span) {
            span.style.cursor = 'not-allowed';
          }
        }
      });
    };
    if (typeof requestAnimationFrame !== 'undefined') {
      requestAnimationFrame(applyOsmDisabledStyle);
    } else {
      setTimeout(applyOsmDisabledStyle, 0);
    }
  }

  // Intercept layer change to prevent activating OSM Street Map on localhost
  map.on('baselayerchange', function(e) {
    if (isLocalhostEnvironment() && (e.layer === streetLayer || (e.name && (e.name.includes('OSM') || e.name.includes('OpenStreetMap'))))) {
      if (typeof showToast === 'function') {
        showToast('OpenStreetMap tiles are disabled on localhost per OSM policy. Switched to Esri Street Map.', 4000);
      }
      if (map.hasLayer(streetLayer)) {
        map.removeLayer(streetLayer);
      }
      if (typeof esriStreetLayer !== 'undefined' && esriStreetLayer) {
        esriStreetLayer.addTo(map);
      }
    }
  });

  // Airspace legend — shown/hidden based on which overlays are active
  initAirspaceLegend();
  map.on('overlayadd overlayremove', function(e) {
    // Track DEM Grid & Terrain Heatmap state (v1.193.0 - Issue #168)
    if (e.name === '⛰️ Elevation DEM Grid & Terrain Heatmap (2D)' || (typeof demGridOverlayGroup !== 'undefined' && e.layer === demGridOverlayGroup)) {
      const isAdd = e.type === 'overlayadd';
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('aalaapi_show_2d_dem_grid', isAdd ? 'true' : 'false');
      }
      const toggleBtn = (typeof document !== 'undefined') ? document.getElementById('toggle-dem-grid-overlay-btn') : null;
      if (toggleBtn) {
        toggleBtn.style.color = isAdd ? 'var(--accent-cyan)' : '';
        toggleBtn.style.borderColor = isAdd ? 'var(--accent-cyan)' : '';
      }
      if (typeof elevationServiceInstance !== 'undefined') {
        if (isAdd) {
          elevationServiceInstance.generateDemGridOverlay(map, null, demGridOverlayGroup);
        } else {
          elevationServiceInstance.clearDemGridOverlay(map);
        }
      }
    }

    // Track ADS-B Predictive Trajectory Cones (2D) state (v1.223.0 - Issue #244, v1.224.0 - Issue #246)
    if (e.name === 'Manned Aircraft (Predictive Cones)' || e.name === '✈️ ADS-B Predictive Trajectory Cones (2D)' || (typeof adsbConeLayer !== 'undefined' && e.layer === adsbConeLayer)) {
      const isAdd = e.type === 'overlayadd';
      if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
        AdsbAirspaceManager.showCones = isAdd;
        const toggleEl = document.getElementById('adsb-cones-toggle');
        if (toggleEl) toggleEl.checked = isAdd;
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('aalaapi_adsb_show_cones', isAdd ? 'true' : 'false');
        }
        if (isAdd) {
          AdsbAirspaceManager.updateMapMarkers();
        } else {
          if (AdsbAirspaceManager.coneLayerGroup) AdsbAirspaceManager.coneLayerGroup.clearLayers();
          if (AdsbAirspaceManager.mapCones) AdsbAirspaceManager.mapCones.clear();
        }
      }
    }
    // Track TFR checkbox state
    if (e.type === 'overlayadd' && e.name === 'Temporary Flight Restrictions (TFR / NOTAM) (US Only)') {
      tfrEnabled = true;
      if (typeof centerMarker !== 'undefined' && centerMarker) {
        fetchAndProcessTFRs(centerMarker.getLatLng().lat, centerMarker.getLatLng().lng);
      }
    }
    if (e.type === 'overlayremove' && e.name === 'Temporary Flight Restrictions (TFR / NOTAM) (US Only)') {
      tfrEnabled = false;
    }

    // Track LAANC checkbox state
    if (uasFacilityMapLayer) {
      if (e.type === 'overlayadd'    && e.name === 'UAS Facility Maps (LAANC) (US Only)') uasFacilityMapEnabled = true;
      if (e.type === 'overlayremove' && e.name === 'UAS Facility Maps (LAANC) (US Only)') {
        uasFacilityMapEnabled = false;
        // Clear all features immediately to free memory
        uasFacilityMapLayer.setWhere('1=0');
      }
      // When enabled, respect current zoom
      if (uasFacilityMapEnabled) applyZoomGates();
    }

    // Track Obstacles checkbox state
    if (obstaclesLayer) {
      if (e.type === 'overlayadd'    && e.name === 'Obstacles & Antennas (FAA) (US Only)') obstaclesEnabled = true;
      if (e.type === 'overlayremove' && e.name === 'Obstacles & Antennas (FAA) (US Only)') {
        obstaclesEnabled = false;
        obstaclesLayer.setWhere('1=0');
      }
      if (obstaclesEnabled) applyZoomGates();

      if (e.type === 'overlayadd'    && e.name === 'Power Lines (HIFLD) (US Only)') powerLinesEnabled = true;
      if (e.type === 'overlayremove' && e.name === 'Power Lines (HIFLD) (US Only)') {
        powerLinesEnabled = false;
        powerLinesLayer.setWhere('1=0');
      }
      if (powerLinesEnabled) applyZoomGates();
    }

    // Track 2D Photo Coverage Footprints checkbox state
    if (e.name === 'Photo Coverage Footprints (2D)') {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('aalaapi_show_2d_photo_footprints', e.type === 'overlayadd' ? 'true' : 'false');
      }
      if (e.type === 'overlayadd' && typeof clearSinglePhotoFootprint === 'function') {
        clearSinglePhotoFootprint();
      }
    }

    // Track NASA Earth at Night (VIIRS Lights) checkbox state
    if (e.name === 'NASA Earth at Night (VIIRS Lights)') {
      if (typeof setNightAutoNasaEnabled === 'function') {
        setNightAutoNasaEnabled(e.type === 'overlayadd', true);
      }
    }

    // Track 2D Ground Noise Contours (dBA) checkbox state
    if (e.name === '🔊 Ground Noise Contours (dBA) (2D)') {
      const isAdded = (e.type === 'overlayadd');
      if (typeof localStorage !== 'undefined') {
        try { localStorage.setItem('aalaapi_show_2d_acoustic_contours', isAdded ? 'true' : 'false'); } catch (err) {}
      }
      const toggle2dEl = (typeof document !== 'undefined') ? document.getElementById('acoustic-map-overlay-toggle') : null;
      if (toggle2dEl) toggle2dEl.checked = isAdded;
      if (isAdded && typeof renderAcousticOverlay2D === 'function' && typeof getCurrentWaypoints === 'function') {
        const wps = getCurrentWaypoints();
        let cLat = 41.3215, cLon = -88.9950;
        if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
          const ll = centerMarker.getLatLng();
          cLat = ll.lat;
          cLon = ll.lng;
        }
        renderAcousticOverlay2D(wps, cLat, cLon);
      }
    }

    updateAirspaceLegend(e);
  });

  // Zoom-gate: show LAANC, Obstacles, and responsive camera cone scaling
  map.on('zoom', function() {
    applyZoomGates();
  });
  map.on('zoomend', function() {
    applyZoomGates();
  });

  // Layer groups for flight paths and markers
  MissionStore.state.flightPathPolyline = L.layerGroup().addTo(map);
  MissionStore.state.exclusionZonesGroup = L.layerGroup().addTo(map);
  MissionStore.state.boundaryLayersGroup = L.layerGroup().addTo(map);
  MissionStore.state.fiducialMarkersGroup = L.layerGroup().addTo(map);
  MissionStore.state.waypointMarkersGroup = L.layerGroup().addTo(map);
  MissionStore.state.pitchLabelsGroup = L.layerGroup().addTo(map); // Above waypointMarkersGroup
  MissionStore.state.photoMarkersGroup = L.layerGroup().addTo(map);
  MissionStore.state.roadPathGroup = L.layerGroup().addTo(map);
  MissionStore.state.targetPolygonGroup = L.layerGroup().addTo(map);
  if (!solarOverlaysGroup) MissionStore.state.solarOverlaysGroup = L.layerGroup().addTo(map);
  if (!acousticOverlaysGroup) MissionStore.state.acousticOverlaysGroup = L.layerGroup();
  if (!photoInspectionGroup) MissionStore.state.photoInspectionGroup = L.layerGroup().addTo(map);
  if (!photoFootprintsGroup) MissionStore.state.photoFootprintsGroup = L.layerGroup();
  if (!singlePhotoFootprintGroup) MissionStore.state.singlePhotoFootprintGroup = L.layerGroup().addTo(map);
  if (!stitchedOrthomosaicGroup) stitchedOrthomosaicGroup = L.layerGroup().addTo(map);

  // Issue #123: Initialize 2D Flight Replay Engine
  if (typeof init2dReplayEngine === 'function') {
    init2dReplayEngine();
  }

  // No default center marker — map starts clean; user clicks to place grid center

  // Track popup open/close state globally
  map.on('popupopen', () => {
    MissionStore.state.isAnyPopupOpen = true;
  });
  map.on('popupclose', () => {
    MissionStore.state.isAnyPopupOpen = false;
  });

  // Update OpenSky link when map moves
  map.on('moveend', () => {
    updateOpenSkyLink();
  });

  // Map Click Listener to set/move grid center or add manual waypoints
  map.on('click', (e) => {
    if (isAnyPopupOpen || autoPlanActive || isRouting) {
      return;
    }
    if (isLayerBoundaryEditActive) {
      addLayerBoundaryPoint(e.latlng.lat, e.latlng.lng);
      return;
    }
    const activeLayer = (typeof getActiveLayer === 'function') ? getActiveLayer() : null;
    const gridTypeEl = (typeof document !== 'undefined' && document) ? document.getElementById('grid-type') : null;
    const currentPattern = gridTypeEl ? gridTypeEl.value : (activeLayer ? activeLayer.pattern : 'double');

    const isTargetSplatPoly = (currentPattern === 'target-splat') && (
      isTargetPolyEditActive || (activeLayer && activeLayer.targetMode === 'polygon' && (!activeLayer.targetPoly || activeLayer.targetPoly.length < 3))
    );

    if (currentPattern === 'freeform' || currentPattern === 'exclusion-freeform' || currentPattern === 'hyperlapse') {
      addFreeformWaypoint(e.latlng.lat, e.latlng.lng);
    } else if (currentPattern === 'boundary-polygon') {
      addBoundaryPolygonPoint(e.latlng.lat, e.latlng.lng);
    } else if (currentPattern === 'fiducial-markers') {
      addFiducialMarkerPoint(e.latlng.lat, e.latlng.lng);
    } else if (currentPattern === 'road-following') {
      addRoadWaypoint(e.latlng.lat, e.latlng.lng);
    } else if (currentPattern === 'corridor') {
      const isCorridorActive = (typeof isCorridorEditActive !== 'undefined' && isCorridorEditActive) || (!activeLayer || !activeLayer.corridorCenterline || activeLayer.corridorCenterline.length < 2);
      if (isCorridorActive) {
        addCorridorPoint(e.latlng.lat, e.latlng.lng);
      } else {
        setGridCenter(e.latlng.lat, e.latlng.lng);
      }
    } else if (isTargetSplatPoly) {
      addTargetPolygonPoint(e.latlng.lat, e.latlng.lng);
    } else {
      setGridCenter(e.latlng.lat, e.latlng.lng);
    }
  });

  // Initial update
  updateOpenSkyLink();
  applyZoomGates(); // Set initial zoom-gate state (e.g. wp-zoomed-out class)
}

const CONTROLS_LIST = [
  'grid-type', 'grid-width', 'grid-height', 'grid-rotation',
  'front-overlap', 'side-overlap', 'gimbal-pitch',
  'altitude', 'speed', 'heading-mode', 'finish-action', 'capture-mode', 'path-mode', 'signal-lost-action',
  'camera-model', 'drone-model', 'camera-zoom', 'camera-aspect-ratio', 'camera-hfov', 'camera-vfov', 'road-offset',
  'global-hover-time', 'global-exclusion-detour-mode', 'global-exclusion-clearance-buffer',
  'max-flight-height', 'rth-altitude', 'acoustic-ambient-preset', 'acoustic-contour-display-mode', 'sun-sky-condition-select',
  'target-splat-radius', 'target-splat-height', 'target-splat-culling-mode', 'target-splat-grid-pass',
  'tower-min-height', 'tower-max-height', 'tower-radius', 'tower-guy-wire-buffer', 'tower-movement-mode', 'tower-altitude-order'
];

// Factory Defaults Schema for Reset & Modified Detection (v1.75.0)
const FACTORY_DEFAULTS = {
  // Flight & Layer Parameters
  'altitude': '50',
  'speed': '4',
  'grid-width': '100',
  'grid-height': '100',
  'grid-rotation': '0',
  'front-overlap': '75',
  'side-overlap': '75',
  'gimbal-pitch': '-60',
  'target-splat-radius': '25',
  'target-splat-height': '8',
  'target-splat-culling-mode': 'smartTrim',
  'target-splat-grid-pass': 'double',
  'camera-action': 'none',
  'orbit-radius': '50',
  'orbit-waypoints': '12',
  'orbit-speed': '3',
  'multi-orbit-radius': '50',
  'multi-orbit-tiers': '3',
  'multi-orbit-bottom-alt': '30',
  'multi-orbit-top-alt': '90',
  'multi-orbit-pitch-bottom': '-30',
  'multi-orbit-pitch-top': '-60',
  'multi-orbit-wps': '8',
  'multi-orbit-speed': '3',
  'tower-min-height': '20',
  'tower-max-height': '100',
  'tower-radius': '30',
  'tower-guy-wire-buffer': '15',
  'tower-movement-mode': 'horizontal',
  'tower-altitude-order': 'max-to-min',
  'road-offset': '10',
  'road-turn-mode': 'toPointAndStopWithDiscontinuitySlightlyRounded',
  'road-action': 'none',
  'road-snap': false,
  // Section 3: Mission Failsafes & Defaults
  'max-flight-height': '120',
  'rth-altitude': '50',
  'signal-lost-action': 'goHome',
  'exit-on-rc-lost': 'executeLostAction',
  'flight-path-mode': 'goToFirstWaypoint',
  'heading-mode': 'followWayline',
  'drone-model': 'mini4pro',
  'finish-action': 'goHome',
  'capture-mode': 'time',
  'path-mode': 'smoothTransition',
  'camera-model': 'mini4pro',
  'camera-zoom': '1',
  'camera-aspect-ratio': '4:3',
  'camera-hfov': '69.7',
  'camera-vfov': '55.2',
  'global-hover-time': '0',
  'global-exclusion-detour-mode': 'perimeter',
  'global-exclusion-clearance-buffer': '10',
  'max-flight-time': '25',
  'acoustic-ambient-preset': '45',
  'acoustic-contour-display-mode': 'standard',
  'sun-sky-condition-select': 'auto',
  // UI & Layout Preferences
  'unit-system': 'imperial',
  'theme': 'dark',
  'camera-palette-select': 'high-viz-amber',
  'camera-cones-toggle': true,
  'accordion-mode-toggle': true,
  'minimize-sidebar-toggle': false,
  'multivendor-toggle': false,
  'companion-host': 'http://localhost:8765'
};

function saveAllSettingsToLocalStorage() {
  const settings = {};
  CONTROLS_LIST.forEach(id => {
    const el = document.getElementById(id);
    if (el) {
      settings[id] = el.value;
    }
  });
  const roadSnapEl = document.getElementById('road-snap');
  if (roadSnapEl) {
    settings['road-snap'] = roadSnapEl.checked;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('aalaapi_sky_input_settings', JSON.stringify(settings));
    }
  } catch (e) {}
  updateModifiedSettingsIndicators();
}

function restoreSettingsFromLocalStorage() {
  try {
    if (typeof localStorage === 'undefined') return;
    const saved = localStorage.getItem('aalaapi_sky_input_settings');
    if (!saved) return;
    const settings = JSON.parse(saved);
    CONTROLS_LIST.forEach(id => {
      if (settings[id] !== undefined) {
        const el = document.getElementById(id);
        if (el) {
          el.value = settings[id];
        }
      }
    });
    const roadSnapEl = document.getElementById('road-snap');
    if (roadSnapEl && settings['road-snap'] !== undefined) {
      roadSnapEl.checked = settings['road-snap'];
    }
  } catch (err) {
    Logger.error("Failed to restore settings from localStorage:", err);
  }
}

// ============================================================================
// Issue #123: 2D Flight Replay Engine, Drone Marker & Layer Cache Management
// ============================================================================

let historicalReplayGroup = null;
let historicalDroneMarker = null;
let historicalPlannedLine = null;
let historicalActualLine = null;
let historicalTrafficGroup = null;
let historicalTrafficMarkers = new Map();
let historicalDriftLine = null;

function createDroneSvgHtml(headingDeg = 0) {
  const normDeg = Math.round(headingDeg || 0);
  return `
    <div style="transform: rotate(${normDeg}deg); width: 34px; height: 34px; display: flex; align-items: center; justify-content: center; filter: drop-shadow(0 2px 6px rgba(0,0,0,0.65)); pointer-events: none;">
      <svg viewBox="0 0 36 36" width="34" height="34" fill="none" xmlns="http://www.w3.org/2000/svg">
        <!-- Drone Propeller Arms -->
        <line x1="6" y1="6" x2="30" y2="30" stroke="#38bdf8" stroke-width="2.5" stroke-linecap="round"/>
        <line x1="6" y1="30" x2="30" y2="6" stroke="#38bdf8" stroke-width="2.5" stroke-linecap="round"/>
        <!-- Propeller Rotors -->
        <circle cx="6" cy="6" r="4.5" fill="rgba(56, 189, 248, 0.4)" stroke="#38bdf8" stroke-width="1.5"/>
        <circle cx="30" cy="6" r="4.5" fill="rgba(56, 189, 248, 0.4)" stroke="#38bdf8" stroke-width="1.5"/>
        <circle cx="6" cy="30" r="4.5" fill="rgba(56, 189, 248, 0.4)" stroke="#38bdf8" stroke-width="1.5"/>
        <circle cx="30" cy="30" r="4.5" fill="rgba(56, 189, 248, 0.4)" stroke="#38bdf8" stroke-width="1.5"/>
        <!-- Fuselage / Cockpit -->
        <rect x="13" y="10" width="10" height="16" rx="4" fill="#0f172a" stroke="#06b6d4" stroke-width="2"/>
        <!-- Heading Nose Indicator -->
        <polygon points="18,5 14,10 22,10" fill="#f59e0b" stroke="#fbbf24" stroke-width="1"/>
        <circle cx="18" cy="17" r="3" fill="#38bdf8"/>
      </svg>
    </div>
  `;
}

function init2dReplayEngine() {
  if (typeof L === 'undefined' || !map) return;
  if (typeof PlaybackManager === 'undefined') return;

  if (!historicalReplayGroup) {
    historicalReplayGroup = L.layerGroup().addTo(map);
  }

  // Handle replay mode transitions
  PlaybackManager.on('replaymode', ({ active, radarCacheMode }) => {
    const replayBar = document.getElementById('replay-2d-bar');
    if (active) {
      if (replayBar) replayBar.classList.remove('hidden');
      render2dHistoricalTracks();
      update2dRadarCacheMode(radarCacheMode);
    } else {
      if (replayBar) replayBar.classList.add('hidden');
      clear2dHistoricalTracks();
      restoreLiveRadarMode();
    }
  });

  // Handle active flight change
  PlaybackManager.on('flightchange', ({ flightId, name }) => {
    const titleEl = document.getElementById('replay-2d-flight-title');
    if (titleEl) {
      titleEl.textContent = name || flightId || 'Active Flight';
    }
    if (PlaybackManager.is2dReplayActive) {
      render2dHistoricalTracks();
    }
  });

  // Real-time telemetry tick update
  PlaybackManager.on('timeupdate', (payload) => {
    update2dDronePosition(payload.point, payload.airspace, payload.crossTrackDriftMeters, payload.crossTrackDriftPoint);
    update2dReplayHud(payload.point, payload.elapsedSeconds, payload.progress, payload.crossTrackDriftCm, payload.exclusionBreach);
  });

  PlaybackManager.on('seek', (payload) => {
    update2dDronePosition(payload.point, payload.airspace, payload.crossTrackDriftMeters, payload.crossTrackDriftPoint);
    update2dReplayHud(payload.point, payload.elapsedSeconds, payload.progress, payload.crossTrackDriftCm, payload.exclusionBreach);
  });

  PlaybackManager.on('play', () => {
    const playIcon = document.getElementById('replay-2d-play-icon');
    if (playIcon) playIcon.textContent = '⏸ Pause';
  });

  PlaybackManager.on('pause', () => {
    const playIcon = document.getElementById('replay-2d-play-icon');
    if (playIcon) playIcon.textContent = '▶ Play';
  });

  initReplay2dBarListeners();
}

function render2dHistoricalTracks() {
  if (!map || !historicalReplayGroup || typeof PlaybackManager === 'undefined') return;

  clear2dHistoricalTracks();

  const telem = PlaybackManager.telemetryData;
  const plannedWps = PlaybackManager.plannedWaypoints;
  const boundsPoints = [];

  // 1. Render planned flight path (dashed cyan line)
  if (Array.isArray(plannedWps) && plannedWps.length > 0) {
    const plannedCoords = plannedWps.map(w => [
      typeof w.lat === 'function' ? w.lat() : Number(w.lat || 0),
      typeof w.lon === 'function' ? w.lon() : (w.lng !== undefined ? Number(w.lng) : Number(w.lon || 0))
    ]).filter(c => !isNaN(c[0]) && !isNaN(c[1]) && (c[0] !== 0 || c[1] !== 0));

    if (plannedCoords.length > 1) {
      historicalPlannedLine = L.polyline(plannedCoords, {
        color: '#06b6d4',
        weight: 3,
        dashArray: '6, 6',
        opacity: 0.85
      }).addTo(historicalReplayGroup);
      plannedCoords.forEach(c => boundsPoints.push(c));
    }
  }

  // 2. Render actual flown trajectory (solid emerald line)
  const pts = PlaybackManager.points || [];
  if (pts.length > 1) {
    const flownCoords = pts.map(p => [Number(p.lat || 0), Number(p.lon || 0)])
      .filter(c => !isNaN(c[0]) && !isNaN(c[1]) && (c[0] !== 0 || c[1] !== 0));

    if (flownCoords.length > 1) {
      historicalActualLine = L.polyline(flownCoords, {
        color: '#10b981',
        weight: 3.5,
        opacity: 0.95
      }).addTo(historicalReplayGroup);
      flownCoords.forEach(c => boundsPoints.push(c));
    }
  }

  // 3. Render dynamic drone marker
  const initialPt = PlaybackManager.getInterpolatedPoint() || pts[0] || (plannedWps && plannedWps[0]);
  if (initialPt && initialPt.lat && initialPt.lon) {
    const droneIcon = L.divIcon({
      className: 'replay-drone-div-icon',
      html: createDroneSvgHtml(initialPt.yaw || 0),
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });

    historicalDroneMarker = L.marker([initialPt.lat, initialPt.lon], {
      icon: droneIcon,
      zIndexOffset: 1000
    }).addTo(historicalReplayGroup);
  }

  // 4. Center map view to fit historical bounds
  if (boundsPoints.length > 0) {
    try {
      const bounds = L.latLngBounds(boundsPoints);
      map.fitBounds(bounds, { padding: [50, 50], maxZoom: 18 });
    } catch (_) {}
  }

  // 5. Initial position update for drone marker & ambient traffic
  if (typeof PlaybackManager !== 'undefined' && typeof PlaybackManager.seekTo === 'function') {
    PlaybackManager.seekTo(PlaybackManager.currentIndex || 0);
  }
}

function clear2dHistoricalTracks() {
  if (historicalReplayGroup) {
    historicalReplayGroup.clearLayers();
  }
  historicalDroneMarker = null;
  historicalPlannedLine = null;
  historicalActualLine = null;
  historicalTrafficGroup = null;
  historicalTrafficMarkers.clear();
  historicalDriftLine = null;
}

function getReplayAircraftMarkerHtml(craft) {
  let classified = { type: 'aircraft', label: 'Aircraft', emoji: '✈️' };
  let markerSvg = null;

  if (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager) {
    if (typeof AdsbAirspaceManager.getAircraftMeta === 'function') {
      classified = AdsbAirspaceManager.getAircraftMeta(craft);
    }
    if (typeof AdsbAirspaceManager.getAircraftMarkerSvg === 'function') {
      markerSvg = AdsbAirspaceManager.getAircraftMarkerSvg(classified.type);
    }
  }

  if (!markerSvg) {
    switch (classified.type) {
      case 'helicopter':
        markerSvg = '<svg viewBox="0 0 32 32" width="20" height="20" fill="currentColor"><path d="M4 8h24v1.5H4z" opacity="0.9" stroke-linecap="round"/><path d="M15 8h2v3h-2z"/><path d="M13 11 C11 13 11 18 12.5 20.5 L15 20.5 L15 28 L17 28 L17 20.5 L19.5 20.5 C21 18 21 13 19 11 Z"/><path d="M17 26 L21 25 L21 30 L17 29 Z"/><path d="M9 15 h2 v5 H9 z M21 15 h2 v5 H21 z M11 18 h10 v1.2 H11 z" stroke-linecap="round"/></svg>';
        break;
      case 'jet':
        markerSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 2 C11.3 2 10.7 3.5 10.7 6 L10.7 9.8 L1.5 15.2 L1.5 17.5 L10.7 14.5 L10.7 19.2 L7.8 21.2 L7.8 23 L12 21.8 L16.2 23 L16.2 21.2 L13.3 19.2 L13.3 14.5 L22.5 17.5 L22.5 15.2 L13.3 9.8 L13.3 6 C13.3 3.5 12.7 2 12 2 Z"/><path d="M7 12.5 h1.8 v3.5 H7 z M15.2 12.5 h1.8 v3.5 H15.2 z"/></svg>';
        break;
      case 'prop':
        markerSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M7 3.2 h10 v1.2 H7 z" opacity="0.9"/><path d="M12 3.8 C11.2 3.8 10.8 5 10.8 7 L10.8 9 L1 9.5 L1 12.2 L10.8 11.8 L10.8 18.5 L6.8 19.2 L6.8 21.2 L12 20.6 L17.2 21.2 L17.2 19.2 L13.2 18.5 L13.2 11.8 L23 12.2 L23 9.5 L13.2 9 L13.2 7 C13.2 5 12.8 3.8 12 3.8 Z"/></svg>';
        break;
      case 'glider':
        markerSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M12 2.5 C11.4 2.5 11 3.5 11 5.5 L11 9.5 L0.5 10 L0.5 11.2 L11 11 L11 20.5 L8.5 21 L8.5 22.2 L12 21.8 L15.5 22.2 L15.5 21 L13 20.5 L13 11 L23.5 11.2 L23.5 10 L13 9.5 L13 5.5 C13 3.5 12.6 2.5 12 2.5 Z"/></svg>';
        break;
      case 'drone':
        markerSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="19" cy="5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="5" cy="19" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="19" cy="19" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M7.5 7.5 L16.5 16.5 M16.5 7.5 L7.5 16.5" stroke="currentColor" stroke-width="1.5"/></svg>';
        break;
      default:
        markerSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M21 16v-2l-8-5V3.5c0-.83-.67-1.5-1.5-1.5S10 2.67 10 3.5V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5z"/></svg>';
    }
  }

  const isBreached = Boolean(
    craft.isBreach ||
    craft.isBreached ||
    (craft.distanceMeters && craft.distanceMeters <= 5556 && craft.vertDeltaMeters !== undefined && craft.vertDeltaMeters <= 300)
  );

  const highAltFt = (typeof AdsbAirspaceManager !== 'undefined' && AdsbAirspaceManager.highAltitudeThresholdFt) || 10000;
  const craftAlt = typeof craft.altitude === 'number' ? craft.altitude : (typeof craft.alt === 'number' ? craft.alt : null);
  const isHighAltitude = !isBreached && Boolean(craft.isHighAltitude || (craftAlt !== null && craftAlt >= highAltFt));

  const innerClass = isBreached
    ? `adsb-marker-inner historical-replay breached ${classified.type}`
    : (isHighAltitude ? `adsb-marker-inner historical-replay high-altitude ${classified.type}` : `adsb-marker-inner historical-replay ${classified.type}`);

  const track = Math.round(craft.track !== undefined ? craft.track : (craft.heading || 0));

  const iconHtml = `
    <div class="adsb-map-aircraft-marker" data-type="${classified.type}" style="transform: rotate(${track}deg);">
      <div class="${innerClass}">
        ${markerSvg}
      </div>
    </div>
  `;

  return { iconHtml, classified, isBreached, track };
}

function getReplayDroneMarkerHtml(drone) {
  const isBreached = Boolean(
    drone.isBreach ||
    drone.isBreached ||
    (drone.distanceMeters && drone.distanceMeters <= 1000 && drone.vertDeltaMeters !== undefined && drone.vertDeltaMeters <= 150)
  );

  const innerClass = isBreached
    ? 'adsb-marker-inner historical-replay breached drone'
    : 'adsb-marker-inner historical-replay drone';

  const track = Math.round(drone.track !== undefined ? drone.track : (drone.heading || 0));

  const markerSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="12" cy="12" r="3"/><circle cx="5" cy="5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="19" cy="5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="5" cy="19" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="19" cy="19" r="3.5" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M7.5 7.5 L16.5 16.5 M16.5 7.5 L7.5 16.5" stroke="currentColor" stroke-width="1.5"/></svg>';

  const iconHtml = `
    <div class="adsb-map-aircraft-marker" data-type="drone" style="transform: rotate(${track}deg);">
      <div class="${innerClass}">
        ${markerSvg}
      </div>
    </div>
  `;

  return { iconHtml, isBreached, track };
}

function update2dDronePosition(point, airspace, crossTrackDriftMeters, crossTrackDriftPoint) {
  if (!point || !historicalDroneMarker) return;
  if (typeof point.lat !== 'number' || typeof point.lon !== 'number') return;

  historicalDroneMarker.setLatLng([point.lat, point.lon]);

  const el = historicalDroneMarker.getElement();
  if (el) {
    const rotContainer = el.querySelector('div');
    if (rotContainer) {
      rotContainer.style.transform = `rotate(${Math.round(point.yaw || 0)}deg)`;
    }
  }

  // 4D Synchronized Airspace Traffic (Issue #142, Issue #235, Issue #238)
  if (historicalReplayGroup && airspace !== undefined) {
    if (!historicalTrafficGroup) {
      historicalTrafficGroup = L.layerGroup().addTo(historicalReplayGroup);
    }

    if (airspace) {
      const activeKeys = new Set();
      const adsbList = airspace.activeAdsb || [];
      adsbList.forEach(craft => {
        if (typeof craft.lat === 'number' && typeof craft.lon === 'number') {
          const craftKey = 'adsb_' + (craft.hex || craft.icao || craft.callsign || `${craft.lat}_${craft.lon}`);
          activeKeys.add(craftKey);

          const { iconHtml, classified, isBreached, track } = getReplayAircraftMarkerHtml(craft);
          const callsign = craft.callsign || craft.icao || craft.hex || 'ADS-B';
          const distKm = (craft.distanceMeters / 1000).toFixed(2);
          const distMi = (craft.distanceMeters * 0.000621371).toFixed(2);
          const altFt = (typeof craft.alt === 'number') ? (craft.alt > 500 ? Math.round(craft.alt) : Math.round(craft.alt * 3.28084)) : null;
          const altM = altFt !== null ? Math.round(altFt * 0.3048) : null;
          const altStr = altFt !== null ? `${altFt} ft (${altM} m)` : 'Alt N/A';
          const speedStr = craft.speed ? `${Math.round(craft.speed)} kts` : '';
          const typeStr = craft.aircraftType ? ` [${craft.aircraftType}]` : '';

          const tooltipContent = `<div class="adsb-historical-badge">⏳ Recorded Flight Replay</div><br><strong>${callsign} (Recorded)</strong>${typeStr}<br><span style="font-weight: 600; color: #c084fc;">${classified.emoji} ${classified.label} • Historical</span><br>Alt: ${altStr} • ${speedStr}<br>Dist: ${distMi} mi (${distKm} km)`;

          let m = historicalTrafficMarkers.get(craftKey);
          if (m) {
            m.setLatLng([craft.lat, craft.lon]);
            const mEl = m.getElement();
            if (mEl) {
              const rotContainer = mEl.querySelector('.adsb-map-aircraft-marker');
              if (rotContainer) rotContainer.style.transform = `rotate(${track}deg)`;
              const innerEl = mEl.querySelector('.adsb-marker-inner');
              if (innerEl) {
                if (isBreached) innerEl.classList.add('breached');
                else innerEl.classList.remove('breached');
              }
            }
            if (m.getTooltip()) {
              m.setTooltipContent(tooltipContent);
            }
          } else {
            const planeIcon = L.divIcon({
              className: 'historical-traffic-plane-icon adsb-leaflet-marker-container',
              html: iconHtml,
              iconSize: [32, 32],
              iconAnchor: [16, 16]
            });
            m = L.marker([craft.lat, craft.lon], { icon: planeIcon }).addTo(historicalTrafficGroup);
            m.bindTooltip(tooltipContent, {
              className: `adsb-plane-tooltip historical-replay ${isBreached ? 'breached' : ''}`,
              direction: 'top',
              offset: [0, -12]
            });
            historicalTrafficMarkers.set(craftKey, m);
          }
        }
      });

      const ridList = airspace.activeRemoteId || [];
      ridList.forEach(drone => {
        if (typeof drone.lat === 'number' && typeof drone.lon === 'number') {
          const droneKey = 'rid_' + (drone.uasId || drone.id || `${drone.lat}_${drone.lon}`);
          activeKeys.add(droneKey);

          const { iconHtml, isBreached, track } = getReplayDroneMarkerHtml(drone);
          const droneId = drone.uasId || drone.id || 'RemoteID Drone';
          const distM = Math.round(drone.distanceMeters || 0);
          const altM = Math.round(drone.alt || drone.altitude || 0);
          const tooltipContent = `<div class="adsb-historical-badge">⏳ Recorded Remote ID</div><br><strong>🛸 ${droneId} (Recorded)</strong><br><span style="font-weight: 600; color: #c084fc;">Broadcast Remote ID • Historical</span><br>Alt: ${altM} m (${Math.round(altM * 3.28084)} ft)<br>Dist: ${distM} m`;

          let m = historicalTrafficMarkers.get(droneKey);
          if (m) {
            m.setLatLng([drone.lat, drone.lon]);
            const mEl = m.getElement();
            if (mEl) {
              const rotContainer = mEl.querySelector('.adsb-map-aircraft-marker');
              if (rotContainer) rotContainer.style.transform = `rotate(${track}deg)`;
              const innerEl = mEl.querySelector('.adsb-marker-inner');
              if (innerEl) {
                if (isBreached) innerEl.classList.add('breached');
                else innerEl.classList.remove('breached');
              }
            }
            if (m.getTooltip()) {
              m.setTooltipContent(tooltipContent);
            }
          } else {
            const droneIcon = L.divIcon({
              className: 'historical-traffic-drone-icon adsb-leaflet-marker-container',
              html: iconHtml,
              iconSize: [32, 32],
              iconAnchor: [16, 16]
            });
            m = L.marker([drone.lat, drone.lon], { icon: droneIcon }).addTo(historicalTrafficGroup);
            m.bindTooltip(tooltipContent, {
              className: `adsb-plane-tooltip historical-replay ${isBreached ? 'breached' : ''}`,
              direction: 'top',
              offset: [0, -12]
            });
            historicalTrafficMarkers.set(droneKey, m);
          }
        }
      });

      // Remove inactive markers
      for (const [key, marker] of historicalTrafficMarkers.entries()) {
        if (!activeKeys.has(key)) {
          historicalTrafficGroup.removeLayer(marker);
          historicalTrafficMarkers.delete(key);
        }
      }
    } else {
      historicalTrafficGroup.clearLayers();
      historicalTrafficMarkers.clear();
    }

    // Dynamic Elastic Cross-Track Drift Vector (Issue #142)
    if (crossTrackDriftPoint && typeof crossTrackDriftPoint.lat === 'number' && typeof crossTrackDriftPoint.lon === 'number') {
      const latlngs = [[point.lat, point.lon], [crossTrackDriftPoint.lat, crossTrackDriftPoint.lon]];
      const driftColor = (crossTrackDriftMeters && crossTrackDriftMeters > 3) ? '#ef4444' : '#a855f7';
      if (!historicalDriftLine) {
        historicalDriftLine = L.polyline(latlngs, {
          color: driftColor,
          weight: 2,
          dashArray: '3, 4',
          opacity: 0.85
        }).addTo(historicalReplayGroup);
      } else {
        historicalDriftLine.setLatLngs(latlngs);
        historicalDriftLine.setStyle({ color: driftColor });
      }
    } else if (historicalDriftLine) {
      historicalReplayGroup.removeLayer(historicalDriftLine);
      historicalDriftLine = null;
    }
  }
}

function update2dReplayHud(point, elapsedSeconds, progress, crossTrackDriftCm, exclusionBreach) {
  if (typeof document === 'undefined') return;

  const altEl = document.getElementById('replay-2d-hud-alt');
  const spdEl = document.getElementById('replay-2d-hud-spd');
  const yawEl = document.getElementById('replay-2d-hud-yaw');
  const posEl = document.getElementById('replay-2d-hud-pos');
  const curTimeEl = document.getElementById('replay-2d-current-time');
  const totTimeEl = document.getElementById('replay-2d-total-time');
  const scrubber = document.getElementById('replay-2d-scrubber');

  const formatTime = (secs) => {
    const s = Math.max(0, Math.floor(secs || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
  };

  if (altEl && point) altEl.textContent = `${(point.alt || 0).toFixed(1)}m`;
  if (spdEl && point) spdEl.textContent = `${(point.speed || 0).toFixed(1)}m/s`;
  if (yawEl && point) yawEl.textContent = `${Math.round(point.yaw || 0)}°`;
  if (posEl && point) posEl.textContent = `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}`;

  // Cross-track error & drift
  const driftContainer = document.getElementById('replay-2d-hud-drift-container');
  const driftEl = document.getElementById('replay-2d-hud-drift');
  if (driftEl && crossTrackDriftCm !== undefined) {
    driftEl.textContent = `${Math.round(crossTrackDriftCm)} cm`;
    if (driftContainer) driftContainer.style.display = 'inline';
  }

  // Exclusion Zone breach notification
  const breachEl = document.getElementById('replay-2d-hud-breach');
  if (breachEl) {
    if (exclusionBreach && exclusionBreach.hasBreach) {
      breachEl.textContent = `⚠️ ${exclusionBreach.zone?.name || 'RESTRICTED AIRSPACE'}`;
      breachEl.classList.remove('hidden');
    } else {
      breachEl.classList.add('hidden');
    }
  }

  if (curTimeEl) curTimeEl.textContent = formatTime(elapsedSeconds);
  if (totTimeEl && typeof PlaybackManager !== 'undefined') {
    totTimeEl.textContent = formatTime(PlaybackManager.durationSeconds);
  }

  if (scrubber && !scrubber._isDragging) {
    scrubber.value = Math.round((progress || 0) * 1000);
  }
}

function update2dRadarCacheMode(mode) {
  const badgeText = document.getElementById('replay-2d-cache-mode-text');
  if (badgeText) {
    badgeText.textContent = (mode === 'cached') ? '🛰️ Radar: Cached Snapshot' : '📡 Radar: Live Stream';
  }

  // If weatherRadarLayer exists, set query parameter to allow caching
  if (typeof weatherRadarLayer !== 'undefined' && weatherRadarLayer && typeof weatherRadarLayer.setParams === 'function') {
    if (mode === 'cached') {
      weatherRadarLayer.setParams({ historical: 1, snapshot: 'true' });
    } else {
      weatherRadarLayer.setParams({ historical: undefined, snapshot: undefined });
    }
  }
}

function restoreLiveRadarMode() {
  if (typeof weatherRadarLayer !== 'undefined' && weatherRadarLayer && typeof weatherRadarLayer.setParams === 'function') {
    weatherRadarLayer.setParams({ historical: undefined, snapshot: undefined });
  }
}

function initReplay2dBarListeners() {
  const scrubber = document.getElementById('replay-2d-scrubber');
  const playBtn = document.getElementById('replay-2d-play-btn');
  const closeBtn = document.getElementById('replay-2d-close-btn');
  const open3dBtn = document.getElementById('replay-2d-open-3d-btn');
  const cacheBadge = document.getElementById('replay-2d-cache-badge');

  if (scrubber) {
    scrubber.addEventListener('mousedown', () => { scrubber._isDragging = true; });
    scrubber.addEventListener('touchstart', () => { scrubber._isDragging = true; });
    scrubber.addEventListener('mouseup', () => { scrubber._isDragging = false; });
    scrubber.addEventListener('touchend', () => { scrubber._isDragging = false; });

    scrubber.addEventListener('input', (e) => {
      const frac = parseFloat(e.target.value) / 1000;
      if (typeof PlaybackManager !== 'undefined') {
        PlaybackManager.seekTo(frac, { isFraction: true });
      }
    });
  }

  if (playBtn) {
    playBtn.addEventListener('click', () => {
      if (typeof PlaybackManager !== 'undefined') {
        PlaybackManager.togglePlay();
      }
    });
  }

  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      if (typeof restoreActiveWorkspacePlanning === 'function') {
        restoreActiveWorkspacePlanning();
      }
    });
  }

  if (open3dBtn) {
    open3dBtn.addEventListener('click', () => {
      if (typeof FlightDiagnostics !== 'undefined' && FlightDiagnostics.open) {
        const fid = (typeof PlaybackManager !== 'undefined') ? PlaybackManager.activeFlightId : null;
        FlightDiagnostics.open('3d', fid || 'active-mission');
      }
    });
  }

  if (cacheBadge) {
    cacheBadge.addEventListener('click', () => {
      if (typeof PlaybackManager !== 'undefined') {
        const nextMode = (PlaybackManager.radarCacheMode === 'cached') ? 'live' : 'cached';
        PlaybackManager.setRadarCacheMode(nextMode);
        update2dRadarCacheMode(nextMode);
        if (typeof showToast === 'function') {
          showToast(`Radar Layer Mode: ${nextMode === 'cached' ? 'Cached Historical Snapshot' : 'Live Environmental Stream'}`, 'info');
        }
      }
    });
  }

  // Speed buttons
  const speedBtns = document.querySelectorAll('.replay-2d-speed-btn');
  speedBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const spd = parseFloat(btn.getAttribute('data-speed') || '1');
      if (typeof PlaybackManager !== 'undefined') {
        PlaybackManager.setSpeed(spd);
      }
      speedBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
    });
  });
}


// Map Quick-Zoom Preset Actions (v1.237.0 - Issue #266)
function setMapPlanningZoom() {
  const activeMap = (typeof map !== 'undefined' && map) || (typeof window !== 'undefined' && window.map) || (typeof global !== 'undefined' && global.map);
  if (!activeMap) return;
  const wps = (typeof getCurrentWaypoints === 'function' ? getCurrentWaypoints() : null) || [];
  if (wps && wps.length > 1) {
    const latLngs = wps.map(wp => [wp.lat, wp.lon]);
    activeMap.fitBounds(L.latLngBounds(latLngs), { padding: [50, 50], maxZoom: 18 });
  } else if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
    activeMap.setView(centerMarker.getLatLng(), 18);
  } else {
    activeMap.setZoom(18);
  }
}

function setMapAirspaceZoom() {
  const activeMap = (typeof map !== 'undefined' && map) || (typeof window !== 'undefined' && window.map) || (typeof global !== 'undefined' && global.map);
  if (!activeMap) return;
  if (typeof adsbProximityCircle !== 'undefined' && adsbProximityCircle && typeof adsbProximityCircle.getBounds === 'function' && activeMap.hasLayer(adsbProximityCircle)) {
    activeMap.fitBounds(adsbProximityCircle.getBounds(), { padding: [40, 40], maxZoom: 12 });
  } else if (typeof centerMarker !== 'undefined' && centerMarker && typeof centerMarker.getLatLng === 'function') {
    activeMap.setView(centerMarker.getLatLng(), 12);
  } else {
    activeMap.setZoom(12);
  }
}

// Computes current state of modified settings across all 5 domains

// Instant OpenCV Field Preview Stitcher (2D Orthomosaic Layer) (Issue #305, #312)
let stitchedOrthomosaicGroup = null;
let currentStitchedOverlay = null;
let lastStitchedOrthomosaicResult = null;

function normalizeBounds(b) {
  if (!b) return null;
  if (Array.isArray(b)) {
    if (b.length === 2 && Array.isArray(b[0]) && Array.isArray(b[1])) {
      return {
        south: Number(b[0][0]),
        west: Number(b[0][1]),
        north: Number(b[1][0]),
        east: Number(b[1][1])
      };
    }
    if (b.length === 4) {
      return {
        south: Number(b[0]),
        west: Number(b[1]),
        north: Number(b[2]),
        east: Number(b[3])
      };
    }
  } else if (typeof b === 'object') {
    const s = b.south !== undefined ? b.south : b.minLat;
    const w = b.west !== undefined ? b.west : b.minLon;
    const n = b.north !== undefined ? b.north : b.maxLat;
    const e = b.east !== undefined ? b.east : b.maxLon;
    if (s !== undefined && n !== undefined) {
      return {
        south: Number(s),
        west: Number(w),
        north: Number(n),
        east: Number(e)
      };
    }
  }
  return null;
}

function updateStitchedOrthomosaicHudPill(stitchResult, normBounds, currentOpacity) {
  if (typeof document === 'undefined') return;
  const pill = document.getElementById('map-ortho-overlay-pill');
  if (!pill) return;

  pill.classList.remove('hidden');
  pill.style.display = 'flex';

  const slider = document.getElementById('map-ortho-opacity-slider');
  const label = document.getElementById('map-ortho-opacity-label');
  if (slider) {
    slider.value = Math.round(currentOpacity * 100);
    slider.oninput = (e) => {
      const val = parseInt(e.target.value, 10);
      setStitchedOrthomosaicOpacity(val / 100);
      if (label) label.textContent = `${val}%`;
    };
  }
  if (label) label.textContent = `${Math.round(currentOpacity * 100)}%`;

  const fitBtn = document.getElementById('map-ortho-fit-btn');
  if (fitBtn) {
    fitBtn.onclick = () => {
      const activeMap = (typeof map !== 'undefined' && map) || (typeof window !== 'undefined' && window.map);
      if (activeMap && normBounds) {
        activeMap.fitBounds([
          [normBounds.south, normBounds.west],
          [normBounds.north, normBounds.east]
        ], { padding: [20, 20], maxZoom: 19 });
      }
    };
  }

  const inspectBtn = document.getElementById('map-ortho-inspect-btn');
  if (inspectBtn) {
    inspectBtn.onclick = () => {
      if (typeof PhotoInspector !== 'undefined' && typeof PhotoInspector.open === 'function') {
        PhotoInspector.open({
          isOrthomosaic: true,
          mode: 'scans',
          filename: 'orthomosaic_preview.png',
          previewUrl: stitchResult.previewUrl || stitchResult.imageUrl,
          imageUrl: stitchResult.imageUrl || stitchResult.previewUrl,
          dimensions: stitchResult.dimensions,
          bounds: stitchResult.bounds
        });
      }
    };
  }

  const clearBtn = document.getElementById('map-ortho-clear-btn');
  if (clearBtn) {
    clearBtn.onclick = () => {
      clearStitchedOrthomosaicMapLayer();
    };
  }
}

function renderStitchedOrthomosaicMapLayer(stitchResult, options = {}) {
  const activeMap = (typeof map !== 'undefined' && map) || (typeof window !== 'undefined' && window.map) || (typeof global !== 'undefined' && global.map);
  if (!activeMap || typeof L === 'undefined') return null;
  if (!stitchedOrthomosaicGroup) stitchedOrthomosaicGroup = L.layerGroup().addTo(activeMap);
  stitchedOrthomosaicGroup.clearLayers();

  if (!stitchResult) return null;
  lastStitchedOrthomosaicResult = stitchResult;

  const imageUrl = stitchResult.previewUrl || stitchResult.imageUrl || options.previewUrl || options.imageUrl;
  const rawBounds = stitchResult.bounds || options.bounds;
  const normBounds = normalizeBounds(rawBounds);

  if (!imageUrl || !normBounds || isNaN(normBounds.south) || isNaN(normBounds.north)) return null;
  const imageBounds = [
    [normBounds.south, normBounds.west],
    [normBounds.north, normBounds.east]
  ];

  const opacity = (typeof options.opacity === 'number') ? options.opacity : 0.85;
  const overlay = L.imageOverlay(imageUrl, imageBounds, {
    opacity,
    interactive: true,
    alt: 'Field Stitched Orthomosaic'
  });

  const photoCount = stitchResult.photoCount || stitchResult.photosStitched || stitchResult.inputCount || 'N/A';
  const engineName = stitchResult.method || stitchResult.engine || 'cv2.Stitcher_SCANS';
  const isNodeOdm = String(engineName).toLowerCase().includes('nodeodm') || String(engineName).toLowerCase().includes('opendronemap');
  const cov = (typeof stitchResult.coveragePercent === 'number') ? `${stitchResult.coveragePercent}%` : (stitchResult.coverageSqMeters ? (stitchResult.coverageSqMeters / 10000).toFixed(2) + ' ha' : 'N/A');
  const gcpLine = stitchResult.hasGcpList
    ? `<div style="color: #34d399; font-size: 0.72rem;">GCPs: <b>${stitchResult.gcpObservationCount || 0} obs (gcp_list.txt)</b></div>`
    : '';

  const popupContent = `
    <div style="font-family: inherit; font-size: 0.78rem; min-width: 190px;">
      <div style="font-weight: 700; color: #34d399; margin-bottom: 4px;">${isNodeOdm ? '🛰️ NodeODM GeoTIFF Orthomosaic' : '🗺️ Stitched Orthomosaic Preview'}</div>
      <div style="color: var(--text-muted); font-size: 0.72rem;">Photos Processed: <b>${photoCount}</b></div>
      <div style="color: var(--text-muted); font-size: 0.72rem;">Engine: <b>${engineName}</b></div>
      ${gcpLine}
      <div style="color: var(--text-muted); font-size: 0.72rem;">Coverage: <b>${cov}</b></div>
    </div>
  `;
  overlay.bindPopup(popupContent);
  overlay.addTo(stitchedOrthomosaicGroup);
  currentStitchedOverlay = overlay;

  if (options.fitBounds !== false && activeMap.fitBounds) {
    activeMap.fitBounds(imageBounds, { padding: [20, 20], maxZoom: 19 });
  }

  updateStitchedOrthomosaicHudPill(stitchResult, normBounds, opacity);

  return overlay;
}

function setStitchedOrthomosaicOpacity(opacity) {
  if (currentStitchedOverlay && typeof currentStitchedOverlay.setOpacity === 'function') {
    currentStitchedOverlay.setOpacity(opacity);
  }
}

function clearStitchedOrthomosaicMapLayer() {
  if (stitchedOrthomosaicGroup) {
    stitchedOrthomosaicGroup.clearLayers();
  }
  currentStitchedOverlay = null;
  lastStitchedOrthomosaicResult = null;
  if (typeof document !== 'undefined') {
    const pill = document.getElementById('map-ortho-overlay-pill');
    if (pill) {
      pill.classList.add('hidden');
      pill.style.display = 'none';
    }
  }
}

// Night Flight Map Layer & Cloud Cover Layer exports (v1.161.0 - Issue #143, v1.166.0)
if (typeof window !== 'undefined') {
  window.nasaNightLightsLayer = nasaNightLightsLayer;
  window.cloudCoverLayer = cloudCoverLayer;
  window.stitchedOrthomosaicGroup = stitchedOrthomosaicGroup;
  window.renderStitchedOrthomosaicMapLayer = renderStitchedOrthomosaicMapLayer;
  window.setStitchedOrthomosaicOpacity = setStitchedOrthomosaicOpacity;
  window.clearStitchedOrthomosaicMapLayer = clearStitchedOrthomosaicMapLayer;
  window.normalizeBounds = normalizeBounds;
  window.updateStitchedOrthomosaicHudPill = updateStitchedOrthomosaicHudPill;
  window.getReplayAircraftMarkerHtml = getReplayAircraftMarkerHtml;
  window.getReplayDroneMarkerHtml = getReplayDroneMarkerHtml;
  window.setMapPlanningZoom = setMapPlanningZoom;
  window.setMapAirspaceZoom = setMapAirspaceZoom;
}
if (typeof global !== 'undefined') {
  global.nasaNightLightsLayer = nasaNightLightsLayer;
  global.cloudCoverLayer = cloudCoverLayer;
  global.stitchedOrthomosaicGroup = stitchedOrthomosaicGroup;
  global.renderStitchedOrthomosaicMapLayer = renderStitchedOrthomosaicMapLayer;
  global.setStitchedOrthomosaicOpacity = setStitchedOrthomosaicOpacity;
  global.clearStitchedOrthomosaicMapLayer = clearStitchedOrthomosaicMapLayer;
  global.normalizeBounds = normalizeBounds;
  global.updateStitchedOrthomosaicHudPill = updateStitchedOrthomosaicHudPill;
  global.getReplayAircraftMarkerHtml = getReplayAircraftMarkerHtml;
  global.getReplayDroneMarkerHtml = getReplayDroneMarkerHtml;
  global.setMapPlanningZoom = setMapPlanningZoom;
  global.setMapAirspaceZoom = setMapAirspaceZoom;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    setMapPlanningZoom,
    setMapAirspaceZoom,
    getReplayAircraftMarkerHtml,
    getReplayDroneMarkerHtml,
    renderStitchedOrthomosaicMapLayer,
    setStitchedOrthomosaicOpacity,
    clearStitchedOrthomosaicMapLayer,
    normalizeBounds,
    updateStitchedOrthomosaicHudPill
  };
}
