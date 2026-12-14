// ─── RFC 7946 GeoJSON Geometry & Mission Service (Issue #375) ─────────────────
// Zero-dependency WGS84 (EPSG:4326) GeoJSON parser, sanitizer, and exporter.
// Strictly isolated from DJI WPML compilation (WpmlCompiler.js / generateKMZBlob).

/**
 * Validates a single GeoJSON position [lon, lat, alt?] against WGS84 bounds.
 * Rejects NaN, non-finite values, and likely projected CRS coordinates (e.g. UTM).
 * @param {Array<number>} coord
 * @returns {{ valid: boolean, lat?: number, lon?: number, alt?: number, error?: string }}
 */
function validateWgs84Coord(coord) {
  if (!Array.isArray(coord) || coord.length < 2) {
    return { valid: false, error: 'Coordinate must be a [lon, lat] array.' };
  }
  const lon = Number(coord[0]);
  const lat = Number(coord[1]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) {
    return { valid: false, error: 'Coordinate contains non-finite or NaN values.' };
  }
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) {
    const looksProjected = Math.abs(lon) > 1000 || Math.abs(lat) > 1000;
    return {
      valid: false,
      error: looksProjected
        ? `Coordinate [${lon}, ${lat}] appears to use a projected CRS (e.g. UTM meters). Re-export as WGS84 (EPSG:4326) degrees.`
        : `Coordinate [${lon}, ${lat}] is outside valid WGS84 bounds (lon ∈ [-180, 180], lat ∈ [-90, 90]).`
    };
  }
  const result = { valid: true, lat, lon };
  if (coord.length >= 3 && coord[2] !== null && coord[2] !== undefined) {
    const alt = Number(coord[2]);
    if (Number.isFinite(alt)) {
      result.alt = alt;
    }
  }
  return result;
}

/**
 * Computes the arithmetic centroid of an array of { lat, lon } vertices.
 * @param {Array<{lat: number, lon: number}>} vertices
 * @returns {{ lat: number, lon: number } | null}
 */
function computeVertexCentroid(vertices) {
  if (!Array.isArray(vertices) || vertices.length === 0) return null;
  let sumLat = 0;
  let sumLon = 0;
  let count = 0;
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i];
    if (!v) continue;
    const lat = Number(v.lat);
    const lon = Number(v.lon !== undefined ? v.lon : v.lng);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      sumLat += lat;
      sumLon += lon;
      count++;
    }
  }
  if (count === 0) return null;
  return { lat: sumLat / count, lon: sumLon / count };
}

/**
 * Attaches local meter offsets { x, y } relative to (originLat, originLon)
 * matching KmzImporter.js geodeticToLocal() so pattern generators (polygon-grid,
 * perimeter-patrol, exclusion-freeform, corridor) consume imported vertices directly.
 * @param {Array<{lat: number, lon: number, alt?: number}>} vertices
 * @param {number} originLat
 * @param {number} originLon
 * @returns {Array<{lat: number, lon: number, x: number, y: number, alt?: number}>}
 */
function attachLocalMeters(vertices, originLat, originLon) {
  if (!Array.isArray(vertices) || vertices.length === 0) return [];
  const R = 6378137.0;
  const cosOrigin = Math.cos(originLat * Math.PI / 180.0);
  return vertices.map(v => {
    const dLat = (v.lat - originLat) * Math.PI / 180.0;
    const dLon = (v.lon - originLon) * Math.PI / 180.0;
    return {
      lat: v.lat,
      lon: v.lon,
      x: dLon * R * cosOrigin,
      y: dLat * R,
      ...(v.alt !== undefined ? { alt: v.alt } : {})
    };
  });
}

/**
 * Normalizes a raw JSON string or parsed GeoJSON object.
 * @param {string|object} rawInput
 * @returns {{ data?: object, error?: string }}
 */
function _parseGeoJsonInput(rawInput) {
  if (!rawInput) return { error: 'Empty GeoJSON input.' };
  let data = rawInput;
  if (typeof rawInput === 'string') {
    try {
      data = JSON.parse(rawInput);
    } catch (e) {
      return { error: `Invalid JSON syntax: ${e.message}` };
    }
  }
  if (!data || typeof data !== 'object' || !data.type) {
    return { error: 'Not a valid GeoJSON object (missing "type" field).' };
  }
  return { data };
}

/**
 * Converts a GeoJSON linear ring [[lon, lat], ...] into deduplicated { lat, lon } vertices.
 * Strips RFC 7946 closing vertex when last point matches first point.
 * @param {Array<Array<number>>} ringCoords
 * @returns {{ vertices?: Array<{lat: number, lon: number}>, error?: string }}
 */
function _sanitizePolygonRing(ringCoords) {
  if (!Array.isArray(ringCoords) || ringCoords.length < 3) {
    return { error: 'Polygon ring must contain at least 3 coordinates.' };
  }
  const vertices = [];
  for (let i = 0; i < ringCoords.length; i++) {
    const check = validateWgs84Coord(ringCoords[i]);
    if (!check.valid) return { error: check.error };
    const v = { lat: check.lat, lon: check.lon };
    if (check.alt !== undefined) v.alt = check.alt;
    vertices.push(v);
  }
  // Strip RFC 7946 duplicate closing vertex if present
  if (vertices.length >= 4) {
    const first = vertices[0];
    const last = vertices[vertices.length - 1];
    if (Math.abs(first.lat - last.lat) < 1e-9 && Math.abs(first.lon - last.lon) < 1e-9) {
      vertices.pop();
    }
  }
  if (vertices.length < 3) {
    return { error: 'Polygon ring has fewer than 3 distinct vertices.' };
  }
  return { vertices };
}

/**
 * Extracts and sanitizes all Polygon / MultiPolygon exterior rings from a GeoJSON input.
 * @param {string|object} rawInput
 * @returns {{ rings: Array<{ name: string|null, vertices: Array<{lat: number, lon: number}>, properties: object }>, warnings: string[], error?: string }}
 */
function parseGeoJsonPolygons(rawInput) {
  const parsed = _parseGeoJsonInput(rawInput);
  if (parsed.error) return { rings: [], warnings: [], error: parsed.error };

  const rings = [];
  const warnings = [];
  let fatalError = null;

  const visitGeometry = (geom, props = {}) => {
    if (!geom || typeof geom !== 'object' || fatalError) return;
    const name = (props && (props.name || props.title || props.layerName || props.parcelId || props.id)) || null;
    if (geom.type === 'Polygon' && Array.isArray(geom.coordinates) && geom.coordinates.length > 0) {
      const res = _sanitizePolygonRing(geom.coordinates[0]);
      if (res.error) {
        fatalError = res.error;
        return;
      }
      if (geom.coordinates.length > 1) {
        warnings.push('Polygon interior holes were ignored; exterior ring imported.');
      }
      rings.push({ name: name ? String(name) : null, vertices: res.vertices, properties: props || {} });
    } else if (geom.type === 'MultiPolygon' && Array.isArray(geom.coordinates)) {
      geom.coordinates.forEach((polyCoords, idx) => {
        if (fatalError || !Array.isArray(polyCoords) || polyCoords.length === 0) return;
        const res = _sanitizePolygonRing(polyCoords[0]);
        if (res.error) {
          fatalError = res.error;
          return;
        }
        rings.push({
          name: name ? `${name} (${idx + 1})` : null,
          vertices: res.vertices,
          properties: props || {}
        });
      });
    } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach(g => visitGeometry(g, props));
    }
  };

  const data = parsed.data;
  if (data.type === 'FeatureCollection' && Array.isArray(data.features)) {
    data.features.forEach(f => {
      if (f && f.geometry) visitGeometry(f.geometry, f.properties || {});
    });
  } else if (data.type === 'Feature' && data.geometry) {
    visitGeometry(data.geometry, data.properties || {});
  } else {
    visitGeometry(data, {});
  }

  if (fatalError) {
    return { rings: [], warnings, error: fatalError };
  }
  if (rings.length === 0) {
    return { rings: [], warnings, error: 'No valid Polygon or MultiPolygon features found in GeoJSON.' };
  }
  return { rings, warnings };
}

/**
 * Extracts and sanitizes all LineString / MultiLineString geometries from a GeoJSON input.
 * @param {string|object} rawInput
 * @returns {{ lines: Array<{ name: string|null, vertices: Array<{lat: number, lon: number, alt?: number}>, properties: object }>, warnings: string[], error?: string }}
 */
function parseGeoJsonLineStrings(rawInput) {
  const parsed = _parseGeoJsonInput(rawInput);
  if (parsed.error) return { lines: [], warnings: [], error: parsed.error };

  const lines = [];
  const warnings = [];
  let fatalError = null;

  const sanitizeLine = (coords) => {
    if (!Array.isArray(coords) || coords.length < 2) {
      return { error: 'LineString must contain at least 2 coordinates.' };
    }
    const vertices = [];
    for (let i = 0; i < coords.length; i++) {
      const check = validateWgs84Coord(coords[i]);
      if (!check.valid) return { error: check.error };
      const v = { lat: check.lat, lon: check.lon };
      if (check.alt !== undefined) v.alt = check.alt;
      vertices.push(v);
    }
    return { vertices };
  };

  const visitGeometry = (geom, props = {}) => {
    if (!geom || typeof geom !== 'object' || fatalError) return;
    const name = (props && (props.name || props.title || props.layerName || props.id)) || null;
    if (geom.type === 'LineString' && Array.isArray(geom.coordinates)) {
      const res = sanitizeLine(geom.coordinates);
      if (res.error) { fatalError = res.error; return; }
      lines.push({ name: name ? String(name) : null, vertices: res.vertices, properties: props || {} });
    } else if (geom.type === 'MultiLineString' && Array.isArray(geom.coordinates)) {
      geom.coordinates.forEach((lineCoords, idx) => {
        if (fatalError) return;
        const res = sanitizeLine(lineCoords);
        if (res.error) { fatalError = res.error; return; }
        lines.push({
          name: name ? `${name} (${idx + 1})` : null,
          vertices: res.vertices,
          properties: props || {}
        });
      });
    } else if (geom.type === 'GeometryCollection' && Array.isArray(geom.geometries)) {
      geom.geometries.forEach(g => visitGeometry(g, props));
    }
  };

  const data = parsed.data;
  if (data.type === 'FeatureCollection' && Array.isArray(data.features)) {
    data.features.forEach(f => {
      if (f && f.geometry) visitGeometry(f.geometry, f.properties || {});
    });
  } else if (data.type === 'Feature' && data.geometry) {
    visitGeometry(data.geometry, data.properties || {});
  } else {
    visitGeometry(data, {});
  }

  if (fatalError) {
    return { lines: [], warnings, error: fatalError };
  }
  if (lines.length === 0) {
    return { lines: [], warnings, error: 'No valid LineString or MultiLineString features found in GeoJSON.' };
  }
  return { lines, warnings };
}

/**
 * Closes a polygon ring in RFC 7946 [lon, lat] format.
 * @param {Array<{lat: number, lon?: number, lng?: number}>} vertices
 * @returns {Array<Array<number>>}
 */
function _toClosedGeoJsonRing(vertices) {
  const coords = [];
  for (let i = 0; i < vertices.length; i++) {
    const pt = vertices[i];
    if (!pt) continue;
    const lat = Number(pt.lat);
    const lon = Number(pt.lon !== undefined ? pt.lon : pt.lng);
    if (Number.isFinite(lat) && Number.isFinite(lon)) {
      coords.push([lon, lat]);
    }
  }
  if (coords.length >= 3) {
    const first = coords[0];
    const last = coords[coords.length - 1];
    if (Math.abs(first[0] - last[0]) > 1e-9 || Math.abs(first[1] - last[1]) > 1e-9) {
      coords.push([first[0], first[1]]);
    }
  }
  return coords;
}

/**
 * Serializes a single Aalaapi Sky layer's spatial geometry to an RFC 7946 FeatureCollection.
 * Supports polygon layers (boundary-polygon, polygon-grid, perimeter-patrol, exclusion-freeform)
 * and linear layers (corridor, road-following, freeform).
 * @param {object} layer
 * @returns {object|null}
 */
function buildLayerGeometryGeoJson(layer) {
  if (!layer || typeof layer !== 'object') return null;

  const features = [];
  const pattern = layer.pattern || '';

  const isLinear = pattern === 'corridor' || pattern === 'road-following' || pattern === 'freeform';
  if (isLinear) {
    const rawPts = pattern === 'corridor'
      ? (layer.corridorCenterline || [])
      : (pattern === 'road-following' ? (layer.roadWaypoints || []) : (layer.freeformWaypoints || []));
    const coords = [];
    rawPts.forEach(pt => {
      if (!pt) return;
      const lat = Number(pt.lat);
      const lon = Number(pt.lon !== undefined ? pt.lon : pt.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
      const alt = Number(pt.alt);
      coords.push(Number.isFinite(alt) ? [lon, lat, alt] : [lon, lat]);
    });
    if (coords.length >= 2) {
      features.push({
        type: 'Feature',
        properties: {
          featureRole: 'layer_line',
          layerId: layer.id || null,
          name: layer.name || pattern,
          pattern,
          altitudeM: typeof layer.altitude === 'number' ? layer.altitude : null,
          corridorWidthM: pattern === 'corridor' ? (layer.corridorWidth || 60) : null,
          stroke: layer.color || '#06b6d4'
        },
        geometry: {
          type: 'LineString',
          coordinates: coords
        }
      });
    }
  } else {
    const rawPoly = (Array.isArray(layer.polygonVertices) && layer.polygonVertices.length >= 3)
      ? layer.polygonVertices
      : (Array.isArray(layer.boundaryPolygon) && layer.boundaryPolygon.length >= 3 ? layer.boundaryPolygon : []);
    const ring = _toClosedGeoJsonRing(rawPoly);
    if (ring.length >= 4) {
      features.push({
        type: 'Feature',
        properties: {
          featureRole: layer.isExclusionZone ? 'exclusion_zone' : (pattern === 'boundary-polygon' ? 'boundary_parcel' : 'survey_polygon'),
          layerId: layer.id || null,
          name: layer.name || pattern,
          pattern,
          isExclusionZone: !!layer.isExclusionZone,
          altitudeM: typeof layer.altitude === 'number' ? layer.altitude : null,
          minAltitudeM: layer.isExclusionZone ? (layer.minAltitude ?? 0) : null,
          maxAltitudeM: layer.isExclusionZone ? (layer.maxAltitude ?? 60) : null,
          clearanceBufferM: layer.isExclusionZone ? (layer.clearanceBuffer ?? 5) : null,
          stroke: layer.strokeColor || layer.color || '#06b6d4'
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring]
        }
      });
    }
  }

  if (features.length === 0) return null;

  return {
    type: 'FeatureCollection',
    properties: {
      generator: 'Aalaapi Sky',
      exportedAt: new Date().toISOString(),
      crs: 'EPSG:4326'
    },
    features
  };
}

/**
 * Triggers a browser/native download of a layer's spatial geometry as .geojson.
 * @param {object} layer
 */
function exportLayerGeometryGeoJson(layer) {
  const geojson = buildLayerGeometryGeoJson(layer);
  if (!geojson) {
    alert('No valid geometry vertices found on the active layer to export.');
    return false;
  }
  const safeName = String(layer.name || layer.pattern || 'Layer')
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 48);
  const ts = typeof formatISO8601ForFilename === 'function'
    ? formatISO8601ForFilename()
    : new Date().toISOString().replace(/:/g, '-').slice(0, 19);
  const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/geo+json' });
  if (typeof triggerFileDownload === 'function') {
    triggerFileDownload(blob, `Aalaapi_${safeName}_${ts}.geojson`, 'application/geo+json');
  }
  return true;
}

/**
 * Builds an RFC 7946 GeoJSON FeatureCollection for the complete planned mission:
 * - 3D Flight Path LineString ([lon, lat, alt])
 * - Numbered Waypoint Point features with altitude, speed, gimbal pitch, heading, capture metadata
 * - Spatial Modifier Layers (boundaries/parcels, exclusion zones, inclusion zones, GCP/fiducial points)
 * Completely independent of DJI WPML / .kmz packaging.
 * @param {Array<object>} waypoints
 * @param {Array<object>|null} layers
 * @param {object} options
 * @returns {object}
 */
function buildMissionGeoJson(waypoints, layers = null, options = {}) {
  const wps = Array.isArray(waypoints) ? waypoints : [];
  const allLayers = (layers && Array.isArray(layers))
    ? layers
    : ((typeof flightLayers !== 'undefined' && Array.isArray(flightLayers)) ? flightLayers : []);

  const features = [];

  // 1. Planned Flight Path LineString (3D: [lon, lat, alt])
  const pathCoords = [];
  for (let i = 0; i < wps.length; i++) {
    const wp = wps[i];
    if (!wp) continue;
    const lat = Number(wp.lat);
    const lon = Number(wp.lon !== undefined ? wp.lon : wp.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const alt = Number.isFinite(Number(wp.alt)) ? Number(wp.alt) : (options.defaultAltitude || 50);
    pathCoords.push([lon, lat, alt]);
  }

  if (pathCoords.length >= 2) {
    features.push({
      type: 'Feature',
      properties: {
        featureRole: 'flight_path',
        name: options.missionName || 'Aalaapi Sky Planned Flight Path',
        waypointCount: pathCoords.length,
        droneModel: options.droneModel || (typeof document !== 'undefined' ? (document.getElementById('drone-model')?.value || null) : null),
        stroke: '#06b6d4',
        'stroke-width': 3
      },
      geometry: {
        type: 'LineString',
        coordinates: pathCoords
      }
    });
  }

  // 2. Individual Waypoint Point Features
  for (let i = 0; i < wps.length; i++) {
    const wp = wps[i];
    if (!wp) continue;
    const lat = Number(wp.lat);
    const lon = Number(wp.lon !== undefined ? wp.lon : wp.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const alt = Number.isFinite(Number(wp.alt)) ? Number(wp.alt) : (options.defaultAltitude || 50);
    features.push({
      type: 'Feature',
      properties: {
        featureRole: 'waypoint',
        index: i + 1,
        layerId: wp.layerId || null,
        layerName: wp.layerName || null,
        altitudeM: alt,
        speedMs: Number.isFinite(Number(wp.speed)) ? Number(wp.speed) : null,
        gimbalPitchDeg: Number.isFinite(Number(wp.pitch)) ? Number(wp.pitch) : null,
        headingDeg: Number.isFinite(Number(wp.heading)) ? Number(wp.heading) : null,
        headingMode: wp.headingMode || null,
        captureMode: wp.captureMode || null,
        phase: wp.phase || null
      },
      geometry: {
        type: 'Point',
        coordinates: [lon, lat, alt]
      }
    });
  }

  // 3. Spatial Modifier Layers (Parcels/Boundaries, Exclusion Zones, Inclusion Zones, GCPs)
  const spatial = (typeof extractSpatialMissionLayers === 'function')
    ? extractSpatialMissionLayers(allLayers)
    : { groundControl: [], inclusionZones: [], exclusionZones: [], parcels: [] };

  (spatial.parcels || []).forEach(p => {
    const ring = _toClosedGeoJsonRing(p.polygon || []);
    if (ring.length >= 4) {
      features.push({
        type: 'Feature',
        properties: {
          featureRole: 'boundary_parcel',
          layerId: p.layerId,
          name: p.layerName,
          enabled: p.enabled,
          stroke: p.strokeColor || '#06b6d4',
          'fill-opacity': (typeof p.fillOpacity === 'number' ? p.fillOpacity : 15) / 100
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring]
        }
      });
    }
  });

  (spatial.exclusionZones || []).forEach(ez => {
    const ring = _toClosedGeoJsonRing(ez.polygon || []);
    if (ring.length >= 4) {
      features.push({
        type: 'Feature',
        properties: {
          featureRole: 'exclusion_zone',
          layerId: ez.layerId,
          name: ez.layerName,
          pattern: ez.pattern,
          enabled: ez.enabled,
          allAltitudes: ez.allAltitudes,
          minAltitudeM: ez.minAltitude,
          maxAltitudeM: ez.maxAltitude,
          clearanceBufferM: ez.clearanceBuffer,
          stroke: '#ef4444',
          fill: '#ef4444',
          'fill-opacity': 0.2
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring]
        }
      });
    }
  });

  (spatial.inclusionZones || []).forEach(iz => {
    const ring = _toClosedGeoJsonRing(iz.polygon || []);
    if (ring.length >= 4) {
      features.push({
        type: 'Feature',
        properties: {
          featureRole: 'inclusion_zone',
          layerId: iz.layerId,
          name: iz.layerName,
          targetHeightM: iz.targetHeight,
          stroke: '#10b981'
        },
        geometry: {
          type: 'Polygon',
          coordinates: [ring]
        }
      });
    }
  });

  (spatial.groundControl || []).forEach(gcp => {
    const lat = Number(gcp.lat);
    const lon = Number(gcp.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const alt = Number.isFinite(Number(gcp.alt)) ? Number(gcp.alt) : 0;
    features.push({
      type: 'Feature',
      properties: {
        featureRole: 'gcp_fiducial',
        id: gcp.id,
        code: gcp.code,
        role: gcp.role,
        type: gcp.type,
        markerId: gcp.markerId,
        physicalSizeMeters: gcp.physicalSizeMeters,
        layerId: gcp.layerId,
        layerName: gcp.layerName,
        'marker-color': gcp.color || '#f59e0b'
      },
      geometry: {
        type: 'Point',
        coordinates: [lon, lat, alt]
      }
    });
  });

  return {
    type: 'FeatureCollection',
    properties: {
      generator: 'Aalaapi Sky',
      format: 'Aalaapi-Mission-GeoJSON',
      rfc: 'RFC 7946',
      crs: 'EPSG:4326',
      exportedAt: new Date().toISOString(),
      waypointCount: pathCoords.length
    },
    features
  };
}

if (typeof window !== 'undefined') {
  window.validateWgs84Coord = validateWgs84Coord;
  window.computeVertexCentroid = computeVertexCentroid;
  window.attachLocalMeters = attachLocalMeters;
  window.parseGeoJsonPolygons = parseGeoJsonPolygons;
  window.parseGeoJsonLineStrings = parseGeoJsonLineStrings;
  window.buildLayerGeometryGeoJson = buildLayerGeometryGeoJson;
  window.exportLayerGeometryGeoJson = exportLayerGeometryGeoJson;
  window.buildMissionGeoJson = buildMissionGeoJson;
}
