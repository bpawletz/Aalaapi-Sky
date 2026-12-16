//! Native Wi-Fi Remote ID & DJI Beacon Scanner
//!
//! - On Windows: Uses native `wlanapi.dll` via the `windows` crate to enumerate
//!   802.11 BSS entries and extract raw Vendor Information Elements (OUI `FA0BBC`)
//!   and DJI drone SSIDs.
//!
//! Output protocol (100% drop-in compatible with `tools/companion/wifi_scanner.cs`):
//!   [WIFI_SCANNER_STARTED] engine=rust mode=passive|active interval=<ms>
//!   WIFI|<MAC>|<RSSI>|<FREQ_MHZ>|<QUALITY>|<SSID>|<IE_HEX>
//!   [WIFI_SCANNER_STOPPED]

use crate::odid::is_dji_or_odid_wifi;
use serde_json::json;
use std::io::{self, BufRead, Write};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::time::Duration;

fn emit_wifi_beacon(
    mac: &str,
    rssi: i32,
    freq_mhz: u32,
    quality: u32,
    ssid: &str,
    ie_hex: &str,
    json_mode: bool,
) {
    let mut out = io::stdout().lock();
    if json_mode {
        let record = json!({
            "transport": "wifi",
            "mac": mac,
            "rssi": rssi,
            "freqMhz": freq_mhz,
            "quality": quality,
            "ssid": ssid,
            "ieHex": ie_hex,
        });
        let _ = writeln!(out, "{record}");
    } else {
        let _ = writeln!(
            out,
            "WIFI|{mac}|{rssi}|{freq_mhz}|{quality}|{ssid}|{ie_hex}"
        );
    }
    let _ = out.flush();
}

fn spawn_stdin_stop_listener(stop_flag: Arc<AtomicBool>) {
    std::thread::spawn(move || {
        let stdin = io::stdin();
        for line_res in stdin.lock().lines() {
            match line_res {
                Ok(line) => {
                    let trimmed = line.trim();
                    if trimmed.eq_ignore_ascii_case("quit") || trimmed.eq_ignore_ascii_case("exit")
                    {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        stop_flag.store(true, Ordering::SeqCst);
    });
}

#[cfg(windows)]
pub fn run_wifi_scanner(active_scan: bool, interval_ms: u64, json_mode: bool) -> Result<(), String> {
    use std::ffi::c_void;
    use std::ptr;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::NetworkManagement::WiFi::{
        dot11_BSS_type_any, WlanCloseHandle, WlanEnumInterfaces, WlanFreeMemory,
        WlanGetNetworkBssList, WlanOpenHandle, WlanScan, WLAN_BSS_LIST, WLAN_INTERFACE_INFO_LIST,
    };

    let interval = interval_ms.clamp(3500, 300_000);
    let mut negotiated_version: u32 = 0;
    let mut client_handle = HANDLE::default();

    let open_res = unsafe { WlanOpenHandle(2, None, &mut negotiated_version, &mut client_handle) };
    if open_res != 0 {
        let mut out = io::stdout().lock();
        let _ = writeln!(out, "[WIFI_SCANNER_ERROR] Could not open WLAN API handle");
        let _ = out.flush();
        return Err(format!("WlanOpenHandle failed with code {open_res}"));
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    spawn_stdin_stop_listener(Arc::clone(&stop_flag));

    {
        let mut out = io::stdout().lock();
        let _ = writeln!(
            out,
            "[WIFI_SCANNER_STARTED] engine=rust mode={} interval={}",
            if active_scan { "active" } else { "passive" },
            interval
        );
        let _ = out.flush();
    }

    let sleep_steps = (interval / 100).max(1);
    while !stop_flag.load(Ordering::SeqCst) {
        unsafe {
            let mut if_list_ptr: *mut WLAN_INTERFACE_INFO_LIST = ptr::null_mut();
            if WlanEnumInterfaces(client_handle, None, &mut if_list_ptr) == 0
                && !if_list_ptr.is_null()
            {
                let num_ifaces = (*if_list_ptr).dwNumberOfItems;
                if num_ifaces > 0 {
                    let guid = (*if_list_ptr).InterfaceInfo[0].InterfaceGuid;
                    if active_scan {
                        let _ = WlanScan(client_handle, &guid, None, None, None);
                        for _ in 0..12 {
                            if stop_flag.load(Ordering::SeqCst) {
                                break;
                            }
                            std::thread::sleep(Duration::from_millis(100));
                        }
                    }

                    if !stop_flag.load(Ordering::SeqCst) {
                        let mut bss_list_ptr: *mut WLAN_BSS_LIST = ptr::null_mut();
                        let bss_res = WlanGetNetworkBssList(
                            client_handle,
                            &guid,
                            None,
                            dot11_BSS_type_any,
                            false,
                            None,
                            &mut bss_list_ptr,
                        );
                        if bss_res == 0 && !bss_list_ptr.is_null() {
                            let total_size = (*bss_list_ptr).dwTotalSize as usize;
                            let count = (*bss_list_ptr).dwNumberOfItems as usize;
                            let entries = std::slice::from_raw_parts(
                                (*bss_list_ptr).wlanBssEntries.as_ptr(),
                                count,
                            );

                            for entry in entries {
                                let ssid_len = (entry.dot11Ssid.uSSIDLength as usize).min(32);
                                let ssid = String::from_utf8_lossy(
                                    &entry.dot11Ssid.ucSSID[..ssid_len],
                                )
                                .to_string();
                                let b = entry.dot11Bssid;
                                let mac = format!(
                                    "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
                                    b[0], b[1], b[2], b[3], b[4], b[5]
                                );

                                let ie_offset = entry.ulIeOffset as usize;
                                let ie_size = (entry.ulIeSize as usize).min(512);
                                let ie_hex = if ie_size > 0
                                    && ie_offset > 0
                                    && ie_offset.saturating_add(ie_size) <= total_size
                                {
                                    let ie_ptr = (bss_list_ptr as *const u8).add(ie_offset);
                                    let ie_bytes = std::slice::from_raw_parts(ie_ptr, ie_size);
                                    hex::encode_upper(ie_bytes)
                                } else {
                                    String::new()
                                };

                                if is_dji_or_odid_wifi(&ssid, &ie_hex) {
                                    let freq_mhz = entry.ulChCenterFrequency / 1000;
                                    emit_wifi_beacon(
                                        &mac,
                                        entry.lRssi,
                                        freq_mhz,
                                        entry.uLinkQuality,
                                        &ssid,
                                        &ie_hex,
                                        json_mode,
                                    );
                                }
                            }
                            WlanFreeMemory(bss_list_ptr as *const c_void);
                        }
                    }
                }
                WlanFreeMemory(if_list_ptr as *const c_void);
            }
        }

        for _ in 0..sleep_steps {
            if stop_flag.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }

    unsafe {
        let _ = WlanCloseHandle(client_handle, None);
    }
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "[WIFI_SCANNER_STOPPED]");
    let _ = out.flush();
    Ok(())
}

#[cfg(not(windows))]
pub fn run_wifi_scanner(_active_scan: bool, _interval_ms: u64, _json_mode: bool) -> Result<(), String> {
    let mut out = io::stdout().lock();
    let _ = writeln!(
        out,
        "[WIFI_SCANNER_ERROR] Native Wi-Fi IE capture is currently Windows-only"
    );
    let _ = out.flush();
    Ok(())
}
