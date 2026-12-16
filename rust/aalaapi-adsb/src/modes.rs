//! Mode-S / ADS-B (1090 MHz) Protocol Decoder, CRC-24 Error Correction,
//! CPR Position Solver, Aircraft State Table, and SBS-1 BaseStation Formatter.

use serde::Serialize;
use std::collections::HashMap;
use std::f64::consts::PI;
use std::time::{Duration, Instant};

const MODES_GENERATOR_POLY: u32 = 0xFF_F409;
const AIS_CHARSET: &[u8] = b"#ABCDEFGHIJKLMNOPQRSTUVWXYZ##### ###############0123456789######";

/// Compute the 24-bit Mode-S CRC over `msg` (7 bytes for 56-bit, 14 bytes for 112-bit).
pub fn modes_crc(msg: &[u8]) -> u32 {
    let mut rem: u32 = 0;
    for &byte in msg {
        rem ^= (byte as u32) << 16;
        for _ in 0..8 {
            if (rem & 0x80_0000) != 0 {
                rem = ((rem << 1) ^ MODES_GENERATOR_POLY) & 0xFF_FFFF;
            } else {
                rem = (rem << 1) & 0xFF_FFFF;
            }
        }
    }
    rem
}

/// Attempt 1-bit error correction on a 56-bit (7-byte) or 112-bit (14-byte) Mode-S frame.
/// Returns `Some((corrected_frame, bits_fixed))` if CRC is 0 or fixable with 1 bit flip.
pub fn verify_and_fix_crc(msg: &[u8]) -> Option<(Vec<u8>, u8)> {
    if msg.len() != 7 && msg.len() != 14 {
        return None;
    }
    let df = (msg[0] >> 3) & 0x1F;
    // Only DF11, DF17, DF18 have a plain 0-remainder CRC-24 (DF4/5/20/21 XOR ICAO into CRC)
    if df != 11 && df != 17 && df != 18 {
        return Some((msg.to_vec(), 0));
    }

    let syndrome = modes_crc(msg);
    if syndrome == 0 {
        return Some((msg.to_vec(), 0));
    }

    // Try 1-bit flip across all bits for DF17/DF18 (112-bit)
    if msg.len() == 14 {
        let mut candidate = msg.to_vec();
        for bit_idx in 0..112 {
            let byte_idx = bit_idx / 8;
            let mask = 0x80u8 >> (bit_idx % 8);
            candidate[byte_idx] ^= mask;
            if modes_crc(&candidate) == 0 {
                return Some((candidate, 1));
            }
            candidate[byte_idx] ^= mask;
        }
    }
    None
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DecodedFrame {
    pub raw_hex: String,
    pub df: u8,
    pub icao: String,
    pub tc: Option<u8>,
    pub callsign: Option<String>,
    pub category: Option<String>,
    pub altitude_ft: Option<i32>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub groundspeed_kts: Option<f64>,
    pub track_deg: Option<f64>,
    pub vertical_rate_fpm: Option<i32>,
    pub squawk: Option<String>,
    pub cpr_odd: Option<bool>,
    pub cpr_lat: Option<u32>,
    pub cpr_lon: Option<u32>,
    pub on_ground: Option<bool>,
    pub bits_corrected: u8,
}

#[derive(Debug, Clone)]
struct CprFrame {
    cpr_lat: u32,
    cpr_lon: u32,
    timestamp: Instant,
}

#[derive(Debug, Clone)]
pub struct AircraftState {
    pub callsign: Option<String>,
    pub category: Option<String>,
    pub altitude_ft: Option<i32>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub groundspeed_kts: Option<f64>,
    pub track_deg: Option<f64>,
    pub vertical_rate_fpm: Option<i32>,
    pub squawk: Option<String>,
    pub on_ground: bool,
    pub messages: u64,
    pub last_seen: Instant,
    even_cpr: Option<CprFrame>,
    odd_cpr: Option<CprFrame>,
}

/// Number of longitude zones NL(lat) per ICAO Annex 10 Vol IV CPR specification.
fn cpr_nl(lat: f64) -> f64 {
    let alat = lat.abs();
    if alat >= 87.0 {
        return 1.0;
    }
    let nz = 15.0_f64;
    let a = 1.0 - (PI / (2.0 * nz)).cos();
    let b = (PI / 180.0 * alat).cos().powi(2);
    let inner = 1.0 - a / b;
    if inner <= -1.0 {
        return 1.0;
    }
    (2.0 * PI / inner.acos()).floor().max(1.0)
}

fn cpr_mod(a: f64, b: f64) -> f64 {
    let r = a % b;
    if r < 0.0 {
        r + b
    } else {
        r
    }
}

/// Global CPR decoding from an even + odd frame pair.
pub fn decode_cpr_global(
    even_lat: u32,
    even_lon: u32,
    odd_lat: u32,
    odd_lon: u32,
    use_odd: bool,
) -> Option<(f64, f64)> {
    const D_LAT_EVEN: f64 = 360.0 / 60.0;
    const D_LAT_ODD: f64 = 360.0 / 59.0;
    const CPR_MAX: f64 = 131_072.0; // 2^17

    let lat_cpr_e = (even_lat as f64) / CPR_MAX;
    let lon_cpr_e = (even_lon as f64) / CPR_MAX;
    let lat_cpr_o = (odd_lat as f64) / CPR_MAX;
    let lon_cpr_o = (odd_lon as f64) / CPR_MAX;

    let j = (59.0 * lat_cpr_e - 60.0 * lat_cpr_o + 0.5).floor();
    let mut rlat_e = D_LAT_EVEN * (cpr_mod(j, 60.0) + lat_cpr_e);
    let mut rlat_o = D_LAT_ODD * (cpr_mod(j, 59.0) + lat_cpr_o);
    if rlat_e >= 270.0 {
        rlat_e -= 360.0;
    }
    if rlat_o >= 270.0 {
        rlat_o -= 360.0;
    }

    if !(-90.0..=90.0).contains(&rlat_e) || !(-90.0..=90.0).contains(&rlat_o) {
        return None;
    }

    // Both frames must fall in the same longitude zone
    if (cpr_nl(rlat_e) - cpr_nl(rlat_o)).abs() > f64::EPSILON {
        return None;
    }

    let (lat, lon) = if use_odd {
        let nl = cpr_nl(rlat_o);
        let ni = (nl - 1.0).max(1.0);
        let dlon = 360.0 / ni;
        let m = (lon_cpr_e * (nl - 1.0) - lon_cpr_o * nl + 0.5).floor();
        let mut rlon = dlon * (cpr_mod(m, ni) + lon_cpr_o);
        if rlon > 180.0 {
            rlon -= 360.0;
        }
        (rlat_o, rlon)
    } else {
        let nl = cpr_nl(rlat_e);
        let ni = nl.max(1.0);
        let dlon = 360.0 / ni;
        let m = (lon_cpr_e * (nl - 1.0) - lon_cpr_o * nl + 0.5).floor();
        let mut rlon = dlon * (cpr_mod(m, ni) + lon_cpr_e);
        if rlon > 180.0 {
            rlon -= 360.0;
        }
        (rlat_e, rlon)
    };

    if (-90.0..=90.0).contains(&lat) && (-180.0..=180.0).contains(&lon) {
        Some((
            (lat * 100_000.0).round() / 100_000.0,
            (lon * 100_000.0).round() / 100_000.0,
        ))
    } else {
        None
    }
}

/// Local CPR decoding using a single frame and a known reference lat/lon (within ~180 NM).
pub fn decode_cpr_local(
    cpr_lat: u32,
    cpr_lon: u32,
    is_odd: bool,
    ref_lat: f64,
    ref_lon: f64,
) -> Option<(f64, f64)> {
    const CPR_MAX: f64 = 131_072.0;
    let dlat = if is_odd { 360.0 / 59.0 } else { 360.0 / 60.0 };
    let lat_cpr = (cpr_lat as f64) / CPR_MAX;
    let lon_cpr = (cpr_lon as f64) / CPR_MAX;

    let j = (ref_lat / dlat).floor() + (0.5 + cpr_mod(ref_lat, dlat) / dlat - lat_cpr).floor();
    let lat = dlat * (j + lat_cpr);
    if !(-90.0..=90.0).contains(&lat) {
        return None;
    }

    let nl = cpr_nl(lat);
    let ni = (if is_odd { nl - 1.0 } else { nl }).max(1.0);
    let dlon = 360.0 / ni;
    let m = (ref_lon / dlon).floor() + (0.5 + cpr_mod(ref_lon, dlon) / dlon - lon_cpr).floor();
    let mut lon = dlon * (m + lon_cpr);
    if lon > 180.0 {
        lon -= 360.0;
    } else if lon < -180.0 {
        lon += 360.0;
    }

    if (-180.0..=180.0).contains(&lon) {
        Some((
            (lat * 100_000.0).round() / 100_000.0,
            (lon * 100_000.0).round() / 100_000.0,
        ))
    } else {
        None
    }
}

fn decode_ac12_altitude(me: &[u8]) -> Option<i32> {
    // 12-bit altitude in ME bits 9..20: me[1] (8 bits) + me[2] upper 4 bits
    let raw12 = ((me[1] as u16) << 4) | ((me[2] as u16) >> 4);
    if raw12 == 0 {
        return None;
    }
    let q_bit = (raw12 & 0x0010) != 0;
    if q_bit {
        // Remove Q-bit (bit 4) to obtain 11-bit value in 25 ft increments
        let n = ((raw12 & 0x0FE0) >> 1) | (raw12 & 0x000F);
        Some((n as i32) * 25 - 1000)
    } else {
        None
    }
}

fn decode_ac13_altitude(msg: &[u8]) -> Option<i32> {
    // 13-bit altitude in DF4/DF20: bits 20..32 (msg[2] lower 5 bits + msg[3] 8 bits)
    let raw13 = (((msg[2] & 0x1F) as u16) << 8) | (msg[3] as u16);
    if raw13 == 0 {
        return None;
    }
    let m_bit = (raw13 & 0x0040) != 0;
    let q_bit = (raw13 & 0x0010) != 0;
    if !m_bit && q_bit {
        let n = ((raw13 & 0x1F80) >> 2) | ((raw13 & 0x0020) >> 1) | (raw13 & 0x000F);
        Some((n as i32) * 25 - 1000)
    } else {
        None
    }
}

fn decode_squawk(msg: &[u8]) -> String {
    let a = (((msg[3] & 0x80) >> 5) | ((msg[2] & 0x02) << 0) | ((msg[2] & 0x08) >> 3)) & 0x07;
    let b = (((msg[3] & 0x02) << 1) | ((msg[3] & 0x08) >> 2) | ((msg[3] & 0x20) >> 5)) & 0x07;
    let c = (((msg[2] & 0x01) << 2) | ((msg[2] & 0x04) >> 1) | ((msg[2] & 0x10) >> 4)) & 0x07;
    let d = (((msg[3] & 0x01) << 2) | ((msg[3] & 0x04) >> 1) | ((msg[3] & 0x10) >> 4)) & 0x07;
    format!("{a}{b}{c}{d}")
}

fn decode_callsign(me: &[u8]) -> String {
    let chars_idx = [
        (me[1] >> 2) & 0x3F,
        ((me[1] & 0x03) << 4) | ((me[2] >> 4) & 0x0F),
        ((me[2] & 0x0F) << 2) | ((me[3] >> 6) & 0x03),
        me[3] & 0x3F,
        (me[4] >> 2) & 0x3F,
        ((me[4] & 0x03) << 4) | ((me[5] >> 4) & 0x0F),
        ((me[5] & 0x0F) << 2) | ((me[6] >> 6) & 0x03),
        me[6] & 0x3F,
    ];
    let mut s = String::with_capacity(8);
    for idx in chars_idx {
        let ch = AIS_CHARSET[idx as usize] as char;
        if ch != '#' {
            s.push(ch);
        }
    }
    s.trim().to_string()
}

/// Decode a raw Mode-S binary frame (7 or 14 bytes).
pub fn decode_frame(raw: &[u8]) -> Option<DecodedFrame> {
    let (msg, bits_corrected) = verify_and_fix_crc(raw)?;
    let df = (msg[0] >> 3) & 0x1F;
    let raw_hex = hex::encode_upper(&msg);

    // Extract ICAO address for DF11, DF17, DF18 directly from bytes 1..4
    let icao = match df {
        11 | 17 | 18 => format!("{:02X}{:02X}{:02X}", msg[1], msg[2], msg[3]),
        4 | 5 | 20 | 21 => {
            // For DF4/5/20/21, ICAO is XORed into the 24-bit CRC remainder
            let crc = modes_crc(&msg);
            format!("{crc:06X}")
        }
        _ => return None,
    };

    let mut frame = DecodedFrame {
        raw_hex,
        df,
        icao,
        tc: None,
        callsign: None,
        category: None,
        altitude_ft: None,
        latitude: None,
        longitude: None,
        groundspeed_kts: None,
        track_deg: None,
        vertical_rate_fpm: None,
        squawk: None,
        cpr_odd: None,
        cpr_lat: None,
        cpr_lon: None,
        on_ground: None,
        bits_corrected,
    };

    match df {
        4 | 20 => {
            frame.altitude_ft = decode_ac13_altitude(&msg);
        }
        5 | 21 => {
            frame.squawk = Some(decode_squawk(&msg));
        }
        17 | 18 if msg.len() == 14 => {
            let me = &msg[4..11];
            let tc = (me[0] >> 3) & 0x1F;
            let sub = me[0] & 0x07;
            frame.tc = Some(tc);

            match tc {
                1..=4 => {
                    let cat_letter = match tc {
                        4 => 'A',
                        3 => 'B',
                        2 => 'C',
                        1 => 'D',
                        _ => 'A',
                    };
                    frame.category = Some(format!("{cat_letter}{sub}"));
                    let cs = decode_callsign(me);
                    if !cs.is_empty() {
                        frame.callsign = Some(cs);
                    }
                }
                9..=18 | 20..=22 => {
                    frame.on_ground = Some(false);
                    frame.altitude_ft = decode_ac12_altitude(me);
                    let cpr_odd = ((me[2] >> 2) & 0x01) == 1;
                    let cpr_lat = (((me[2] & 0x03) as u32) << 15)
                        | ((me[3] as u32) << 7)
                        | ((me[4] as u32) >> 1);
                    let cpr_lon = (((me[4] & 0x01) as u32) << 16)
                        | ((me[5] as u32) << 8)
                        | (me[6] as u32);
                    frame.cpr_odd = Some(cpr_odd);
                    frame.cpr_lat = Some(cpr_lat);
                    frame.cpr_lon = Some(cpr_lon);
                }
                19 => {
                    // Airborne Velocity
                    let subtype = sub;
                    if subtype == 1 || subtype == 2 {
                        let ew_dir = (me[1] >> 2) & 0x01;
                        let ew_raw = (((me[1] & 0x03) as i32) << 8) | (me[2] as i32);
                        let ns_dir = (me[3] >> 7) & 0x01;
                        let ns_raw = (((me[3] & 0x7F) as i32) << 3) | (((me[4] >> 5) & 0x07) as i32);
                        if ew_raw > 0 && ns_raw > 0 {
                            let mult = if subtype == 2 { 4.0 } else { 1.0 };
                            let v_ew = (ew_raw - 1) as f64 * mult * if ew_dir == 1 { -1.0 } else { 1.0 };
                            let v_ns = (ns_raw - 1) as f64 * mult * if ns_dir == 1 { -1.0 } else { 1.0 };
                            let speed = (v_ew * v_ew + v_ns * v_ns).sqrt();
                            let mut track = v_ew.atan2(v_ns) * 180.0 / PI;
                            if track < 0.0 {
                                track += 360.0;
                            }
                            frame.groundspeed_kts = Some((speed * 10.0).round() / 10.0);
                            frame.track_deg = Some((track * 10.0).round() / 10.0);
                        }
                    } else if subtype == 3 || subtype == 4 {
                        let hdg_avail = (me[1] >> 2) & 0x01;
                        if hdg_avail == 1 {
                            let hdg_raw = (((me[1] & 0x03) as u16) << 8) | (me[2] as u16);
                            let hdg = (hdg_raw as f64) * 360.0 / 1024.0;
                            frame.track_deg = Some((hdg * 10.0).round() / 10.0);
                        }
                        let spd_raw = (((me[3] & 0x7F) as u16) << 3) | (((me[4] >> 5) & 0x07) as u16);
                        if spd_raw > 0 {
                            let mult = if subtype == 4 { 4.0 } else { 1.0 };
                            frame.groundspeed_kts = Some(((spd_raw - 1) as f64) * mult);
                        }
                    }

                    // Vertical Rate (bits 36..46)
                    let vr_sign = (me[4] >> 3) & 0x01;
                    let vr_raw = (((me[4] & 0x07) as i32) << 6) | (((me[5] >> 2) & 0x3F) as i32);
                    if vr_raw > 0 {
                        let vr = (vr_raw - 1) * 64 * if vr_sign == 1 { -1 } else { 1 };
                        frame.vertical_rate_fpm = Some(vr);
                    }
                }
                _ => {}
            }
        }
        11 => {}
        _ => {}
    }

    Some(frame)
}

/// Stateful aircraft tracker that pairs even/odd CPR frames and emits SBS-1 CSV lines.
pub struct AircraftTracker {
    pub aircraft: HashMap<String, AircraftState>,
    pub ref_lat: Option<f64>,
    pub ref_lon: Option<f64>,
}

impl AircraftTracker {
    pub fn new(ref_lat: Option<f64>, ref_lon: Option<f64>) -> Self {
        Self {
            aircraft: HashMap::new(),
            ref_lat,
            ref_lon,
        }
    }

    /// Process a decoded Mode-S frame, update aircraft state, and return an SBS-1 CSV line if applicable.
    pub fn update(&mut self, frame: &mut DecodedFrame) -> Option<String> {
        let now = Instant::now();
        let entry = self
            .aircraft
            .entry(frame.icao.clone())
            .or_insert_with(|| AircraftState {
                callsign: None,
                category: None,
                altitude_ft: None,
                latitude: None,
                longitude: None,
                groundspeed_kts: None,
                track_deg: None,
                vertical_rate_fpm: None,
                squawk: None,
                on_ground: false,
                messages: 0,
                last_seen: now,
                even_cpr: None,
                odd_cpr: None,
            });

        entry.messages += 1;
        entry.last_seen = now;

        if let Some(ref cs) = frame.callsign {
            entry.callsign = Some(cs.clone());
        }
        if let Some(ref cat) = frame.category {
            entry.category = Some(cat.clone());
        }
        if let Some(alt) = frame.altitude_ft {
            entry.altitude_ft = Some(alt);
        }
        if let Some(spd) = frame.groundspeed_kts {
            entry.groundspeed_kts = Some(spd);
        }
        if let Some(trk) = frame.track_deg {
            entry.track_deg = Some(trk);
        }
        if let Some(vr) = frame.vertical_rate_fpm {
            entry.vertical_rate_fpm = Some(vr);
        }
        if let Some(ref sq) = frame.squawk {
            entry.squawk = Some(sq.clone());
        }
        if let Some(gnd) = frame.on_ground {
            entry.on_ground = gnd;
        }

        // Solve CPR position (Global if even+odd within 10s, else Local using ref_lat/ref_lon)
        if let (Some(is_odd), Some(cpr_lat), Some(cpr_lon)) =
            (frame.cpr_odd, frame.cpr_lat, frame.cpr_lon)
        {
            let cpr_rec = CprFrame {
                cpr_lat,
                cpr_lon,
                timestamp: now,
            };
            if is_odd {
                entry.odd_cpr = Some(cpr_rec);
            } else {
                entry.even_cpr = Some(cpr_rec);
            }

            let mut solved: Option<(f64, f64)> = None;
            if let (Some(even), Some(odd)) = (&entry.even_cpr, &entry.odd_cpr) {
                let age = if even.timestamp >= odd.timestamp {
                    even.timestamp.duration_since(odd.timestamp)
                } else {
                    odd.timestamp.duration_since(even.timestamp)
                };
                if age <= Duration::from_secs(10) {
                    solved = decode_cpr_global(
                        even.cpr_lat,
                        even.cpr_lon,
                        odd.cpr_lat,
                        odd.cpr_lon,
                        is_odd,
                    );
                }
            }
            if solved.is_none() {
                if let (Some(rlat), Some(rlon)) = (self.ref_lat, self.ref_lon) {
                    solved = decode_cpr_local(cpr_lat, cpr_lon, is_odd, rlat, rlon);
                }
            }
            if let Some((lat, lon)) = solved {
                entry.latitude = Some(lat);
                entry.longitude = Some(lon);
                frame.latitude = Some(lat);
                frame.longitude = Some(lon);
            }
        }

        // Prune stale aircraft periodically
        if entry.messages % 64 == 0 {
            self.aircraft
                .retain(|_, st| now.duration_since(st.last_seen) < Duration::from_secs(120));
        }

        // Format BaseStation SBS-1 CSV line compatible with adsb_tracker.js
        let icao = &frame.icao;
        if let Some(ref cs) = frame.callsign {
            return Some(format!("MSG,1,1,1,{icao},1,2026/01/01,00:00:00.000,2026/01/01,00:00:00.000,{cs},,,,,,,,,,,"));
        }
        if frame.latitude.is_some() && frame.longitude.is_some() {
            let alt = frame.altitude_ft.map(|a| a.to_string()).unwrap_or_default();
            let lat = frame.latitude.unwrap();
            let lon = frame.longitude.unwrap();
            return Some(format!(
                "MSG,3,1,1,{icao},1,2026/01/01,00:00:00.000,2026/01/01,00:00:00.000,,{alt},,,{lat:.5},{lon:.5},,,,,,0"
            ));
        }
        if frame.groundspeed_kts.is_some() || frame.track_deg.is_some() || frame.vertical_rate_fpm.is_some() {
            let spd = frame.groundspeed_kts.map(|s| format!("{s:.1}")).unwrap_or_default();
            let trk = frame.track_deg.map(|t| format!("{t:.1}")).unwrap_or_default();
            let vr = frame.vertical_rate_fpm.map(|v| v.to_string()).unwrap_or_default();
            return Some(format!(
                "MSG,4,1,1,{icao},1,2026/01/01,00:00:00.000,2026/01/01,00:00:00.000,,,{spd},{trk},,,{vr},,,,,"
            ));
        }
        if let Some(alt) = frame.altitude_ft {
            return Some(format!(
                "MSG,5,1,1,{icao},1,2026/01/01,00:00:00.000,2026/01/01,00:00:00.000,,{alt},,,,,,,,,,0"
            ));
        }
        if let Some(ref sq) = frame.squawk {
            return Some(format!(
                "MSG,6,1,1,{icao},1,2026/01/01,00:00:00.000,2026/01/01,00:00:00.000,,,,,,,,{sq},,,,"
            ));
        }
        if frame.df == 11 {
            return Some(format!(
                "MSG,8,1,1,{icao},1,2026/01/01,00:00:00.000,2026/01/01,00:00:00.000,,,,,,,,,,,,"
            ));
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_df17_callsign_and_category() {
        let bytes = hex::decode("8D4840D6202CC371C32CE0576098").unwrap();
        let frame = decode_frame(&bytes).expect("valid DF17 callsign frame");
        assert_eq!(frame.df, 17);
        assert_eq!(frame.icao, "4840D6");
        assert_eq!(frame.callsign.as_deref(), Some("KLM1023"));
        assert_eq!(frame.category.as_deref(), Some("A0"));
        assert_eq!(frame.bits_corrected, 0);
    }

    #[test]
    fn decodes_df17_cpr_even_odd_global_position() {
        let even_bytes = hex::decode("8D40621D58C382D690C8AC2863A7").unwrap();
        let odd_bytes = hex::decode("8D40621D58C386435CC412692AD6").unwrap();

        let mut tracker = AircraftTracker::new(None, None);
        let mut f_even = decode_frame(&even_bytes).unwrap();
        assert_eq!(f_even.altitude_ft, Some(38000));
        tracker.update(&mut f_even);

        let mut f_odd = decode_frame(&odd_bytes).unwrap();
        let sbs = tracker.update(&mut f_odd).expect("SBS MSG,3 line");
        let lat = f_odd.latitude.expect("solved odd latitude");
        let lon = f_odd.longitude.expect("solved odd longitude");
        // Odd frame arrived second -> returns odd frame position (~52.2658, 3.9389)
        assert!((lat - 52.2658).abs() < 0.01, "odd lat={lat}");
        assert!((lon - 3.9389).abs() < 0.01, "odd lon={lon}");
        assert!(sbs.starts_with("MSG,3,1,1,40621D,"));

        // Verify even-frame global CPR position (~52.2572, 3.9194)
        let (e_lat, e_lon) = decode_cpr_global(
            f_even.cpr_lat.unwrap(),
            f_even.cpr_lon.unwrap(),
            f_odd.cpr_lat.unwrap(),
            f_odd.cpr_lon.unwrap(),
            false,
        )
        .expect("solved even position");
        assert!((e_lat - 52.2572).abs() < 0.01, "even lat={e_lat}");
        assert!((e_lon - 3.9194).abs() < 0.01, "even lon={e_lon}");
    }

    #[test]
    fn decodes_df17_airborne_velocity() {
        let bytes = hex::decode("8D485020994409940838175B284F").unwrap();
        let frame = decode_frame(&bytes).unwrap();
        assert_eq!(frame.icao, "485020");
        assert!((frame.groundspeed_kts.unwrap() - 159.2).abs() < 0.5);
        assert!((frame.track_deg.unwrap() - 182.9).abs() < 0.5);
        assert_eq!(frame.vertical_rate_fpm, Some(-832));
    }

    #[test]
    fn repairs_single_bit_crc_error() {
        let mut bytes = hex::decode("8D4840D6202CC371C32CE0576098").unwrap();
        bytes[5] ^= 0x10; // Introduce 1-bit RF noise flip
        let frame = decode_frame(&bytes).expect("1-bit error should be repaired");
        assert_eq!(frame.bits_corrected, 1);
        assert_eq!(frame.callsign.as_deref(), Some("KLM1023"));
    }
}
