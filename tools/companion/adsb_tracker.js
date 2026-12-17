/**
 * Aalaapi Sky - Manned Aircraft Airspace Awareness (ADS-B Tracker Daemon)
 * 
 * Coordinates RTL-SDR.COM / dump1090 receivers on 1090 MHz to track manned aircraft
 * transponder frames near the active drone pilot position.
 * 
 * Features:
 * - Decodes Mode S SBS-1 / BaseStation CSV streams (TCP port 30003 or stdout)
 * - Decodes dump1090 aircraft.json REST/file payloads
 * - Computes Haversine horizontal distances, relative bearings, and cardinal vectors
 * - Performs spatial boundary and altitude ceiling deconfliction filtering
 * - Tracks aircraft state transitions (safe <-> breached) with automatic stale pruning
 * - Provides synthetic simulation injection for offline testing and demonstration
 */

const net = require('node:net');
const dns = require('node:dns');
const { EventEmitter } = require('node:events');
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const EARTH_RADIUS_METERS = 6371000;
const METERS_PER_STATUTE_MILE = 1609.344;
const METERS_PER_NAUTICAL_MILE = 1852.0;

// Data sources produced by the pilot's own local receiver (dump1090 / RTL-SDR / SBS-1 / AVR)
const LOCAL_ADSB_SOURCES = ['sbs-tcp', 'sbs-1', 'avr-tcp', 'mode-s-avr', 'dump1090-tcp', 'dump1090-json', 'local'];
// Local receiver data is considered authoritative for this long after its last frame
const LOCAL_RECENT_MS = 45000;

const CARDINAL_POINTS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'
];

/**
 * Calculates Haversine distance in meters between two lat/lon points.
 */
function calculateHaversineDistance(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const phi1 = lat1 * toRad;
  const phi2 = lat2 * toRad;

  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
            Math.cos(phi1) * Math.cos(phi2) *
            Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_METERS * c;
}

/**
 * Calculates initial true bearing in degrees (0 - 360) from point 1 to point 2.
 */
function calculateBearing(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const phi1 = lat1 * toRad;
  const phi2 = lat2 * toRad;
  const lambda1 = lon1 * toRad;
  const lambda2 = lon2 * toRad;

  const y = Math.sin(lambda2 - lambda1) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) -
            Math.sin(phi1) * Math.cos(phi2) * Math.cos(lambda2 - lambda1);
  const deg = (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
  return Math.round(deg);
}

/**
 * Converts degrees (0 - 360) into 16-point cardinal compass string.
 */
function degreesToCardinal(deg) {
  const normalized = (deg % 360 + 360) % 360;
  const index = Math.round(normalized / 22.5) % 16;
  return CARDINAL_POINTS[index];
}

/**
 * Calculates destination point given starting lat/lon, initial bearing, and distance along a great circle.
 * @param {number} lat Latitude in degrees
 * @param {number} lon Longitude in degrees
 * @param {number} bearingDeg Initial bearing in degrees
 * @param {number} distanceMeters Distance to project in meters
 * @returns {{lat: number, lon: number}}
 */
function calculateDestinationPoint(lat, lon, bearingDeg, distanceMeters) {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const phi1 = lat * toRad;
  const lambda1 = lon * toRad;
  const theta = (bearingDeg % 360 + 360) % 360 * toRad;
  const delta = distanceMeters / EARTH_RADIUS_METERS;

  const sinPhi2 = Math.sin(phi1) * Math.cos(delta) + Math.cos(phi1) * Math.sin(delta) * Math.cos(theta);
  const phi2 = Math.asin(Math.max(-1, Math.min(1, sinPhi2)));
  const y = Math.sin(theta) * Math.sin(delta) * Math.cos(phi1);
  const x = Math.cos(delta) - Math.sin(phi1) * Math.sin(phi2);
  const lambda2 = lambda1 + Math.atan2(y, x);

  const destLat = phi2 * toDeg;
  const destLon = ((lambda2 * toDeg + 540) % 360) - 180;
  return { lat: destLat, lon: destLon };
}

/**
 * Returns shortest signed angular difference (deg1 - deg2) in range [-180, 180].
 * @param {number} deg1
 * @param {number} deg2
 * @returns {number}
 */
function shortestAngularDifference(deg1, deg2) {
  let diff = (deg1 - deg2) % 360;
  if (diff > 180) diff -= 360;
  if (diff < -180) diff += 360;
  return diff;
}

const HELI_ICAO_TYPES = new Set([
  'R22', 'R44', 'R66', 'B06', 'B206', 'B212', 'B214', 'B222', 'B230', 'B407', 'B412', 'B427', 'B429', 'B430',
  'UH1', 'AH1', 'OH58', 'H500', 'EC20', 'EC30', 'EC35', 'EC45', 'EC55', 'EC75', 'EC25',
  'H120', 'H125', 'H130', 'H135', 'H145', 'H155', 'H160', 'H175', 'H215', 'H225',
  'AS50', 'AS55', 'AS65', 'SA33', 'SA34', 'BO10', 'BK117',
  'S76', 'S92', 'S70', 'UH60', 'H60', 'H53', 'CH53', 'S61', 'S64', 'S300', 'S330', 'S333',
  'A109', 'A119', 'A139', 'A169', 'A189', 'AW09', 'AW10', 'EH10',
  'MD50', 'MD52', 'MD60', 'MD90', 'EXPL', 'CH47', 'H47', 'AH64', 'V22',
  'EN28', 'EN48', 'G2CA', 'MI8', 'MI17', 'MI24', 'MI26', 'KA27', 'KA32', 'KA52',
  'AL03', 'HUCO', 'LYNX', 'R216', 'R280'
]);

const JET_ICAO_TYPES = new Set([
  'B703', 'B712', 'B720', 'B721', 'B722', 'B731', 'B732', 'B733', 'B734', 'B735', 'B736', 'B737', 'B738', 'B739',
  'B37M', 'B38M', 'B39M', 'B741', 'B742', 'B743', 'B744', 'B748', 'B752', 'B753', 'B762', 'B763', 'B764',
  'B772', 'B773', 'B77L', 'B77W', 'B788', 'B789', 'B78X', 'C17', 'KC135', 'E3TF',
  'A306', 'A30B', 'A310', 'A318', 'A319', 'A320', 'A321', 'A20N', 'A21N', 'A332', 'A333', 'A338', 'A339',
  'A342', 'A343', 'A345', 'A346', 'A359', 'A35K', 'A388', 'A220', 'BCS1', 'BCS3',
  'E135', 'E145', 'E170', 'E175', 'E190', 'E195', 'E290', 'E295', 'E50P', 'E55P', 'E545', 'E550', 'PRM1',
  'CRJ1', 'CRJ2', 'CRJ7', 'CRJ9', 'CRJX', 'CL30', 'CL35', 'CL60', 'CL65',
  'GLEX', 'GL5T', 'GL6T', 'GL7T', 'GL8T', 'GLF4', 'GLF5', 'GLF6', 'G150', 'G200', 'G280', 'GA5C', 'GA6C', 'G650', 'G700', 'G800',
  'FA10', 'FA20', 'FA50', 'F900', 'F2TH', 'FA7X', 'FA8X', 'FA6X',
  'C500', 'C501', 'C510', 'C525', 'C25A', 'C25B', 'C25C', 'C25D', 'C550', 'C560', 'C56X', 'C650', 'C680', 'C68A', 'C700', 'C750',
  'LJ24', 'LJ25', 'LJ31', 'LJ35', 'LJ36', 'LJ40', 'LJ45', 'LJ55', 'LJ60', 'LJ70', 'LJ75',
  'BE40', 'H25B', 'HA420', 'SF50', 'PC24',
  'F15', 'F16', 'F18', 'F22', 'F35', 'T38', 'A10', 'B1', 'B2', 'B52', 'EUFI', 'RFL', 'TOR', 'HAWK', 'L39'
]);

const PROP_ICAO_TYPES = new Set([
  'C150', 'C152', 'C170', 'C172', 'C175', 'C177', 'C180', 'C182', 'C185', 'C206', 'C207', 'C208', 'C210', 'C310', 'C320', 'C337', 'C340', 'C402', 'C404', 'C414', 'C421',
  'PA18', 'PA22', 'PA24', 'PA28', 'PA30', 'PA31', 'PA32', 'PA34', 'PA38', 'PA44', 'PA46',
  'BE33', 'BE35', 'BE36', 'BE55', 'BE58', 'BE76', 'BE95', 'BE9L', 'BE20', 'BE30', 'B350', 'B190',
  'SR20', 'SR22', 'PC6', 'PC12', 'TBM7', 'TBM8', 'TBM9', 'TB10', 'TB20', 'TB21',
  'M20J', 'M20P', 'M20R', 'M20T', 'M20U', 'M20V', 'M20',
  'DA20', 'DA40', 'DA42', 'DA50', 'DA62',
  'RV3', 'RV4', 'RV6', 'RV7', 'RV8', 'RV9', 'RV10', 'RV12', 'RV14',
  'DHC2', 'DHC3', 'DHC6', 'DH8A', 'DH8B', 'DH8C', 'DH8D',
  'AT43', 'AT45', 'AT72', 'AT75', 'AT76', 'SF34', 'SB20', 'AA1', 'AA5'
]);

/**
 * Classifies an aircraft into a maneuverability/airframe class matching AdsbAirspaceManager.classifyAircraft.
 * @param {object|string} ac
 * @returns {'helicopter'|'jet'|'prop'|'glider'|'balloon'|'drone'|'aircraft'}
 */
function classifyAircraftType(ac) {
  if (!ac) return 'aircraft';
  if (typeof ac === 'string') {
    const s = ac.toLowerCase();
    if (s === 'helicopter' || s === 'heli') return 'helicopter';
    if (s === 'jet') return 'jet';
    if (s === 'prop' || s === 'propeller') return 'prop';
    if (s === 'glider') return 'glider';
    if (s === 'balloon') return 'balloon';
    if (s === 'drone') return 'drone';
    return 'aircraft';
  }
  const explicitType = (ac.aircraftType || ac.type || '').toString().trim().toLowerCase();
  if (['helicopter', 'jet', 'prop', 'glider', 'balloon', 'drone'].includes(explicitType)) {
    return explicitType;
  }
  const cat = (ac.category || '').toString().trim().toUpperCase();
  if (cat === 'A7') return 'helicopter';
  if (cat === 'B1') return 'glider';
  if (cat === 'B2') return 'balloon';
  if (cat === 'B6') return 'drone';
  if (['A3', 'A4', 'A5', 'A6'].includes(cat)) return 'jet';
  if (cat === 'A1' || cat === 'A2') return 'prop';

  const rawType = (ac.aircraftType || ac.t || ac.type || '').toString().trim().toUpperCase();
  if (HELI_ICAO_TYPES.has(rawType)) return 'helicopter';
  if (JET_ICAO_TYPES.has(rawType)) return 'jet';
  if (PROP_ICAO_TYPES.has(rawType)) return 'prop';
  if (/^B7[0-9]|A3[0-9]|CRJ|E[12][0-9]{2}|GLF|CL[36]|LJ[0-9]|FA[0-9]/i.test(rawType)) return 'jet';
  if (/^C1[578][0-9]|C20[0-9]|PA[0-9]|BE[0-9]|SR2[02]|DA[246][0-9]|RV[0-9]/i.test(rawType)) return 'prop';
  if (/^R[246][246]|EC[0-9]|AS[0-9]|UH[0-9]|AW[0-9]|H[12][0-9]{2}/i.test(rawType)) return 'helicopter';

  const callsign = (ac.callsign || ac.flight || '').toUpperCase();
  if (/(?:HELI|COPTER|LIFEFLIGHT|MEDEVAC|AIRAMB|AIRCARE|STAT|RESCUE|STAR\d|SKY\d|POLICE|CHP)/i.test(callsign)) {
    return 'helicopter';
  }
  if (/^(?:AAL|DAL|UAL|SWA|BAW|AFR|DLH|JBU|ASA|FFT|FDX|UPS)\d+/i.test(callsign)) {
    return 'jet';
  }

  const spd = typeof ac.speed === 'number' ? ac.speed : 0;
  const alt = typeof ac.altitude === 'number' ? ac.altitude : (typeof ac.altBaro === 'number' ? ac.altBaro : 0);
  if (spd >= 260 || alt >= 20000) return 'jet';
  if (spd > 0 && spd <= 90 && alt > 0 && alt <= 2000) return 'helicopter';
  if (spd > 0 && spd <= 180 && alt > 0 && alt <= 14000) return 'prop';
  return 'aircraft';
}

/**
 * Computes maximum recent heading deviation (in degrees) over a sliding window to detect
 * whether a departing aircraft is turning/maneuvering outside its steady-flight cone.
 * @param {object} ac
 * @param {number} [nowMs=Date.now()]
 * @param {number} [windowMs=20000]
 * @returns {number}
 */
function computeHeadingChangeDeg(ac, nowMs = Date.now(), windowMs = 20000) {
  if (!ac) return 0;
  if (typeof ac.headingChangeDeg === 'number' && !isNaN(ac.headingChangeDeg)) {
    return Math.abs(ac.headingChangeDeg);
  }
  const currentTrack = typeof ac.track === 'number' && !isNaN(ac.track) ? ac.track : null;
  if (currentTrack === null) return 0;

  if (Array.isArray(ac.trackHistory) && ac.trackHistory.length >= 2) {
    const recent = ac.trackHistory.filter(s => s && typeof s.track === 'number' && (typeof s.time !== 'number' || (nowMs - s.time) <= windowMs));
    const samples = recent.length >= 2 ? recent : ac.trackHistory.slice(-6);
    let maxDiff = 0;
    for (const s of samples) {
      if (s && typeof s.track === 'number' && !isNaN(s.track)) {
        const diff = Math.abs(shortestAngularDifference(currentTrack, s.track));
        if (diff > maxDiff) maxDiff = diff;
      }
    }
    return maxDiff;
  }

  // Fallback: estimate prior course from position history breadcrumbs when trackHistory is absent
  if (Array.isArray(ac.history) && ac.history.length >= 2) {
    const recentPts = ac.history.filter(pt => Array.isArray(pt) && pt.length >= 2 && (pt.length < 4 || (nowMs - pt[3]) <= windowMs));
    const pts = recentPts.length >= 2 ? recentPts : ac.history.slice(-4);
    if (pts.length >= 2) {
      const oldest = pts[0];
      const latest = pts[pts.length - 1];
      const dist = calculateHaversineDistance(oldest[0], oldest[1], latest[0], latest[1]);
      if (dist >= 100) {
        const histBearing = calculateBearing(oldest[0], oldest[1], latest[0], latest[1]);
        return Math.abs(shortestAngularDifference(currentTrack, histBearing));
      }
    }
  }

  return 0;
}

/**
 * Evaluates whether an aircraft inside the proximity radius is a steady departing fixed-wing aircraft
 * (>90° off-boresight and not turning outside its cone) whose breach alert should be suppressed (Issue #381).
 * Helicopters, drones, gliders, balloons, slow/unknown traffic, and maneuvering aircraft always alert.
 *
 * @param {object} ac
 * @param {number} homeLat
 * @param {number} homeLon
 * @param {object} [options={}]
 * @returns {{isDeparting: boolean, suppressAlert: boolean, isManeuvering: boolean, headingChangeDeg: number, aircraftClass: string, offBoresightDeg: number|null, suppressReason: string|null}}
 */
function evaluateDepartingSuppression(ac, homeLat, homeLon, options = {}) {
  const result = {
    isDeparting: false,
    suppressAlert: false,
    isManeuvering: false,
    headingChangeDeg: 0,
    aircraftClass: 'aircraft',
    offBoresightDeg: null,
    suppressReason: null
  };
  if (!ac) return result;
  const acLat = (ac.latitude !== undefined && ac.latitude !== null) ? ac.latitude : ac.lat;
  const acLon = (ac.longitude !== undefined && ac.longitude !== null) ? ac.longitude : ac.lon;
  if (acLat === null || acLat === undefined || acLon === null || acLon === undefined) return result;

  const trackDeg = typeof ac.track === 'number' && !isNaN(ac.track) ? ac.track : null;
  if (trackDeg === null) return result;

  const speedKts = typeof ac.speed === 'number' && !isNaN(ac.speed) ? ac.speed : 0;
  const bearingToHome = calculateBearing(acLat, acLon, homeLat, homeLon);
  const offBoresight = Math.abs(shortestAngularDifference(trackDeg, bearingToHome));
  result.offBoresightDeg = Math.round(offBoresight);

  const aircraftClass = classifyAircraftType(ac);
  result.aircraftClass = aircraftClass;

  const devDeg = typeof options.coneDeviationDeg === 'number' && options.coneDeviationDeg >= 0 ? options.coneDeviationDeg : 15;
  const nowMs = typeof options.nowMs === 'number' ? options.nowMs : Date.now();
  const headingChangeDeg = computeHeadingChangeDeg(ac, nowMs);
  result.headingChangeDeg = Math.round(headingChangeDeg);
  result.isManeuvering = headingChangeDeg > devDeg;

  // Aircraft must have passed abeam (>90° turn required to head back toward home)
  if (offBoresight <= 90) return result;
  result.isDeparting = true;

  if (options.suppressDepartingAircraft === false) return result;
  if (speedKts < 40) return result;

  // Maneuverable / unpredictable airframes always alert inside proximity ring
  if (['helicopter', 'drone', 'glider', 'balloon'].includes(aircraftClass)) {
    return result;
  }

  // Fixed-wing jets & props (and fast >=180 kt unclassified aircraft) suppress in straight flight,
  // but immediately resume alerting if changing heading outside their cone.
  const isEligibleFixedWing = (aircraftClass === 'jet' || aircraftClass === 'prop' || (aircraftClass === 'aircraft' && speedKts >= 180));
  if (!isEligibleFixedWing) return result;

  if (result.isManeuvering) {
    result.suppressReason = 'departing_maneuvering';
    return result;
  }

  result.suppressAlert = true;
  result.suppressReason = aircraftClass === 'aircraft' ? 'departing_fast_unknown' : 'departing_fixed_wing';
  return result;
}

/**
 * Evaluates whether an aircraft is operating within an airport's terminal airspace
 * and matches landing / traffic pattern descent profile.
 * @param {object} ac Aircraft telemetry object
 * @param {Array<object>|Map} airports List or Map of airport reference objects {id, name, lat, lon, radiusNm, ceilingFt}
 * @param {number} [maxLandingAltitudeFt=3000] Maximum altitude in feet AGL/relative to qualify as terminal landing traffic
 * @param {number} [airportRadiusNm=4.0] Airport airspace radius in nautical miles
 * @returns {{inAirportAirspace: boolean, airport: object|null, isLanding: boolean, distanceMeters: number|null, distanceNm: number|null}}
 */
function checkAirportAirspace(ac, airports, maxLandingAltitudeFt = 3000, airportRadiusNm = 4.0) {
  const result = {
    inAirportAirspace: false,
    airport: null,
    isLanding: false,
    distanceMeters: null,
    distanceNm: null
  };

  if (!ac || ac.latitude === null || ac.longitude === null || ac.latitude === undefined || ac.longitude === undefined) {
    return result;
  }

  const airportList = Array.isArray(airports) 
    ? airports 
    : (airports instanceof Map ? Array.from(airports.values()) : []);

  if (airportList.length === 0) return result;

  const alt = ac.altitude !== null && ac.altitude !== undefined 
    ? ac.altitude 
    : (ac.altitudeGeometric !== null && ac.altitudeGeometric !== undefined ? ac.altitudeGeometric : null);

  const vRate = typeof ac.verticalRate === 'number' && !isNaN(ac.verticalRate) ? ac.verticalRate : 0;
  const speed = typeof ac.speed === 'number' && !isNaN(ac.speed) ? ac.speed : 0;

  for (const apt of airportList) {
    if (!apt || typeof apt.lat !== 'number' || typeof apt.lon !== 'number') continue;
    const dMeters = calculateHaversineDistance(ac.latitude, ac.longitude, apt.lat, apt.lon);
    const radNm = typeof apt.radiusNm === 'number' && apt.radiusNm > 0 
      ? apt.radiusNm 
      : (typeof airportRadiusNm === 'number' && airportRadiusNm > 0 ? airportRadiusNm : 4.0);
    const radMeters = radNm * METERS_PER_NAUTICAL_MILE;

    if (dMeters <= radMeters) {
      const dNm = Math.round((dMeters / METERS_PER_NAUTICAL_MILE) * 10) / 10;
      const ceiling = typeof apt.ceilingFt === 'number' && apt.ceilingFt > 0 ? apt.ceilingFt : maxLandingAltitudeFt;

      const isLowAlt = ac.isOnGround || alt === null || alt <= ceiling;
      // Landing profile: on ground, or low altitude with descending/level vertical rate or terminal speed
      const isLandingProfile = ac.isOnGround || (isLowAlt && (vRate <= 300 || speed <= 220));

      result.inAirportAirspace = true;
      result.airport = {
        id: apt.id || apt.icao || 'AIRPORT',
        name: apt.name || apt.id || 'Airport',
        lat: apt.lat,
        lon: apt.lon,
        distanceMeters: Math.round(dMeters),
        distanceNm: dNm
      };
      result.distanceMeters = Math.round(dMeters);
      result.distanceNm = dNm;
      result.isLanding = isLowAlt && isLandingProfile;
      break;
    }
  }

  return result;
}

/**
 * Evaluates whether an aircraft outside the proximity radius is on a forward trajectory cone
 * that will breach the RPIC's horizontal proximity radius and vertical ceiling within warningMinutes.
 * Factors in ground speed, heading deviation angle, vertical ascent/descent rate, and airport landing suppression.
 * 
 * @param {object} ac Aircraft state object
 * @param {number} homeLat RPIC latitude
 * @param {number} homeLon RPIC longitude
 * @param {number} [distanceMeters] Distance from aircraft to RPIC (computed if omitted)
 * @param {number} [radiusMeters] Proximity radius in meters
 * @param {number} [maxCeilingFeet] Maximum warning ceiling in feet
 * @param {number} [warningMinutes=2.0] Lookahead time in minutes
 * @param {number} [coneDeviationDeg=15] Angular half-spread cone deviation in degrees
 * @param {object} [options={}] Additional options (airports, suppressAirportLanding, airportRadiusNm)
 * @returns {{isConeWarning: boolean, etaSeconds: number|null, entryDistanceMeters: number|null, closingSpeedKts: number|null, coneLengthMeters: number, offBoresightDeg: number|null, isLanding: boolean, landingAirport: object|null, coneSuppressed: boolean, suppressReason: string|null, projectedAltitude: number|null, verticalRate: number|null}}
 */
function evaluatePredictiveCone(ac, homeLat, homeLon, distanceMeters, radiusMeters, maxCeilingFeet, warningMinutes = 2.0, coneDeviationDeg = 15, options = {}) {
  if (typeof distanceMeters === 'object' && distanceMeters !== null) {
    options = distanceMeters;
    distanceMeters = undefined;
  }

  const result = {
    isConeWarning: false,
    etaSeconds: null,
    entryDistanceMeters: null,
    closingSpeedKts: null,
    coneLengthMeters: 0,
    offBoresightDeg: null,
    isLanding: false,
    landingAirport: null,
    isClimbingOut: false,
    isDescending: false,
    descentSeverity: null,
    verticalRateFpm: null,
    coneSuppressed: false,
    suppressReason: null,
    projectedAltitude: null,
    verticalRate: null
  };

  if (!ac) return result;
  const acLat = (ac.latitude !== undefined && ac.latitude !== null) ? ac.latitude : ac.lat;
  const acLon = (ac.longitude !== undefined && ac.longitude !== null) ? ac.longitude : ac.lon;
  if (acLat === null || acLat === undefined || acLon === null || acLon === undefined) return result;

  const speedKts = typeof ac.speed === 'number' && !isNaN(ac.speed) ? ac.speed : 0;
  const trackDeg = typeof ac.track === 'number' && !isNaN(ac.track) ? ac.track : null;
  if (speedKts <= 0 || trackDeg === null) return result;

  const vRate = typeof ac.verticalRate === 'number' && !isNaN(ac.verticalRate) ? ac.verticalRate : 0;
  result.verticalRate = vRate;
  result.verticalRateFpm = Math.round(vRate);
  if (vRate <= -200) {
    result.isDescending = true;
    if (vRate < -1200) result.descentSeverity = 'severe';
    else if (vRate < -500) result.descentSeverity = 'moderate';
    else result.descentSeverity = 'mild';
  }

  const warnMin = typeof warningMinutes === 'number' && warningMinutes > 0 ? warningMinutes : 2.0;
  const devDeg = typeof coneDeviationDeg === 'number' && coneDeviationDeg >= 0 ? coneDeviationDeg : 15;
  const vMps = speedKts * 0.51444444;
  const coneLengthMeters = Math.round(vMps * (warnMin * 60));
  result.coneLengthMeters = coneLengthMeters;

  // Airport Airspace Landing Suppression (Issue #246)
  const suppressAirportLanding = options.suppressAirportLanding !== false;
  if (suppressAirportLanding && options.airports) {
    const aptRadiusNm = typeof options.airportRadiusNm === 'number' && options.airportRadiusNm > 0 ? options.airportRadiusNm : 4.0;
    const aptCheck = checkAirportAirspace(ac, options.airports, 3000, aptRadiusNm);
    if (aptCheck.isLanding) {
      result.isConeWarning = false;
      result.isLanding = true;
      result.landingAirport = aptCheck.airport;
      result.coneSuppressed = true;
      result.suppressReason = 'airport_landing';
      return result;
    }
  }

  const alt = ac.altitude !== null && ac.altitude !== undefined 
    ? ac.altitude 
    : (ac.alt !== null && ac.alt !== undefined ? ac.alt : (ac.altitudeGeometric !== null && ac.altitudeGeometric !== undefined ? ac.altitudeGeometric : null));

  // High-altitude cruising suppression (Issue #269)
  const highAltFt = typeof options.highAltitudeThresholdFt === 'number' ? options.highAltitudeThresholdFt : 10000;
  const suppressHighAlt = options.suppressHighAltitudeCones !== false;
  if (alt !== null && alt >= highAltFt) {
    result.isHighAltitude = true;
    if (suppressHighAlt) {
      result.coneSuppressed = true;
      result.suppressReason = 'high_altitude_cruise';
      return result;
    }
  }

  const d = typeof distanceMeters === 'number' 
    ? distanceMeters 
    : calculateHaversineDistance(acLat, acLon, homeLat, homeLon);
  const rProx = typeof radiusMeters === 'number' && radiusMeters > 0 ? radiusMeters : (3.0 * METERS_PER_STATUTE_MILE);

  // If already within proximity ring, this is handled by breach detection, not approaching cone
  if (d <= rProx) return result;

  const bearingToHome = calculateBearing(acLat, acLon, homeLat, homeLon);
  const offBoresight = Math.abs(shortestAngularDifference(trackDeg, bearingToHome));
  result.offBoresightDeg = Math.round(offBoresight);

  // Aircraft whose center track is already pointing away (>90° turn required) is diverging, not approaching (Issue #381)
  if (offBoresight > 90) return result;

  // Smallest angle between any ray inside [track - dev, track + dev] and vector to home
  const alphaEff = Math.max(0, offBoresight - devDeg);

  // Aircraft must be generally heading toward the hemisphere of the home point
  if (alphaEff >= 90) return result;

  const alphaEffRad = alphaEff * (Math.PI / 180);
  const dPerp = d * Math.sin(alphaEffRad);

  // Check if ray enters the proximity circle
  if (dPerp > rProx) return result;

  // Forward distance along ray to proximity perimeter entry
  const dEntry = d * Math.cos(alphaEffRad) - Math.sqrt(Math.max(0, (rProx * rProx) - (dPerp * dPerp)));

  if (dEntry > coneLengthMeters) return result;

  const etaSeconds = Math.max(1, Math.round(dEntry / vMps));

  // Ceiling evaluation & Bidirectional vertical rate accounting
  const ceilingFt = typeof maxCeilingFeet === 'number' && maxCeilingFeet > 0 ? maxCeilingFeet : 2500;



  if (alt !== null) {
    const projectedAlt = alt + (vRate * (etaSeconds / 60));
    result.projectedAltitude = Math.round(projectedAlt);

    // Climb-out suppression: If aircraft is climbing and projected to arrive safely above ceiling
    if (vRate > 0 && projectedAlt > ceilingFt) {
      result.isConeWarning = false;
      result.isClimbingOut = true;
      result.coneSuppressed = true;
      result.suppressReason = 'climb_out_above_ceiling';
      return result;
    }

    // Must be either below ceiling now or descending into ceiling by arrival
    if (alt > ceilingFt && projectedAlt > ceilingFt) {
      return result;
    }
  }

  const closingSpeedKts = Math.max(0, Math.round(speedKts * Math.cos(offBoresight * (Math.PI / 180))));

  result.isConeWarning = true;
  result.etaSeconds = etaSeconds;
  result.entryDistanceMeters = Math.round(dEntry);
  result.closingSpeedKts = closingSpeedKts;

  return result;
}

class AdsbAirspaceTracker extends EventEmitter {
  /**
   * @param {object} options
   * @param {number} [options.staleTimeoutMs=60000] Time in ms after which aircraft with no updates are pruned
   * @param {number} [options.tcpPort=30003] dump1090 SBS TCP port
   * @param {string} [options.tcpHost='127.0.0.1'] dump1090 SBS TCP host
   * @param {boolean} [options.autoConnect=false] Whether to attempt TCP connection immediately
   * @param {number} [options.broadcastIntervalMs=500] Throttled broadcast interval in ms for real-time SSE push
   */
  constructor(options = {}) {
    super();
    this.staleTimeoutMs = options.staleTimeoutMs || 60000;
    // Cloud feeds (adsb.lol etc.) poll every 30s, so their records need a longer
    // grace period than high-rate local frames to avoid flickering out between polls (Issue #291).
    this.externalStaleTimeoutMs = options.externalStaleTimeoutMs || Math.max(this.staleTimeoutMs, 90000);
    this.tcpPort = options.tcpPort || 30003;
    this.tcpHost = options.tcpHost || '127.0.0.1';
    
    this.aircraft = new Map(); // hex -> aircraft state object
    this.airports = new Map(); // id -> airport object {id, name, lat, lon, radiusNm, ceilingFt}
    this.totalPackets = 0;
    this.lastPacketTimestamp = 0;
    this.connected = false;
    this.connecting = false;
    this.socket = null;
    this._connectGen = 0;
    this.reconnectTimer = null;
    this.dumpProcess = null;
    this.driverType = 'unknown'; // 'dump1090-tcp' | 'dump1090-proc' | 'simulated' | 'disconnected'
    
    this.silent = options.silent !== undefined ? options.silent : (process.env.NODE_ENV === 'test');
    this.lastWaitingLog = 0;
    this.lastSightLog = new Map();
    this.cachedHardware = null;
    this.cachedHardwareTime = 0;

    // Sub-second SSE push broadcast management
    this.broadcastTimer = null;
    this.pendingBroadcast = false;
    this.broadcastIntervalMs = options.broadcastIntervalMs || 500;

    // Auto-clean interval
    this.cleanupTimer = setInterval(() => this.pruneStaleAircraft(), 15000);
    if (this.cleanupTimer.unref) this.cleanupTimer.unref();

    if (options.autoConnect) {
      this.connectTcp();
    }
  }

  /**
   * Schedules a sub-second push broadcast to all active streaming clients (SSE).
   * Coalesces high-frequency burst packets into smooth 500ms intervals,
   * or pushes immediately if immediate is true (e.g. on new breach or manual inject).
   * @param {boolean} [immediate=false]
   */
  scheduleBroadcast(immediate = false) {
    if (immediate) {
      if (this.broadcastTimer) {
        clearTimeout(this.broadcastTimer);
        this.broadcastTimer = null;
      }
      this.pendingBroadcast = false;
      this.emit('broadcast');
      return;
    }
    this.pendingBroadcast = true;
    if (!this.broadcastTimer) {
      this.broadcastTimer = setTimeout(() => {
        this.broadcastTimer = null;
        if (this.pendingBroadcast) {
          this.pendingBroadcast = false;
          this.emit('broadcast');
        }
      }, this.broadcastIntervalMs);
      if (this.broadcastTimer.unref) this.broadcastTimer.unref();
    }
  }

  /**
   * Diagnostic logger formatted with timestamps.
   */
  log(tag, msg) {
    if (this.silent) return;
    const timeStr = new Date().toLocaleTimeString();
    console.log(`\x1b[36m[${timeStr}]\x1b[0m \x1b[33m${tag}\x1b[0m ${msg}`);
  }

  /**
   * Parse a single line of BaseStation / SBS-1 CSV message.
   * Specification:
   * Field 0: Message type (MSG, SEL, ID, AIR, STA, CLK)
   * Field 1: Transmission type (1 - 8)
   * Field 4: Hex ident (ICAO 24-bit address)
   * Field 10: Callsign
   * Field 11: Altitude (feet)
   * Field 12: Ground speed (knots)
   * Field 13: Track (degrees)
   * Field 14: Latitude
   * Field 15: Longitude
   * Field 16: Vertical rate (fpm)
   * Field 17: Squawk
   * Field 21: Is on ground (0 = airborne, 1 = on ground)
   * 
   * @param {string} line 
   * @returns {object|null} Updated aircraft object or null
   */
  parseSbsMessage(line) {
    if (!line || typeof line !== 'string') return null;
    const parts = line.trim().split(',');
    if (parts.length < 5 || parts[0] !== 'MSG') return null;

    const transType = parseInt(parts[1], 10);
    const hex = (parts[4] || '').trim().toUpperCase();
    if (!hex || !/^[0-9A-F]{6}$/i.test(hex)) return null;

    this.totalPackets++;
    this.lastPacketTimestamp = Date.now();

    let record = this.aircraft.get(hex);
    if (!record) {
      record = {
        hex,
        callsign: null,
        latitude: null,
        longitude: null,
        altitude: null,
        altitudeGeometric: null,
        speed: null,
        track: null,
        verticalRate: null,
        squawk: null,
        isOnGround: false,
        firstSeen: Date.now(),
        lastSeen: Date.now(),
        packetCount: 0,
        dataSource: 'sbs-1',
        history: []
      };
      this.aircraft.set(hex, record);
    }

    record.lastSeen = Date.now();
    record.lastLocalSeen = record.lastSeen;
    record.packetCount++;

    // Callsign (MSG type 1)
    if (transType === 1 && parts[10] && parts[10].trim()) {
      record.callsign = parts[10].trim().replace(/[^A-Za-z0-9]/g, '');
    }

    // Airborne Position (MSG type 2, 3)
    if (transType === 2 || transType === 3) {
      if (parts[11] && !isNaN(parseInt(parts[11], 10))) {
        record.altitude = parseInt(parts[11], 10);
      }
      if (parts[14] && !isNaN(parseFloat(parts[14])) && parts[15] && !isNaN(parseFloat(parts[15]))) {
        const lat = parseFloat(parts[14]);
        const lon = parseFloat(parts[15]);
        if (lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 && (lat !== 0 || lon !== 0)) {
          record.latitude = lat;
          record.longitude = lon;
          record.positionSource = 'local';
          if (!record.history) record.history = [];
          const lastPt = record.history[record.history.length - 1];
          if (!lastPt || Math.abs(lastPt[0] - lat) > 0.0001 || Math.abs(lastPt[1] - lon) > 0.0001) {
            record.history.push([lat, lon, record.altitude || 0, Date.now()]);
            if (record.history.length > 60) record.history.shift();
          }
        }
      }
      if (parts[21] !== undefined) {
        record.isOnGround = parts[21] === '1' || parts[21] === '-1';
      }
    }

    // Airborne Velocity (MSG type 4)
    if (transType === 4) {
      if (parts[12] && !isNaN(parseFloat(parts[12]))) {
        record.speed = Math.round(parseFloat(parts[12]));
      }
      if (parts[13] && !isNaN(parseFloat(parts[13]))) {
        record.track = Math.round(parseFloat(parts[13]));
        this.recordTrackSample(record, record.track, record.lastSeen);
      }
      if (parts[16] && !isNaN(parseInt(parts[16], 10))) {
        record.verticalRate = parseInt(parts[16], 10);
      }
    }

    // Surveillance Altitude (MSG type 5, 7)
    if (transType === 5 || transType === 7) {
      if (parts[11] && !isNaN(parseInt(parts[11], 10))) {
        record.altitude = parseInt(parts[11], 10);
      }
      if (parts[21] !== undefined) {
        record.isOnGround = parts[21] === '1' || parts[21] === '-1';
      }
    }

    // Squawk (MSG type 6)
    if (transType === 6) {
      if (parts[17] && parts[17].trim()) {
        record.squawk = parts[17].trim();
      } else if (parts[16] && parts[16].trim() && /^[0-7]{4}$/.test(parts[16].trim())) {
        record.squawk = parts[16].trim();
      }
      if (parts[11] && !isNaN(parseInt(parts[11], 10))) {
        record.altitude = parseInt(parts[11], 10);
      }
    }

    // Log live aircraft sightings (throttled to once per 15s per aircraft)
    const nowLog = Date.now();
    const lastLog = this.lastSightLog.get(hex) || 0;
    if (record.callsign && record.altitude !== null && nowLog - lastLog > 15000) {
      this.lastSightLog.set(hex, nowLog);
      const posStr = (record.latitude && record.longitude) ? `${record.latitude.toFixed(4)}, ${record.longitude.toFixed(4)}` : 'Position pending';
      this.log('[ADS-B]', `Traffic Sighting: ${record.callsign} (${hex}) | Alt: ${record.altitude} ft | Speed: ${record.speed || 0} kts | ${posStr}`);
    }

    this.scheduleBroadcast();
    return record;
  }

  /**
   * Ingest Raw Mode S AVR frame (e.g. *895cf42534660206ed8c4552ec34; or @000000000000*...; format).
   * Decodes DF11, DF17, DF18 ICAO addresses, Type Codes 1-4 (callsign), 5-8 (ground status),
   * and 9-18, 20-22 (barometric and GNSS altitude).
   * @param {string} line
   * @returns {object|null} Updated aircraft object or null
   */
  parseAvrMessage(line) {
    if (!line || typeof line !== 'string') return null;
    let clean = line.trim();
    if (clean.startsWith('@')) {
      // Strip AVR timestamp prefix (@ followed by 12 hex digits)
      clean = clean.substring(13);
    }
    if (clean.startsWith('*')) {
      clean = clean.substring(1);
    }
    if (clean.endsWith(';')) {
      clean = clean.substring(0, clean.length - 1);
    }
    clean = clean.trim();
    if (!/^[0-9A-Fa-f]{14}$|^[0-9A-Fa-f]{28}$/.test(clean)) return null;

    const rawBytes = Buffer.from(clean, 'hex');
    const df = (rawBytes[0] >> 3) & 0x1F;
    let hex = null;

    // DF 11 (All-Call), DF 17 (Extended Squitter), DF 18 (Non-transponder Extended Squitter / ADS-R / TIS-B)
    if (df === 11 || df === 17 || df === 18) {
      hex = clean.substring(2, 8).toUpperCase();
    }

    this.totalPackets++;
    this.lastPacketTimestamp = Date.now();

    if (!hex || !/^[0-9A-F]{6}$/i.test(hex)) return null;

    let record = this.aircraft.get(hex);
    if (!record) {
      record = {
        hex,
        callsign: null,
        latitude: null,
        longitude: null,
        altitude: null,
        altitudeGeometric: null,
        speed: null,
        track: null,
        verticalRate: null,
        squawk: null,
        isOnGround: false,
        firstSeen: Date.now(),
        lastSeen: Date.now(),
        packetCount: 0,
        dataSource: 'mode-s-avr',
        history: []
      };
      this.aircraft.set(hex, record);
    }

    record.lastSeen = Date.now();
    record.lastLocalSeen = record.lastSeen;
    record.packetCount++;

    // For DF17 / DF18 (112-bit = 28 hex chars), decode ME field (bytes 4..10)
    if (clean.length === 28 && (df === 17 || df === 18)) {
      const tc = (rawBytes[4] >> 3) & 0x1F;
      // Type Codes 1-4: Aircraft Identification (Callsign)
      if (tc >= 1 && tc <= 4) {
        const b = [rawBytes[5], rawBytes[6], rawBytes[7], rawBytes[8], rawBytes[9], rawBytes[10]];
        const charset = '?ABCDEFGHIJKLMNOPQRSTUVWXYZ????? ???????????????0123456789??????';
        const c = [
          b[0] >> 2,
          ((b[0] & 0x03) << 4) | (b[1] >> 4),
          ((b[1] & 0x0F) << 2) | (b[2] >> 6),
          b[2] & 0x3F,
          b[3] >> 2,
          ((b[3] & 0x03) << 4) | (b[4] >> 4),
          ((b[4] & 0x0F) << 2) | (b[5] >> 6),
          b[5] & 0x3F
        ];
        const cs = c.map(val => charset[val] || ' ').join('').trim().replace(/[^A-Za-z0-9]/g, '');
        if (cs) record.callsign = cs;
      } else if (tc >= 5 && tc <= 8) {
        // Type Codes 5-8: Surface Position (aircraft is on the ground)
        record.isOnGround = true;
      } else if ((tc >= 9 && tc <= 18) || (tc >= 20 && tc <= 22)) {
        // Type Codes 9-18: Airborne Position (Baro Altitude)
        // Type Codes 20-22: Airborne Position (GNSS Altitude)
        record.isOnGround = false;
        const altCode = (rawBytes[5] << 4) | ((rawBytes[6] >> 4) & 0x0F);
        // Bit 4 of altCode is the Q-bit (0x10)
        if ((altCode & 0x10) !== 0) {
          const n = ((altCode >> 5) << 4) | (altCode & 0x0F);
          const altFt = (n * 25) - 1000;
          if (altFt >= -1000 && altFt <= 85000) {
            record.altitude = altFt;
            if (tc >= 20) {
              record.altitudeGeometric = altFt;
            }
          }
        }
      } else if (tc === 19) {
        // Airborne Velocity
        record.isOnGround = false;
      }
    }

    // Throttled logging for live sightings
    const nowLog = Date.now();
    const lastLog = this.lastSightLog.get(hex) || 0;
    if (record.callsign && record.altitude !== null && nowLog - lastLog > 15000) {
      this.lastSightLog.set(hex, nowLog);
      const posStr = (record.latitude && record.longitude) ? `${record.latitude.toFixed(4)}, ${record.longitude.toFixed(4)}` : 'Position pending';
      this.log('[ADS-B]', `Traffic Sighting (Mode S): ${record.callsign} (${hex}) | Alt: ${record.altitude} ft | ${posStr}`);
    }

    this.scheduleBroadcast();
    return record;
  }

  /**
   * Ingest dump1090 or readsb JSON format (as produced in aircraft.json or external v2 point APIs).
   * @param {object} json 
   * @param {string} [source='dump1090-json'] Telemetry data source ('local', 'adsb.lol', 'airplanes.live', etc.)
   * @returns {number} Number of aircraft updated
   */
  parseDump1090Json(json, source = 'dump1090-json') {
    if (!json) return 0;
    const aircraftList = Array.isArray(json.aircraft) ? json.aircraft : (Array.isArray(json.ac) ? json.ac : null);
    if (!aircraftList || aircraftList.length === 0) return 0;
    let count = 0;
    const now = Date.now();

    for (const ac of aircraftList) {
      if (!ac.hex || !/^[0-9A-F]{6}$/i.test(ac.hex)) continue;
      const hex = ac.hex.toUpperCase();

      this.totalPackets++;
      this.lastPacketTimestamp = now;

      let record = this.aircraft.get(hex);
      const isLocalIngest = LOCAL_ADSB_SOURCES.includes(source);
      // lastLocalSeen is stamped whenever the local receiver hears the airframe, even if the
      // record was first created by a cloud feed (whose dataSource would otherwise mask it).
      const localSeen = record
        ? (record.lastLocalSeen || (LOCAL_ADSB_SOURCES.includes(record.dataSource) ? record.lastSeen : 0))
        : 0;
      const isLocalRecent = localSeen > 0 && (now - localSeen < LOCAL_RECENT_MS);
      // Only defer to local coordinates if the local receiver actually decoded a position
      // (Mode S-only / AVR records without CPR position must be filled from the cloud feed).
      const hasLocalPosition = Boolean(record && record.latitude !== null && record.longitude !== null && record.positionSource !== 'external');

      if (!record) {
        record = {
          hex,
          callsign: null,
          aircraftType: null,
          registration: null,
          category: null,
          latitude: null,
          longitude: null,
          altitude: null,
          altitudeGeometric: null,
          speed: null,
          track: null,
          verticalRate: null,
          squawk: null,
          isOnGround: false,
          firstSeen: now,
          lastSeen: now,
          packetCount: 0,
          dataSource: source,
          history: []
        };
        this.aircraft.set(hex, record);
      }

      // Enrich aircraft metadata
      if (ac.t) record.aircraftType = String(ac.t).trim();
      if (ac.r) record.registration = String(ac.r).trim();
      if (ac.category) record.category = String(ac.category).trim();

      const callsignRaw = ac.flight || ac.r;
      if (callsignRaw && typeof callsignRaw === 'string' && callsignRaw.trim()) {
        record.callsign = callsignRaw.trim();
      }

      // If record is locally driven, recently active and has a local position, keep local high-frequency coordinates
      if (isLocalRecent && hasLocalPosition && !isLocalIngest) {
        count++;
        continue;
      }

      record.lastSeen = now;
      if (isLocalIngest) record.lastLocalSeen = now;
      record.packetCount++;
      record.dataSource = source;

      if (typeof ac.lat === 'number' && typeof ac.lon === 'number') {
        record.latitude = ac.lat;
        record.longitude = ac.lon;
        record.positionSource = isLocalIngest ? 'local' : 'external';
        if (!record.history) record.history = [];
        const lastPt = record.history[record.history.length - 1];
        if (!lastPt || Math.abs(lastPt[0] - ac.lat) > 0.0001 || Math.abs(lastPt[1] - ac.lon) > 0.0001) {
          const altVal = typeof ac.alt_baro === 'number' ? ac.alt_baro : (typeof ac.alt_geom === 'number' ? ac.alt_geom : 0);
          record.history.push([ac.lat, ac.lon, altVal, now]);
          if (record.history.length > 60) record.history.shift();
        }
      }
      if (ac.alt_baro === 'ground') {
        record.altitude = 0;
        record.isOnGround = true;
      } else if (typeof ac.alt_baro === 'number') {
        record.altitude = ac.alt_baro;
      } else if (typeof ac.alt_geom === 'number') {
        record.altitude = ac.alt_geom;
      }
      if (typeof ac.alt_geom === 'number') {
        record.altitudeGeometric = ac.alt_geom;
      }
      if (typeof ac.track === 'number') {
        record.track = Math.round(ac.track);
        this.recordTrackSample(record, record.track, now);
      }
      if (typeof ac.speed === 'number' || typeof ac.gs === 'number') {
        record.speed = Math.round(ac.speed !== undefined ? ac.speed : ac.gs);
      }
      if (typeof ac.baro_rate === 'number' || typeof ac.geom_rate === 'number') {
        record.verticalRate = ac.baro_rate !== undefined ? ac.baro_rate : ac.geom_rate;
      }
      if (ac.squawk) {
        record.squawk = String(ac.squawk).trim();
      }
      if (ac.seen_pos !== undefined) {
        record.lastPositionSeen = now - (ac.seen_pos * 1000);
      }
      count++;
    }

    if (count > 0) {
      this.scheduleBroadcast();
    }
    return count;
  }

  /**
   * Filter and classify tracked aircraft within user-specified proximity and altitude bounds.
   * 
   * @param {object} criteria
   * @param {number} criteria.homeLat Drone pilot / home latitude
   * @param {number} criteria.homeLon Drone pilot / home longitude
   * @param {number} [criteria.radiusMeters=4828.03] Proximity radius in meters (default 3 statute miles)
   * @param {number} [criteria.maxCeilingFeet=2500] Maximum warning ceiling in feet AGL/MSL (default 2500 ft)
   * @param {number} [criteria.warningMinutes=2.0] Lookahead time in minutes for predictive cone (default 2.0 min)
   * @param {number} [criteria.coneDeviationDeg=15] Angular half-spread for trajectory cone in degrees (default 15 deg)
   * @param {boolean} [criteria.includeSafe=true] Whether to include safe aircraft in the result list
   * @returns {object} Filtered results with vector calculations and breach status
   */
  getAirspaceBounds(criteria = {}) {
    const homeLat = typeof criteria.homeLat === 'number' ? criteria.homeLat : 0;
    const homeLon = typeof criteria.homeLon === 'number' ? criteria.homeLon : 0;
    const radiusMeters = typeof criteria.radiusMeters === 'number' && criteria.radiusMeters > 0 
      ? criteria.radiusMeters 
      : (3.0 * METERS_PER_STATUTE_MILE);
    const maxCeilingFeet = typeof criteria.maxCeilingFeet === 'number' && criteria.maxCeilingFeet > 0 
      ? criteria.maxCeilingFeet 
      : 2500;
    const warningMinutes = typeof criteria.warningMinutes === 'number' && criteria.warningMinutes > 0
      ? criteria.warningMinutes
      : 2.0;
    const coneDeviationDeg = typeof criteria.coneDeviationDeg === 'number' && criteria.coneDeviationDeg >= 0
      ? criteria.coneDeviationDeg
      : 15;
    const suppressAirportLanding = criteria.suppressAirportLanding !== false;
    const airportRadiusNm = typeof criteria.airportRadiusNm === 'number' && criteria.airportRadiusNm > 0
      ? criteria.airportRadiusNm
      : 4.0;
    const highAltitudeThresholdFt = typeof criteria.highAltitudeThresholdFt === 'number' && criteria.highAltitudeThresholdFt > 0
      ? criteria.highAltitudeThresholdFt
      : 10000;
    const suppressHighAltitudeCones = criteria.suppressHighAltitudeCones !== false;
    const suppressDepartingAircraft = criteria.suppressDepartingAircraft !== false;
    const airports = Array.isArray(criteria.airports) 
      ? criteria.airports 
      : (this.airports ? Array.from(this.airports.values()) : []);
    const includeSafe = criteria.includeSafe !== false;

    const hasValidHome = (homeLat !== 0 || homeLon !== 0) && Math.abs(homeLat) <= 90 && Math.abs(homeLon) <= 180;
    const now = Date.now();

    const activeList = [];
    let breachedCount = 0;
    let approachingCount = 0;
    let withinRadiusCount = 0;

    for (const [hex, ac] of this.aircraft.entries()) {
      // Discard stale records
      if (now - ac.lastSeen > this.getStaleTimeoutFor(ac)) continue;

      let distanceMeters = null;
      let distanceMiles = null;
      let distanceNm = null;
      let bearingDeg = null;
      let bearingCardinal = null;
      let isWithinRadius = false;
      let isBreached = false;
      let isConeWarning = false;
      let breachReason = 'safe';
      let etaSeconds = null;
      let entryDistanceMeters = null;
      let closingSpeedKts = null;
      let coneLengthMeters = 0;
      let offBoresightDeg = null;
      let isLanding = false;
      let landingAirport = null;
      let isDeparting = false;
      let departingSuppressed = false;
      let isManeuvering = false;
      let headingChangeDeg = 0;
      let isDescending = false;
      let descentSeverity = null;
      let verticalRateFpm = null;
      let coneSuppressed = false;
      let projectedAltitude = null;

      const vRate = typeof ac.verticalRate === 'number' && !isNaN(ac.verticalRate) ? ac.verticalRate : 0;
      verticalRateFpm = Math.round(vRate);
      if (vRate <= -200) {
        isDescending = true;
        if (vRate < -1200) descentSeverity = 'severe';
        else if (vRate < -500) descentSeverity = 'moderate';
        else descentSeverity = 'mild';
      }

      if (hasValidHome && ac.latitude !== null && ac.longitude !== null) {
        distanceMeters = Math.round(calculateHaversineDistance(homeLat, homeLon, ac.latitude, ac.longitude));
        distanceMiles = parseFloat((distanceMeters / METERS_PER_STATUTE_MILE).toFixed(2));
        distanceNm = parseFloat((distanceMeters / METERS_PER_NAUTICAL_MILE).toFixed(2));
        bearingDeg = calculateBearing(homeLat, homeLon, ac.latitude, ac.longitude);
        bearingCardinal = degreesToCardinal(bearingDeg);

        if (distanceMeters <= radiusMeters) {
          isWithinRadius = true;
          withinRadiusCount++;

          const depEval = evaluateDepartingSuppression(ac, homeLat, homeLon, {
            suppressDepartingAircraft,
            coneDeviationDeg,
            nowMs: now
          });
          offBoresightDeg = depEval.offBoresightDeg;
          isDeparting = depEval.isDeparting;
          isManeuvering = depEval.isManeuvering;
          headingChangeDeg = depEval.headingChangeDeg;

          const alt = ac.altitude !== null ? ac.altitude : (ac.altitudeGeometric !== null ? ac.altitudeGeometric : null);
          if (alt !== null && alt <= maxCeilingFeet) {
            if (depEval.suppressAlert) {
              isBreached = false;
              departingSuppressed = true;
              coneSuppressed = true;
              breachReason = depEval.suppressReason || 'departing_fixed_wing';
            } else {
              isBreached = true;
              breachedCount++;
              breachReason = 'proximity_and_altitude';
            }
          } else if (alt === null) {
            if (depEval.suppressAlert) {
              isBreached = false;
              departingSuppressed = true;
              coneSuppressed = true;
              breachReason = depEval.suppressReason || 'departing_fixed_wing';
            } else {
              // Altitude unknown but in proximity
              isBreached = true;
              breachedCount++;
              breachReason = 'proximity_unknown_altitude';
            }
          } else {
            breachReason = 'proximity_above_ceiling';
          }
        } else {
          // Outside proximity radius: evaluate forward predictive trajectory cone
          const coneEval = evaluatePredictiveCone(
            ac,
            homeLat,
            homeLon,
            distanceMeters,
            radiusMeters,
            maxCeilingFeet,
            warningMinutes,
            coneDeviationDeg,
            { airports, suppressAirportLanding, airportRadiusNm, highAltitudeThresholdFt, suppressHighAltitudeCones }
          );
          coneLengthMeters = coneEval.coneLengthMeters;
          offBoresightDeg = coneEval.offBoresightDeg;
          isLanding = coneEval.isLanding;
          landingAirport = coneEval.landingAirport;
          coneSuppressed = coneEval.coneSuppressed;
          projectedAltitude = coneEval.projectedAltitude;

          if (coneEval.isConeWarning) {
            isConeWarning = true;
            approachingCount++;
            breachReason = 'predictive_cone_approaching';
            etaSeconds = coneEval.etaSeconds;
            entryDistanceMeters = coneEval.entryDistanceMeters;
            closingSpeedKts = coneEval.closingSpeedKts;
          }
        }
      }

      if (isBreached || isConeWarning || includeSafe) {
        activeList.push({
          hex: ac.hex,
          callsign: ac.callsign || `HEX:${ac.hex}`,
          aircraftType: ac.aircraftType || null,
          registration: ac.registration || null,
          category: ac.category || null,
          latitude: ac.latitude,
          longitude: ac.longitude,
          altitude: ac.altitude,
          altitudeGeometric: ac.altitudeGeometric,
          speed: ac.speed,
          track: ac.track,
          verticalRate: ac.verticalRate,
          squawk: ac.squawk,
          isOnGround: ac.isOnGround,
          firstSeen: ac.firstSeen,
          lastSeen: ac.lastSeen,
          lastLocalSeen: ac.lastLocalSeen || null,
          positionSource: ac.positionSource || null,
          ageSeconds: Math.round((now - ac.lastSeen) / 1000),
          packetCount: ac.packetCount,
          dataSource: ac.dataSource,
          source: ac.dataSource || 'local',
          hasPosition: (ac.latitude !== null && ac.longitude !== null),
          distanceMeters,
          distanceMiles,
          distanceNm,
          bearingDeg,
          bearingCardinal,
          isWithinRadius,
          isBreached,
          isConeWarning,
          isLanding,
          landingAirport,
          isDeparting,
          departingSuppressed,
          isManeuvering,
          headingChangeDeg,
          coneSuppressed,
          projectedAltitude,
          etaSeconds,
          entryDistanceMeters,
          closingSpeedKts,
          coneLengthMeters,
          offBoresightDeg,
          isDescending,
          descentSeverity,
          verticalRateFpm,
          isHighAltitude: Boolean(ac.isHighAltitude || (ac.altitude !== null && ac.altitude >= highAltitudeThresholdFt)),
          breachReason,
          status: isBreached ? 'breached' : (isConeWarning ? 'approaching' : (isLanding ? 'landing' : (departingSuppressed ? 'departing' : 'safe'))),
          history: Array.isArray(ac.history) ? ac.history : []
        });
      }
    }

    // Sort: Breached aircraft first, then approaching cone warnings (by shortest ETA), then position-having, then closest distance
    activeList.sort((a, b) => {
      if (a.isBreached && !b.isBreached) return -1;
      if (!a.isBreached && b.isBreached) return 1;
      if (a.isConeWarning && !b.isConeWarning) return -1;
      if (!a.isConeWarning && b.isConeWarning) return 1;
      if (a.isConeWarning && b.isConeWarning) {
        const etaA = a.etaSeconds !== null ? a.etaSeconds : Infinity;
        const etaB = b.etaSeconds !== null ? b.etaSeconds : Infinity;
        if (etaA !== etaB) return etaA - etaB;
      }
      if (a.hasPosition && !b.hasPosition) return -1;
      if (!a.hasPosition && b.hasPosition) return 1;
      const distA = a.distanceMeters !== null ? a.distanceMeters : Infinity;
      const distB = b.distanceMeters !== null ? b.distanceMeters : Infinity;
      return distA - distB;
    });

    return {
      success: true,
      timestamp: now,
      reference: {
        homeLat,
        homeLon,
        radiusMeters,
        radiusMiles: parseFloat((radiusMeters / METERS_PER_STATUTE_MILE).toFixed(2)),
        maxCeilingFeet,
        warningMinutes,
        coneDeviationDeg
      },
      summary: {
        totalTracked: this.aircraft.size,
        activeAircraft: activeList.length,
        withPosition: activeList.filter(a => a.hasPosition).length,
        positionPending: activeList.filter(a => !a.hasPosition).length,
        withinRadius: withinRadiusCount,
        breachedCount,
        approachingCount,
        hasBreach: breachedCount > 0,
        hasApproaching: approachingCount > 0
      },
      aircraft: activeList
    };
  }

  /**
   * Injects a synthetic aircraft record for testing or simulation.
   * @param {object} ac 
   * @returns {object}
   */
  injectSimulatedAircraft(ac = {}) {
    const hex = (ac.hex || 'A99999').toUpperCase();
    const now = Date.now();
    const simLat = ac.latitude !== undefined ? ac.latitude : (ac.lat !== undefined ? ac.lat : 41.3250);
    const simLon = ac.longitude !== undefined ? ac.longitude : (ac.lon !== undefined ? ac.lon : -88.9900);
    const simAlt = ac.altitude !== undefined ? ac.altitude : (ac.alt !== undefined ? ac.alt : 1800);
    const simTrack = ac.track !== undefined ? ac.track : (ac.heading !== undefined ? ac.heading : 90);
    const backBearing = (simTrack + 180) % 360;
    const pt1 = calculateDestinationPoint(simLat, simLon, backBearing, 1800);
    const pt2 = calculateDestinationPoint(simLat, simLon, backBearing, 900);
    const record = {
      hex,
      callsign: ac.callsign || 'SIM101',
      aircraftType: ac.aircraftType || ac.t || (ac.type === 'helicopter' ? 'B407' : ac.type === 'jet' ? 'B738' : (ac.type || 'C172')),
      type: ac.type || ac.t || ac.aircraftType || (ac.type === 'helicopter' ? 'B407' : ac.type === 'jet' ? 'B738' : 'C172'),
      category: ac.category || (ac.type === 'helicopter' ? 'A7' : ac.type === 'jet' ? 'A3' : 'A1'),
      latitude: simLat,
      longitude: simLon,
      altitude: simAlt,
      altitudeGeometric: ac.altitudeGeometric || simAlt,
      speed: ac.speed !== undefined ? ac.speed : 135,
      track: simTrack,
      verticalRate: ac.verticalRate !== undefined ? ac.verticalRate : (ac.vrate !== undefined ? ac.vrate : 0),
      squawk: ac.squawk || '1200',
      isOnGround: !!ac.isOnGround,
      firstSeen: now,
      lastSeen: now,
      packetCount: 1,
      dataSource: 'simulated',
      headingChangeDeg: typeof ac.headingChangeDeg === 'number' ? ac.headingChangeDeg : undefined,
      trackHistory: Array.isArray(ac.trackHistory) ? [...ac.trackHistory] : [{ track: simTrack, time: now }],
      history: Array.isArray(ac.history) ? [...ac.history] : [
        [pt1.lat, pt1.lon, simAlt, now - 30000],
        [pt2.lat, pt2.lon, simAlt, now - 15000],
        [simLat, simLon, simAlt, now]
      ]
    };

    this.aircraft.set(hex, record);
    this.totalPackets++;
    this.lastPacketTimestamp = now;
    this.scheduleBroadcast(true);
    return record;
  }

  /**
   * Prunes aircraft not updated within staleTimeoutMs.
   */
  /**
   * Records a recent ground-track sample for heading-change / maneuver detection (Issue #381).
   * Keeps up to 30 samples within a 30-second sliding window.
   * @param {object} record
   * @param {number} trackDeg
   * @param {number} [now=Date.now()]
   */
  recordTrackSample(record, trackDeg, now = Date.now()) {
    if (!record || typeof trackDeg !== 'number' || isNaN(trackDeg)) return;
    if (!Array.isArray(record.trackHistory)) record.trackHistory = [];
    record.trackHistory.push({ track: trackDeg, time: now });
    const cutoff = now - 30000;
    while (record.trackHistory.length > 30 || (record.trackHistory.length > 2 && record.trackHistory[0].time < cutoff)) {
      record.trackHistory.shift();
    }
  }

  /**
   * Returns the stale timeout for a record: cloud-feed records get a longer grace
   * period than local receiver / simulated records (Issue #291).
   * @param {object} ac
   * @returns {number}
   */
  getStaleTimeoutFor(ac) {
    if (!ac) return this.staleTimeoutMs;
    const isExternal = ac.dataSource && !LOCAL_ADSB_SOURCES.includes(ac.dataSource) && ac.dataSource !== 'simulated';
    const localSeen = ac.lastLocalSeen || 0;
    const isLocallyHeard = localSeen > 0 && localSeen >= (ac.lastSeen || 0);
    return (isExternal && !isLocallyHeard) ? this.externalStaleTimeoutMs : this.staleTimeoutMs;
  }

  pruneStaleAircraft() {
    const now = Date.now();
    let pruned = 0;
    for (const [hex, ac] of this.aircraft.entries()) {
      if (now - ac.lastSeen > this.getStaleTimeoutFor(ac)) {
        this.aircraft.delete(hex);
        pruned++;
      }
    }
    if (pruned > 0) {
      this.scheduleBroadcast(true);
    }
    return pruned;
  }

  /**
   * Clear all tracked aircraft.
   */
  clear() {
    const count = this.aircraft.size;
    this.aircraft.clear();
    if (count > 0) {
      this.scheduleBroadcast(true);
    }
  }

  /**
   * Scans system USB peripherals for RTL-SDR dongle presence and driver health.
   * Caches results for 10 seconds to eliminate repeated CLI overhead.
   * @returns {{ detected: boolean, driverStatus: string, deviceName: string|null, details: string }}
   */
  detectHardware() {
    const now = Date.now();
    if (this.cachedHardware && (now - this.cachedHardwareTime < 10000)) {
      return this.cachedHardware;
    }

    const { getCompanionDriver } = require('./drivers');
    const result = getCompanionDriver().checkRtlSdrHardware();

    this.cachedHardware = result;
    this.cachedHardwareTime = now;
    return result;
  }

  /**
   * Returns current hardware and receiver daemon status.
   */
  /**
   * Dynamically updates the target ADS-B / dump1090 TCP server host and port.
   * Closes any existing socket connection and immediately attempts to connect to the new server.
   * @param {object} config
   * @param {string} [config.tcpHost]
   * @param {number|string} [config.tcpPort]
   */
  updateServerConfig(config = {}) {
    if (config.tcpHost && typeof config.tcpHost === 'string') {
      const trimmedHost = config.tcpHost.trim();
      if (trimmedHost) {
        this.tcpHost = trimmedHost;
      }
    }
    if (config.tcpPort !== undefined && config.tcpPort !== null) {
      const portNum = parseInt(config.tcpPort, 10);
      if (!isNaN(portNum) && portNum > 0 && portNum <= 65535) {
        this.tcpPort = portNum;
      }
    }

    this.lastWaitingLog = 0;
    this._connectGen = (this._connectGen || 0) + 1;

    if (this.socket) {
      const oldSocket = this.socket;
      this.socket = null;
      try { oldSocket.destroy(); } catch (e) {}
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.connected = false;
    this.connecting = false;

    this.log('[ADS-B TRACKER]', `Target server updated to ${this.tcpHost}:${this.tcpPort}. Reconnecting...`);
    this.connectTcp();
    return { success: true, tcpHost: this.tcpHost, tcpPort: this.tcpPort };
  }

  /**
   * Scans the local network via Bonjour for active dump1090 / SBS servers.
   * If autoConnect is true and an SBS server is discovered, switches connection to that server.
   */
  async discoverBonjourServers(options = {}) {
    try {
      const { MdnsService } = require('./mdns_service.js');
      const servers = await MdnsService.discoverAdsb({ timeoutMs: options.timeoutMs || 1500 });
      if (options.autoConnect && servers.length > 0 && !this.connected) {
        const best = servers[0];
        const targetHost = best.address || best.host;
        const targetPort = best.port || 30003;
        this.updateServerConfig({ tcpHost: targetHost, tcpPort: targetPort });
      }
      return servers;
    } catch (err) {
      return [];
    }
  }

  getStatus() {
    const hw = this.detectHardware();
    const isRemoteServer = (this.tcpHost !== '127.0.0.1' && this.tcpHost !== 'localhost');
    return {
      connected: this.connected,
      connecting: this.connecting,
      driverType: this.driverType,
      tcpHost: this.tcpHost,
      tcpPort: this.tcpPort,
      resolvedHost: this._resolvedIpCache?.[this.tcpHost] || this.tcpHost,
      isRemoteServer,
      totalPackets: this.totalPackets,
      lastPacketTimestamp: this.lastPacketTimestamp,
      activeAircraftCount: this.aircraft.size,
      hardware: hw
    };
  }

  getSnapshot() {
    return {
      ...this.getStatus(),
      aircraft: Array.from(this.aircraft.values())
    };
  }

  /**
   * Resolves target hostname to IPv4 address with automatic mDNS / Bonjour fallback
   * for .local addresses on Windows / Node.js environments.
   * @param {string} host Hostname or IP to resolve
   * @returns {Promise<string>} Resolved IPv4 address or original host
   */
  async resolveTargetHost(host) {
    if (!host || host === '127.0.0.1' || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) {
      return host;
    }
    if (this._resolvedIpCache && this._resolvedIpCache[host]) {
      return this._resolvedIpCache[host];
    }
    // Attempt standard OS DNS lookup first
    try {
      const res = await new Promise((resolve, reject) => {
        dns.lookup(host, (err, address) => {
          if (err) reject(err);
          else resolve(address);
        });
      });
      if (res) return res;
    } catch (_) {}

    // Fallback: if .local hostname or standard DNS failed, query mDNS Bonjour
    if (host.toLowerCase().endsWith('.local') || host.toLowerCase().includes('.local')) {
      try {
        const { MdnsService } = require('./mdns_service.js');
        const servers = await MdnsService.discoverAdsb({ timeoutMs: 1500 });
        const cleanTarget = host.toLowerCase().replace(/\.local$/, '');
        const matched = servers.find(s =>
          (s.host && s.host.toLowerCase() === host.toLowerCase()) ||
          (s.name && s.name.toLowerCase().includes(cleanTarget)) ||
          (s.host && s.host.toLowerCase().includes(cleanTarget))
        );
        if (matched && matched.address) {
          if (!this._resolvedIpCache) this._resolvedIpCache = {};
          this._resolvedIpCache[host] = matched.address;
          this.log('[ADS-B TRACKER]', `Resolved mDNS hostname ${host} -> ${matched.address}`);
          return matched.address;
        }
      } catch (_) {}
    }
    return host;
  }

  /**
   * Connects to dump1090 TCP stream on port 30003.
   */
  async connectTcp() {
    if (this.connected || this.connecting) return;
    this.connecting = true;
    const connectGen = ++this._connectGen;

    try {
      const targetHost = await this.resolveTargetHost(this.tcpHost);
      // Abandon if updateServerConfig() or destroy() superseded this attempt while resolving
      if (connectGen !== this._connectGen) return;

      const sock = new net.Socket();
      this.socket = sock;
      if (sock.unref) sock.unref();
      sock.setTimeout(2500);
      let buffer = '';

      sock.on('timeout', () => {
        if (this.socket !== sock) return;
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        this.socket = null;
        try { sock.destroy(); } catch (e) {}
        if (wasConnected) {
          this.log('[ADS-B TRACKER]', `Connection timeout to dump1090 on ${this.tcpHost}:${this.tcpPort}. Reconnecting...`);
        }
      });

      sock.connect(this.tcpPort, targetHost, () => {
        if (this.socket !== sock || connectGen !== this._connectGen) {
          try { sock.destroy(); } catch (e) {}
          return;
        }
        sock.setTimeout(0);
        if (sock.unref) sock.unref();
        this.connected = true;
        this.connecting = false;
        this.driverType = 'dump1090-tcp';
        const hostDisplay = (targetHost !== this.tcpHost) ? `${this.tcpHost} (${targetHost})` : this.tcpHost;
        this.log('[ADS-B TRACKER]', `Connected to dump1090 daemon on ${hostDisplay}:${this.tcpPort} - streaming Mode S frames`);
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        this.emit('connected', { tcpHost: this.tcpHost, tcpPort: this.tcpPort, resolvedHost: targetHost });
      });

      sock.on('data', (chunk) => {
        if (this.socket !== sock) return;
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop(); // Keep incomplete tail
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          if (trimmed.startsWith('*') || trimmed.startsWith('@')) {
            this.parseAvrMessage(trimmed);
          } else if (trimmed.startsWith('MSG')) {
            this.parseSbsMessage(trimmed);
          } else if (/^[0-9A-Fa-f]{14};?$|^[0-9A-Fa-f]{28};?$/.test(trimmed)) {
            this.parseAvrMessage(trimmed);
          } else {
            this.parseSbsMessage(trimmed);
          }
        }
      });

      sock.on('error', () => {
        if (this.socket !== sock) return;
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        if (this._resolvedIpCache && this._resolvedIpCache[this.tcpHost]) {
          delete this._resolvedIpCache[this.tcpHost];
        }
        const now = Date.now();
        if (wasConnected) {
          this.log('[ADS-B TRACKER]', `Lost connection to dump1090 on ${this.tcpHost}:${this.tcpPort}. Reconnecting...`);
        } else if (!this.lastWaitingLog || now - this.lastWaitingLog > 60000) {
          this.lastWaitingLog = now;
          this.log('[ADS-B TRACKER]', `Waiting for dump1090 daemon on ${this.tcpHost}:${this.tcpPort} (Ensure dump1090 is running with --net)...`);
        }
      });

      sock.on('close', () => {
        if (this.socket !== sock) return;
        const wasConnected = this.connected;
        this.connected = false;
        this.connecting = false;
        this.socket = null;
        if (wasConnected) {
          this.emit('disconnected', { tcpHost: this.tcpHost, tcpPort: this.tcpPort });
        }
        this.scheduleReconnect();
      });
    } catch (e) {
      if (connectGen !== this._connectGen) return;
      this.connected = false;
      this.connecting = false;
      this.scheduleReconnect();
    }
  }

  /**
   * Cancels any pending reconnect backoff timer and immediately attempts to connect
   * if not already connected or connecting (e.g., when a local ADS-B daemon signals ready).
   */
  reconnectNow() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.connected && !this.connecting) {
      this.connectTcp();
    }
  }

  scheduleReconnect() {
    if (this.reconnectTimer) return;
    const isLocal = this.tcpHost === '127.0.0.1' || this.tcpHost === 'localhost' || this.tcpHost === '::1';
    const delayMs = isLocal ? 2000 : 10000;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectTcp();
    }, delayMs);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref();
  }

  /**
   * Shuts down any active socket or timer.
   */
  destroy() {
    this._connectGen = (this._connectGen || 0) + 1;
    if (this.broadcastTimer) {
      clearTimeout(this.broadcastTimer);
      this.broadcastTimer = null;
    }
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.socket) {
      const oldSocket = this.socket;
      this.socket = null;
      try { oldSocket.destroy(); } catch (e) {}
    }
    if (this.dumpProcess) {
      try { this.dumpProcess.kill(); } catch (e) {}
      this.dumpProcess = null;
    }
    this.connected = false;
    this.connecting = false;
  }
}

let defaultSimTracker = null;

function injectSimulatedAircraft(ac) {
  if (!defaultSimTracker) defaultSimTracker = new AdsbAirspaceTracker();
  return defaultSimTracker.injectSimulatedAircraft(ac);
}

function getTrackedAircraft() {
  if (!defaultSimTracker) defaultSimTracker = new AdsbAirspaceTracker();
  return defaultSimTracker.getSnapshot().aircraft;
}

module.exports = {
  AdsbAirspaceTracker,
  injectSimulatedAircraft,
  getTrackedAircraft,
  calculateHaversineDistance,
  calculateBearing,
  degreesToCardinal,
  calculateDestinationPoint,
  shortestAngularDifference,
  classifyAircraftType,
  computeHeadingChangeDeg,
  evaluateDepartingSuppression,
  evaluatePredictiveCone,
  checkAirportAirspace,
  EARTH_RADIUS_METERS,
  METERS_PER_STATUTE_MILE,
  METERS_PER_NAUTICAL_MILE,
  LOCAL_ADSB_SOURCES
};
