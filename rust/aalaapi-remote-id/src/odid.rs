//! ASTM F3411-19 / ASTM F3411-22 OpenDroneID Broadcast Remote ID Decoder
//!
//! Pure, safe Rust decoder matching `tools/companion/remote_id_decoder.js`
//! field-for-field so Aalaapi Sky can run native BLE/Wi-Fi scanning and
//! decoding with zero runtime dependencies.

use serde::Serialize;

pub const UA_TYPES: &[&str] = &[
    "None",
    "Aeroplane",
    "Helicopter (Multirotor)",
    "Gyroplane",
    "Hybrid Lift",
    "Ornithopter",
    "Glider",
    "Kite",
    "Free Balloon",
    "Airship",
    "Free Fall / Parachute",
    "Rocket",
    "Tethered Powered Aircraft",
    "Ground Obstacle",
    "Other",
];

pub const OP_STATUS: &[&str] = &[
    "Undeclared",
    "Ground",
    "Airborne",
    "Emergency",
    "RemoteID System Failure",
];

pub const ID_TYPES: &[&str] = &[
    "None",
    "Serial Number (ANSI/CTA-2063-A)",
    "CAA Registration ID",
    "UTM Assigned UUID",
    "Specific Session ID",
];

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum OdidMessage {
    BasicId(BasicIdMessage),
    Location(LocationMessage),
    Auth(AuthMessage),
    SelfId(SelfIdMessage),
    System(SystemMessage),
    OperatorId(OperatorIdMessage),
    Unknown(UnknownMessage),
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BasicIdMessage {
    pub msg_type: u8,
    pub msg_type_name: &'static str,
    pub proto_version: u8,
    pub id_type: String,
    pub id_type_code: u8,
    pub ua_type: String,
    pub ua_type_code: u8,
    pub uas_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationMessage {
    pub msg_type: u8,
    pub msg_type_name: &'static str,
    pub proto_version: u8,
    pub status: String,
    pub status_code: u8,
    pub height_type: &'static str,
    pub track_direction: Option<u16>,
    pub speed_horizontal: Option<f64>,
    pub speed_vertical: Option<f64>,
    pub latitude: Option<f64>,
    pub longitude: Option<f64>,
    pub altitude_geodetic: Option<f64>,
    pub altitude_pressure: Option<f64>,
    pub height_agl: Option<f64>,
    pub timestamp_seconds: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthMessage {
    pub msg_type: u8,
    pub msg_type_name: &'static str,
    pub proto_version: u8,
    pub auth_type: u8,
    pub page_number: u8,
    pub auth_data: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SelfIdMessage {
    pub msg_type: u8,
    pub msg_type_name: &'static str,
    pub proto_version: u8,
    pub desc_type: u8,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemMessage {
    pub msg_type: u8,
    pub msg_type_name: &'static str,
    pub proto_version: u8,
    pub operator_location_type: &'static str,
    pub operator_latitude: Option<f64>,
    pub operator_longitude: Option<f64>,
    pub operator_altitude: Option<f64>,
    pub area_radius_meters: u16,
    pub area_ceiling_meters: f64,
    pub area_floor_meters: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OperatorIdMessage {
    pub msg_type: u8,
    pub msg_type_name: &'static str,
    pub proto_version: u8,
    pub operator_id_type: u8,
    pub operator_id: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnknownMessage {
    pub msg_type: u8,
    pub proto_version: u8,
    pub raw: String,
}

fn read_i32_le(buf: &[u8], offset: usize) -> i32 {
    i32::from_le_bytes([
        buf[offset],
        buf[offset + 1],
        buf[offset + 2],
        buf[offset + 3],
    ])
}

fn read_u16_le(buf: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes([buf[offset], buf[offset + 1]])
}

fn decode_ascii_null_terminated(slice: &[u8]) -> String {
    let end = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    slice[..end]
        .iter()
        .map(|&b| (b & 0x7F) as char)
        .collect::<String>()
        .trim()
        .to_string()
}

fn round_decimals(val: f64, factor: f64) -> f64 {
    (val * factor).round() / factor
}

/// Decode a single 25-byte ASTM F3411 message block.
pub fn decode_odid_message(bytes: &[u8]) -> Option<OdidMessage> {
    if bytes.len() < 25 {
        return None;
    }
    let header = bytes[0];
    let msg_type = (header >> 4) & 0x0F;
    let proto_version = header & 0x0F;

    match msg_type {
        0x0 => decode_basic_id(bytes, proto_version).map(OdidMessage::BasicId),
        0x1 => Some(OdidMessage::Location(decode_location(bytes, proto_version))),
        0x2 => Some(OdidMessage::Auth(decode_auth(bytes, proto_version))),
        0x3 => Some(OdidMessage::SelfId(decode_self_id(bytes, proto_version))),
        0x4 => Some(OdidMessage::System(decode_system(bytes, proto_version))),
        0x5 => Some(OdidMessage::OperatorId(decode_operator_id(
            bytes,
            proto_version,
        ))),
        _ => Some(OdidMessage::Unknown(UnknownMessage {
            msg_type,
            proto_version,
            raw: hex::encode(&bytes[..25]),
        })),
    }
}

pub fn decode_basic_id(buf: &[u8], proto_version: u8) -> Option<BasicIdMessage> {
    let id_type_raw = (buf[1] >> 4) & 0x0F;
    let ua_type_raw = buf[1] & 0x0F;

    let mut raw_id = decode_ascii_null_terminated(&buf[2..22])
        .trim_matches(|c| c == '"' || c == '\'')
        .to_string();

    if raw_id.starts_with("FFA3") {
        raw_id = raw_id[1..].to_string();
    }

    // Valid ASTM Remote ID UAS IDs must be 6..=20 alphanumeric / '-' / '_' chars
    if raw_id.len() < 6
        || raw_id.len() > 20
        || !raw_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return None;
    }

    if !(1..=4).contains(&id_type_raw) {
        return None;
    }

    let id_type = ID_TYPES
        .get(id_type_raw as usize)
        .map(|s| (*s).to_string())
        .unwrap_or_else(|| format!("Unknown ({id_type_raw})"));
    let ua_type = UA_TYPES
        .get(ua_type_raw as usize)
        .map(|s| (*s).to_string())
        .unwrap_or_else(|| format!("Unknown ({ua_type_raw})"));

    Some(BasicIdMessage {
        msg_type: 0,
        msg_type_name: "Basic ID",
        proto_version,
        id_type,
        id_type_code: id_type_raw,
        ua_type,
        ua_type_code: ua_type_raw,
        uas_id: raw_id,
    })
}

pub fn decode_location(buf: &[u8], proto_version: u8) -> LocationMessage {
    let status_raw = (buf[1] >> 4) & 0x0F;
    let height_type_raw = buf[1] & 0x0F;

    let track_direction = if buf[2] <= 180 {
        Some((buf[2] as u16) * 2)
    } else if buf[2] == 255 {
        None
    } else {
        Some(buf[2] as u16)
    };

    let speed_horizontal = if buf[3] == 255 {
        None
    } else {
        Some((buf[3] as f64) * 0.25)
    };

    let speed_vertical = if buf[4] == 255 {
        None
    } else {
        Some((buf[4] as i8 as f64) * 0.5)
    };

    let lat_int = read_i32_le(buf, 5);
    let lon_int = read_i32_le(buf, 9);
    let lat_val = round_decimals((lat_int as f64) / 1e7, 1e7);
    let lon_val = round_decimals((lon_int as f64) / 1e7, 1e7);

    let latitude = if lat_int == 0 || lat_int == 0x7FFF_FFFF || !(-90.0..=90.0).contains(&lat_val) {
        None
    } else {
        Some(lat_val)
    };
    let longitude =
        if lon_int == 0 || lon_int == 0x7FFF_FFFF || !(-180.0..=180.0).contains(&lon_val) {
            None
        } else {
            Some(lon_val)
        };

    let decode_alt = |raw: u16| -> Option<f64> {
        if raw == 0xFFFF {
            None
        } else {
            Some(round_decimals((raw as f64) * 0.5 - 1000.0, 10.0))
        }
    };

    let altitude_geodetic = decode_alt(read_u16_le(buf, 13));
    let altitude_pressure = decode_alt(read_u16_le(buf, 15));
    let height_agl = decode_alt(read_u16_le(buf, 17));

    let timestamp_tenths = read_u16_le(buf, 21);
    let timestamp_seconds = round_decimals((timestamp_tenths as f64) / 10.0, 10.0);

    let status = OP_STATUS
        .get(status_raw as usize)
        .map(|s| (*s).to_string())
        .unwrap_or_else(|| format!("Status ({status_raw})"));

    LocationMessage {
        msg_type: 1,
        msg_type_name: "Location/Vector",
        proto_version,
        status,
        status_code: status_raw,
        height_type: if height_type_raw == 1 {
            "AGL"
        } else {
            "Above Takeoff"
        },
        track_direction,
        speed_horizontal,
        speed_vertical,
        latitude,
        longitude,
        altitude_geodetic,
        altitude_pressure,
        height_agl,
        timestamp_seconds,
    }
}

pub fn decode_auth(buf: &[u8], proto_version: u8) -> AuthMessage {
    AuthMessage {
        msg_type: 2,
        msg_type_name: "Authentication",
        proto_version,
        auth_type: (buf[1] >> 4) & 0x0F,
        page_number: buf[1] & 0x0F,
        auth_data: hex::encode(&buf[2..19]),
    }
}

pub fn decode_self_id(buf: &[u8], proto_version: u8) -> SelfIdMessage {
    SelfIdMessage {
        msg_type: 3,
        msg_type_name: "Self-ID",
        proto_version,
        desc_type: buf[1],
        description: decode_ascii_null_terminated(&buf[2..25]),
    }
}

pub fn decode_system(buf: &[u8], proto_version: u8) -> SystemMessage {
    let op_location_type = buf[1] & 0x03;

    let op_lat_int = read_i32_le(buf, 2);
    let op_lon_int = read_i32_le(buf, 6);
    let op_lat_val = round_decimals((op_lat_int as f64) / 1e7, 1e7);
    let op_lon_val = round_decimals((op_lon_int as f64) / 1e7, 1e7);

    let operator_latitude =
        if op_lat_int == 0 || op_lat_int == 0x7FFF_FFFF || !(-90.0..=90.0).contains(&op_lat_val) {
            None
        } else {
            Some(op_lat_val)
        };
    let operator_longitude =
        if op_lon_int == 0 || op_lon_int == 0x7FFF_FFFF || !(-180.0..=180.0).contains(&op_lon_val) {
            None
        } else {
            Some(op_lon_val)
        };

    let area_radius_meters = (buf[12] as u16) * 10;
    let area_ceiling_meters = (read_u16_le(buf, 13) as f64) * 0.5 - 1000.0;
    let area_floor_meters = (read_u16_le(buf, 15) as f64) * 0.5 - 1000.0;

    let op_alt_raw = read_u16_le(buf, 17);
    let operator_altitude = if op_alt_raw == 0xFFFF {
        None
    } else {
        Some(round_decimals((op_alt_raw as f64) * 0.5 - 1000.0, 10.0))
    };

    let operator_location_type = match op_location_type {
        1 => "Live GCS / Pilot",
        0 => "Takeoff Point",
        _ => "Fixed",
    };

    SystemMessage {
        msg_type: 4,
        msg_type_name: "System",
        proto_version,
        operator_location_type,
        operator_latitude,
        operator_longitude,
        operator_altitude,
        area_radius_meters,
        area_ceiling_meters,
        area_floor_meters,
    }
}

pub fn decode_operator_id(buf: &[u8], proto_version: u8) -> OperatorIdMessage {
    OperatorIdMessage {
        msg_type: 5,
        msg_type_name: "Operator ID",
        proto_version,
        operator_id_type: buf[1],
        operator_id: decode_ascii_null_terminated(&buf[2..22]),
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

/// Parses a BLE advertisement Service Data or Manufacturer Data buffer for ASTM F3411 messages.
pub fn parse_remote_id_payload(buf: &[u8], data_type: Option<u8>) -> Vec<OdidMessage> {
    if buf.len() < 25 {
        return Vec::new();
    }

    // 1. Search for OpenDroneID 16-bit UUID 0xFFFA (LE: FA FF or BE: FF FA)
    let uuid_idx = find_subslice(buf, &[0xFA, 0xFF]).or_else(|| find_subslice(buf, &[0xFF, 0xFA]));
    if let Some(idx) = uuid_idx {
        let mut candidate = &buf[idx + 2..];
        if candidate.len() >= 26 && candidate[0] == 0x0D {
            candidate = &candidate[2..]; // Skip [0x0D, Message Counter]
        }
        if candidate.len() >= 25 {
            let parsed = decode_buffer_messages(candidate);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }

    // If BLE Service Data (0x16) without UUID 0xFFFA match, discard
    if data_type == Some(0x16) {
        return Vec::new();
    }

    // 2. Direct OpenDroneID Message Pack (Type 0xF0..0xF2)
    if buf.len() >= 28
        && (buf[0] & 0xF0) == 0xF0
        && (buf[0] & 0x0F) <= 2
        && buf[1] == 25
    {
        let parsed = decode_buffer_messages(buf);
        if !parsed.is_empty() {
            return parsed;
        }
    }

    // 3. DJI Manufacturer Specific Data (Company ID 0x0888 / 0x8808)
    if buf.len() >= 27
        && ((buf[0] == 0x88 && buf[1] == 0x08) || (buf[0] == 0x08 && buf[1] == 0x88))
    {
        let parsed = decode_buffer_messages(&buf[2..]);
        if !parsed.is_empty() {
            return parsed;
        }
    }

    Vec::new()
}

pub fn decode_buffer_messages(buf: &[u8]) -> Vec<OdidMessage> {
    if buf.len() < 25 {
        return Vec::new();
    }
    let header = buf[0];
    let msg_type = (header >> 4) & 0x0F;
    let proto_version = header & 0x0F;

    if proto_version > 2 {
        return Vec::new();
    }

    let mut results = Vec::new();
    if msg_type == 0xF {
        let single_msg_size = if buf[1] == 0 { 25 } else { buf[1] as usize };
        let msg_count = if buf[2] == 0 {
            (buf.len() - 3) / 25
        } else {
            buf[2] as usize
        };
        if single_msg_size != 25 || !(1..=9).contains(&msg_count) {
            return results;
        }
        let mut offset = 3;
        for _ in 0..msg_count {
            if offset + 25 > buf.len() {
                break;
            }
            if let Some(msg) = decode_odid_message(&buf[offset..offset + 25]) {
                results.push(msg);
            }
            offset += 25;
        }
    } else if msg_type <= 5 {
        if let Some(msg) = decode_odid_message(&buf[..25]) {
            results.push(msg);
        }
    }

    results
}

/// Fast pre-filter matching `ble_scanner.cs` so non-drone BLE traffic is dropped
/// before printing to stdout.
pub fn is_odid_ble_section(data_type: u8, bytes: &[u8]) -> bool {
    if data_type != 0x16 && data_type != 0xFF && bytes.len() < 25 {
        return false;
    }
    if data_type == 0x16 {
        let max_i = bytes.len().saturating_sub(1).min(6);
        for i in 0..max_i {
            if (bytes[i] == 0xFA && bytes[i + 1] == 0xFF)
                || (bytes[i] == 0xFF && bytes[i + 1] == 0xFA)
            {
                return true;
            }
        }
        false
    } else if data_type == 0xFF && bytes.len() >= 2 {
        (bytes[0] == 0x88 && bytes[1] == 0x08) || (bytes[0] == 0x08 && bytes[1] == 0x88)
    } else {
        bytes.len() >= 25 && (bytes[0] & 0xF0) == 0xF0
    }
}

/// Fast pre-filter matching `wifi_scanner.cs` for DJI SSIDs or 802.11 OpenDroneID OUI `FA0BBC`.
pub fn is_dji_or_odid_wifi(ssid: &str, ie_hex_upper: &str) -> bool {
    let upper = ssid.to_ascii_uppercase();
    let is_dji = !ssid.is_empty()
        && (upper.starts_with("DJI-")
            || upper.starts_with("DJI_")
            || upper.starts_with("DJI ")
            || (upper.starts_with("DJI")
                && ssid.len() >= 6
                && ssid
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
            || upper.starts_with("MINI-")
            || upper.starts_with("MAVIC-")
            || upper.starts_with("AVATA-"));

    let is_remote_id = !ie_hex_upper.is_empty() && ie_hex_upper.contains("FA0BBC");
    is_dji || is_remote_id
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_synthetic_pack() -> Vec<u8> {
        // Matches createSyntheticOdidPayload() in tools/companion/remote_id_decoder.js
        let mut basic = [0u8; 25];
        basic[0] = 0x02; // Type 0, Version 2
        basic[1] = 0x12; // Serial Number (1), Multirotor (2)
        let id = b"1581F6N8C234567890AB";
        basic[2..22].copy_from_slice(id);

        let mut loc = [0u8; 25];
        loc[0] = 0x12; // Type 1, Version 2
        loc[1] = 0x20; // Airborne (2), Above Takeoff (0)
        loc[2] = 45; // 90 deg
        loc[3] = 18; // 4.5 m/s
        loc[4] = 0; // 0 m/s vertical
        loc[5..9].copy_from_slice(&(413_215_000_i32).to_le_bytes()); // 41.3215
        loc[9..13].copy_from_slice(&(-889_950_000_i32).to_le_bytes()); // -88.9950
        loc[13..15].copy_from_slice(&(2120_u16).to_le_bytes()); // 60.0m MSL
        loc[15..17].copy_from_slice(&(2120_u16).to_le_bytes()); // 60.0m Press
        loc[17..19].copy_from_slice(&(2120_u16).to_le_bytes()); // 60.0m AGL
        loc[21..23].copy_from_slice(&(120_u16).to_le_bytes()); // 12.0s

        let mut sys = [0u8; 25];
        sys[0] = 0x42; // Type 4, Version 2
        sys[1] = 0x01; // Live GCS / Pilot
        sys[2..6].copy_from_slice(&(413_213_000_i32).to_le_bytes()); // 41.3213
        sys[6..10].copy_from_slice(&(-889_951_000_i32).to_le_bytes()); // -88.9951
        sys[12] = 5; // 50m radius
        sys[13..15].copy_from_slice(&(2200_u16).to_le_bytes()); // 100m ceiling
        sys[15..17].copy_from_slice(&(2000_u16).to_le_bytes()); // 0m floor
        sys[17..19].copy_from_slice(&(2000_u16).to_le_bytes()); // 0m pilot alt

        let mut pack = vec![0xF2, 25, 3];
        pack.extend_from_slice(&basic);
        pack.extend_from_slice(&loc);
        pack.extend_from_slice(&sys);
        pack
    }

    #[test]
    fn decodes_synthetic_message_pack() {
        let pack = build_synthetic_pack();
        let msgs = parse_remote_id_payload(&pack, None);
        assert_eq!(msgs.len(), 3);

        match &msgs[0] {
            OdidMessage::BasicId(b) => {
                assert_eq!(b.uas_id, "1581F6N8C234567890AB");
                assert_eq!(b.id_type_code, 1);
                assert_eq!(b.ua_type_code, 2);
            }
            other => panic!("expected BasicId, got {other:?}"),
        }

        match &msgs[1] {
            OdidMessage::Location(l) => {
                assert_eq!(l.status, "Airborne");
                assert_eq!(l.track_direction, Some(90));
                assert_eq!(l.speed_horizontal, Some(4.5));
                assert_eq!(l.latitude, Some(41.3215));
                assert_eq!(l.longitude, Some(-88.995));
                assert_eq!(l.altitude_geodetic, Some(60.0));
                assert_eq!(l.timestamp_seconds, 12.0);
            }
            other => panic!("expected Location, got {other:?}"),
        }

        match &msgs[2] {
            OdidMessage::System(s) => {
                assert_eq!(s.operator_location_type, "Live GCS / Pilot");
                assert_eq!(s.operator_latitude, Some(41.3213));
                assert_eq!(s.operator_longitude, Some(-88.9951));
                assert_eq!(s.area_radius_meters, 50);
            }
            other => panic!("expected System, got {other:?}"),
        }
    }

    #[test]
    fn decodes_ble_service_data_with_fffa_and_counter() {
        let mut frame = vec![0xFA, 0xFF, 0x0D, 0x01];
        frame.extend_from_slice(&build_synthetic_pack());
        assert!(is_odid_ble_section(0x16, &frame));
        let msgs = parse_remote_id_payload(&frame, Some(0x16));
        assert_eq!(msgs.len(), 3);
    }

    #[test]
    fn discards_non_odid_and_truncated_frames_without_panic() {
        assert!(parse_remote_id_payload(&[], None).is_empty());
        assert!(parse_remote_id_payload(&[0xAA; 10], Some(0x16)).is_empty());
        assert!(parse_remote_id_payload(&[0xAA; 30], Some(0x16)).is_empty());
        assert!(!is_odid_ble_section(0x16, &[0x01, 0x02, 0x03]));
    }

    #[test]
    fn wifi_prefilter_matches_dji_and_odid_oui() {
        assert!(is_dji_or_odid_wifi("DJI-Mini4Pro-1234", ""));
        assert!(is_dji_or_odid_wifi("Mavic-3-ABCD", ""));
        assert!(is_dji_or_odid_wifi("HomeRouter", "DD1BFA0BBC0D01"));
        assert!(!is_dji_or_odid_wifi("HomeRouter", "0001020304"));
    }
}
