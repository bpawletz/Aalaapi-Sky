//! Shared Android JNI Library (`libaalaapi_rf.so`)
//!
//! Reuses the exact pure-Rust ASTM F3411 Remote ID decoder (`odid.rs`) and
//! 1090 MHz Mode-S ADS-B IQ demodulator + CRC-24/CPR solver (`demod.rs`, `modes.rs`)
//! with zero code duplication, exposing JNI entrypoints for both:
//! - `com.aalaapi.sky.RustRfBridge` (Aalaapi Sky Android app)
//! - `com.aalaapi.comms.RustRfBridge` (Aalaapi Comms RTL-SDR companion app)

#[path = "../../aalaapi-remote-id/src/odid.rs"]
pub mod odid;

#[path = "../../aalaapi-adsb/src/modes.rs"]
pub mod modes;

#[path = "../../aalaapi-adsb/src/demod.rs"]
pub mod demod;

use demod::Demodulator;
use jni::objects::{JByteArray, JClass, JObjectArray, JString};
use jni::sys::{jboolean, jdouble, jint, jlong, jobjectArray, jstring, JNI_FALSE, JNI_TRUE};
use jni::JNIEnv;
use modes::AircraftTracker;
use odid::{is_odid_ble_section, parse_remote_id_payload};

/// Persistent native ADS-B demodulator + stateful CPR aircraft tracker session.
pub struct AdsbSession {
    pub demod: Demodulator,
    pub tracker: AircraftTracker,
}

impl AdsbSession {
    pub fn new(ref_lat: Option<f64>, ref_lon: Option<f64>) -> Self {
        Self {
            demod: Demodulator::new(),
            tracker: AircraftTracker::new(ref_lat, ref_lon),
        }
    }

    /// Process a chunk of 2.0 MSPS unsigned 8-bit IQ samples and return
    /// `"AVR|*<HEX>;"` and `"SBS|MSG,..."` lines ready for Kotlin dispatch.
    pub fn process_iq(&mut self, iq_bytes: &[u8]) -> Vec<String> {
        let mut lines = Vec::new();
        self.demod.process_iq(iq_bytes, |mut frame| {
            lines.push(format!("AVR|*{};", frame.raw_hex));
            if let Some(sbs) = self.tracker.update(&mut frame) {
                lines.push(format!("SBS|{sbs}"));
            }
        });
        lines
    }
}

fn decode_remote_id_json(bytes: &[u8], data_type: i32) -> String {
    let dt = if (0..=255).contains(&data_type) {
        Some(data_type as u8)
    } else {
        None
    };
    let msgs = parse_remote_id_payload(bytes, dt);
    serde_json::to_string(&msgs).unwrap_or_else(|_| "[]".to_string())
}

fn jni_version_string(env: JNIEnv) -> jstring {
    let ver = format!("rust-rf-jni {}", env!("CARGO_PKG_VERSION"));
    env.new_string(ver)
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

fn jni_decode_remote_id(env: JNIEnv, payload: JByteArray, data_type: jint) -> jstring {
    let Ok(bytes) = env.convert_byte_array(&payload) else {
        return env
            .new_string("[]")
            .map(|s| s.into_raw())
            .unwrap_or(std::ptr::null_mut());
    };
    let json = decode_remote_id_json(&bytes, data_type);
    env.new_string(json)
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}

fn jni_is_potential_remote_id(env: JNIEnv, payload: JByteArray, data_type: jint) -> jboolean {
    let Ok(bytes) = env.convert_byte_array(&payload) else {
        return JNI_FALSE;
    };
    let dt = if (0..=255).contains(&data_type) {
        data_type as u8
    } else {
        0x16
    };
    if is_odid_ble_section(dt, &bytes) || !parse_remote_id_payload(&bytes, None).is_empty() {
        JNI_TRUE
    } else {
        JNI_FALSE
    }
}

fn jni_create_adsb_session(ref_lat: jdouble, ref_lon: jdouble) -> jlong {
    let lat = if ref_lat.is_finite() && ref_lat != 0.0 {
        Some(ref_lat)
    } else {
        None
    };
    let lon = if ref_lon.is_finite() && ref_lon != 0.0 {
        Some(ref_lon)
    } else {
        None
    };
    let boxed = Box::new(AdsbSession::new(lat, lon));
    Box::into_raw(boxed) as jlong
}

fn jni_process_adsb_iq(
    mut env: JNIEnv,
    handle: jlong,
    iq_array: JByteArray,
    length: jint,
) -> jobjectArray {
    let empty_arr = |env: &mut JNIEnv| -> jobjectArray {
        env.find_class("java/lang/String")
            .and_then(|cls| env.new_object_array(0, cls, JString::default()))
            .map(|a| a.into_raw())
            .unwrap_or(std::ptr::null_mut())
    };

    if handle == 0 || length <= 0 {
        return empty_arr(&mut env);
    }

    let Ok(bytes) = env.convert_byte_array(&iq_array) else {
        return empty_arr(&mut env);
    };
    let slice_len = (length as usize).min(bytes.len());

    let session = unsafe { &mut *(handle as *mut AdsbSession) };
    let lines = session.process_iq(&bytes[..slice_len]);

    let Ok(str_cls) = env.find_class("java/lang/String") else {
        return std::ptr::null_mut();
    };
    let Ok(arr): Result<JObjectArray, _> =
        env.new_object_array(lines.len() as i32, str_cls, JString::default())
    else {
        return std::ptr::null_mut();
    };

    for (idx, line) in lines.iter().enumerate() {
        if let Ok(jstr) = env.new_string(line) {
            let _ = env.set_object_array_element(&arr, idx as i32, jstr);
        }
    }
    arr.into_raw()
}

fn jni_destroy_adsb_session(handle: jlong) {
    if handle != 0 {
        unsafe {
            let _ = Box::from_raw(handle as *mut AdsbSession);
        }
    }
}

// ─── JNI Exports for com.aalaapi.sky.RustRfBridge (Aalaapi Sky App) ──────────

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_sky_RustRfBridge_nativeEngineVersion(
    env: JNIEnv,
    _class: JClass,
) -> jstring {
    jni_version_string(env)
}

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_sky_RustRfBridge_nativeDecodeRemoteId(
    env: JNIEnv,
    _class: JClass,
    payload: JByteArray,
    data_type: jint,
) -> jstring {
    jni_decode_remote_id(env, payload, data_type)
}

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_sky_RustRfBridge_nativeIsPotentialRemoteId(
    env: JNIEnv,
    _class: JClass,
    payload: JByteArray,
    data_type: jint,
) -> jboolean {
    jni_is_potential_remote_id(env, payload, data_type)
}

// ─── JNI Exports for com.aalaapi.comms.RustRfBridge (Aalaapi Comms App) ──────

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_comms_RustRfBridge_nativeEngineVersion(
    env: JNIEnv,
    _class: JClass,
) -> jstring {
    jni_version_string(env)
}

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_comms_RustRfBridge_nativeDecodeRemoteId(
    env: JNIEnv,
    _class: JClass,
    payload: JByteArray,
    data_type: jint,
) -> jstring {
    jni_decode_remote_id(env, payload, data_type)
}

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_comms_RustRfBridge_nativeCreateAdsbSession(
    _env: JNIEnv,
    _class: JClass,
    ref_lat: jdouble,
    ref_lon: jdouble,
) -> jlong {
    jni_create_adsb_session(ref_lat, ref_lon)
}

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_comms_RustRfBridge_nativeProcessAdsbIq(
    env: JNIEnv,
    _class: JClass,
    handle: jlong,
    iq_array: JByteArray,
    length: jint,
) -> jobjectArray {
    jni_process_adsb_iq(env, handle, iq_array, length)
}

#[no_mangle]
pub extern "system" fn Java_com_aalaapi_comms_RustRfBridge_nativeDestroyAdsbSession(
    _env: JNIEnv,
    _class: JClass,
    handle: jlong,
) {
    jni_destroy_adsb_session(handle);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_jni_crate_decodes_remote_id_json() {
        let mut basic = [0u8; 25];
        basic[0] = 0x02;
        basic[1] = 0x12;
        basic[2..22].copy_from_slice(b"1581F6N8C234567890AB");
        let mut frame = vec![0xFA, 0xFF, 0x0D, 0x01];
        frame.extend_from_slice(&basic);

        let json_str = decode_remote_id_json(&frame, 0x16);
        assert!(json_str.contains("1581F6N8C234567890AB"));
    }

    #[test]
    fn shared_jni_crate_processes_adsb_iq_session() {
        let frame_bytes = hex::decode("8D4840D6202CC371C32CE0576098").unwrap();
        let mut iq = Vec::new();
        let push = |buf: &mut Vec<u8>, high: bool| {
            buf.push(if high { 240 } else { 128 });
            buf.push(128);
        };
        for _ in 0..50 {
            push(&mut iq, false);
        }
        for high in [
            true, false, true, false, false, false, false, true, false, true, false, false, false,
            false, false, false,
        ] {
            push(&mut iq, high);
        }
        for &b in &frame_bytes {
            for bit in 0..8 {
                let one = (b & (0x80u8 >> bit)) != 0;
                push(&mut iq, one);
                push(&mut iq, !one);
            }
        }
        for _ in 0..300 {
            push(&mut iq, false);
        }

        let mut session = AdsbSession::new(None, None);
        let out = session.process_iq(&iq);
        assert!(out.iter().any(|l| l == "AVR|*8D4840D6202CC371C32CE0576098;"));
        assert!(out.iter().any(|l| l.starts_with("SBS|MSG,1,1,1,4840D6,") && l.contains("KLM1023")));
    }
}
