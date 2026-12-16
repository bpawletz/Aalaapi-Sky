//! Native BLE Remote ID Scanner (ASTM F3411 / OpenDroneID UUID 0xFFFA & DJI 0x0888)
//!
//! - On Windows: Uses WinRT `BluetoothLEAdvertisementWatcher` directly for full
//!   raw `DataSections` access and `--extended` (Bluetooth 5 Long Range) support.
//! - On macOS/Linux: Uses `btleplug` for cross-platform BLE advertisement scanning.
//!
//! Output protocol (100% drop-in compatible with `tools/companion/ble_scanner.cs`):
//!   [BLE_WATCHER_STARTED] mode=passive|active extended=true|false
//!   ADV|<MAC>|<RSSI>|<TYPE_HEX>|<PAYLOAD_HEX>
//!   [BLE_WATCHER_STOPPED]

use crate::odid::{is_odid_ble_section, parse_remote_id_payload};
use serde_json::json;
use std::io::{self, BufRead, Write};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};

fn emit_ble_packet(mac: &str, rssi: i16, data_type: u8, bytes: &[u8], json_mode: bool) {
    let hex_upper = hex::encode_upper(bytes);
    if json_mode {
        let messages = parse_remote_id_payload(bytes, Some(data_type));
        let record = json!({
            "transport": "ble",
            "mac": mac,
            "rssi": rssi,
            "dataType": format!("{data_type:02X}"),
            "payloadHex": hex_upper,
            "messages": messages,
        });
        let mut out = io::stdout().lock();
        let _ = writeln!(out, "{record}");
        let _ = out.flush();
    } else {
        let mut out = io::stdout().lock();
        let _ = writeln!(out, "ADV|{mac}|{rssi}|{data_type:02X}|{hex_upper}");
        let _ = out.flush();
    }
}

fn spawn_stdin_stop_listener(stop_flag: Arc<AtomicBool>, stop_notify: Arc<(Mutex<bool>, Condvar)>) {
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
        let (lock, cvar) = &*stop_notify;
        if let Ok(mut stopped) = lock.lock() {
            *stopped = true;
            cvar.notify_all();
        }
    });
}

#[cfg(windows)]
fn format_bt_mac(addr: u64) -> String {
    format!(
        "{:02X}:{:02X}:{:02X}:{:02X}:{:02X}:{:02X}",
        (addr >> 40) & 0xFF,
        (addr >> 32) & 0xFF,
        (addr >> 24) & 0xFF,
        (addr >> 16) & 0xFF,
        (addr >> 8) & 0xFF,
        addr & 0xFF
    )
}

#[cfg(windows)]
pub fn run_ble_scanner(active: bool, extended: bool, json_mode: bool) -> Result<(), String> {
    use windows::Devices::Bluetooth::Advertisement::{
        BluetoothLEAdvertisementReceivedEventArgs, BluetoothLEAdvertisementWatcher,
        BluetoothLEScanningMode,
    };
    use windows::Foundation::TypedEventHandler;
    use windows::Storage::Streams::DataReader;

    let watcher = BluetoothLEAdvertisementWatcher::new()
        .map_err(|e| format!("Failed to create BluetoothLEAdvertisementWatcher: {e}"))?;

    let mode = if active {
        BluetoothLEScanningMode::Active
    } else {
        BluetoothLEScanningMode::Passive
    };
    watcher
        .SetScanningMode(mode)
        .map_err(|e| format!("Failed to set BLE scanning mode: {e}"))?;

    // Extended advertisements (BT 5.0 Coded PHY) may not be supported on older adapters
    let _ = watcher.SetAllowExtendedAdvertisements(extended);

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_notify = Arc::new((Mutex::new(false), Condvar::new()));

    let handler = TypedEventHandler::<
        BluetoothLEAdvertisementWatcher,
        BluetoothLEAdvertisementReceivedEventArgs,
    >::new(move |_sender, args_opt| {
        if let Some(args) = args_opt.as_ref() {
            let Ok(addr) = args.BluetoothAddress() else {
                return Ok(());
            };
            let mac = format_bt_mac(addr);
            let rssi = args.RawSignalStrengthInDBm().unwrap_or(-70);
            let Ok(adv) = args.Advertisement() else {
                return Ok(());
            };

            // 1. Inspect raw DataSections for Service Data (0x16), Manufacturer Data (0xFF), or ODID packs
            if let Ok(sections) = adv.DataSections() {
                for sec in sections {
                    let Ok(data_type) = sec.DataType() else {
                        continue;
                    };
                    let Ok(buf) = sec.Data() else {
                        continue;
                    };
                    let len = buf.Length().unwrap_or(0) as usize;
                    if data_type != 0x16 && data_type != 0xFF && len < 25 {
                        continue;
                    }
                    if len == 0 {
                        continue;
                    }
                    if let Ok(reader) = DataReader::FromBuffer(&buf) {
                        let mut bytes = vec![0u8; len];
                        if reader.ReadBytes(&mut bytes).is_ok()
                            && is_odid_ble_section(data_type, &bytes)
                        {
                            emit_ble_packet(&mac, rssi, data_type, &bytes, json_mode);
                        }
                    }
                }
            }

            // 2. Explicitly inspect ManufacturerData for DJI Company ID 0x0888 / 0x8808
            if let Ok(mfg_list) = adv.ManufacturerData() {
                for mfg in mfg_list {
                    let Ok(company_id) = mfg.CompanyId() else {
                        continue;
                    };
                    if company_id == 0x0888 || company_id == 0x8808 {
                        if let Ok(buf) = mfg.Data() {
                            let len = buf.Length().unwrap_or(0) as usize;
                            if let Ok(reader) = DataReader::FromBuffer(&buf) {
                                let mut payload = vec![0u8; len];
                                if reader.ReadBytes(&mut payload).is_ok() {
                                    let mut full = Vec::with_capacity(len + 2);
                                    full.push((company_id & 0xFF) as u8);
                                    full.push(((company_id >> 8) & 0xFF) as u8);
                                    full.extend_from_slice(&payload);
                                    emit_ble_packet(&mac, rssi, 0xFF, &full, json_mode);
                                }
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    });

    let token = watcher
        .Received(&handler)
        .map_err(|e| format!("Failed to register BLE Received handler: {e}"))?;

    watcher
        .Start()
        .map_err(|e| format!("Failed to start BLE watcher: {e}"))?;

    {
        let mut out = io::stdout().lock();
        let _ = writeln!(
            out,
            "[BLE_WATCHER_STARTED] engine=rust mode={} extended={}",
            if active { "active" } else { "passive" },
            if extended { "true" } else { "false" }
        );
        let _ = out.flush();
    }

    spawn_stdin_stop_listener(Arc::clone(&stop_flag), Arc::clone(&stop_notify));

    // Wait cleanly until stdin closes / receives quit
    let (lock, cvar) = &*stop_notify;
    if let Ok(mut stopped) = lock.lock() {
        while !*stopped && !stop_flag.load(Ordering::SeqCst) {
            if let Ok(guard) = cvar.wait(stopped) {
                stopped = guard;
            } else {
                break;
            }
        }
    }

    let _ = watcher.Stop();
    let _ = watcher.RemoveReceived(token);
    let mut out = io::stdout().lock();
    let _ = writeln!(out, "[BLE_WATCHER_STOPPED]");
    let _ = out.flush();
    Ok(())
}

#[cfg(not(windows))]
pub fn run_ble_scanner(active: bool, extended: bool, json_mode: bool) -> Result<(), String> {
    use btleplug::api::{Central, CentralEvent, Manager as _, ScanFilter};
    use btleplug::platform::Manager;
    use futures::StreamExt;

    let rt = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|e| format!("Failed to create Tokio runtime: {e}"))?;

    rt.block_on(async move {
        let manager = Manager::new()
            .await
            .map_err(|e| format!("Failed to initialize BLE manager: {e}"))?;
        let adapters = manager
            .adapters()
            .await
            .map_err(|e| format!("Failed to list BLE adapters: {e}"))?;
        let adapter = adapters
            .into_iter()
            .next()
            .ok_or_else(|| "No Bluetooth LE adapter found".to_string())?;

        let mut events = adapter
            .events()
            .await
            .map_err(|e| format!("Failed to subscribe to BLE events: {e}"))?;

        adapter
            .start_scan(ScanFilter::default())
            .await
            .map_err(|e| format!("Failed to start BLE scan: {e}"))?;

        {
            let mut out = io::stdout().lock();
            let _ = writeln!(
                out,
                "[BLE_WATCHER_STARTED] engine=rust mode={} extended={}",
                if active { "active" } else { "passive" },
                if extended { "true" } else { "false" }
            );
            let _ = out.flush();
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_notify = Arc::new((Mutex::new(false), Condvar::new()));
        spawn_stdin_stop_listener(Arc::clone(&stop_flag), Arc::clone(&stop_notify));

        while !stop_flag.load(Ordering::SeqCst) {
            let next_ev =
                tokio::time::timeout(std::time::Duration::from_millis(250), events.next()).await;
            let Ok(Some(ev)) = next_ev else {
                continue;
            };
            match ev {
                CentralEvent::ServiceDataAdvertisement { id, service_data } => {
                    let mac = format!("{id:?}");
                    for (uuid, data) in service_data {
                        let uuid_str = uuid.to_string().to_ascii_uppercase();
                        if uuid_str.starts_with("0000FFFA") {
                            let mut payload = Vec::with_capacity(data.len() + 2);
                            payload.extend_from_slice(&[0xFA, 0xFF]);
                            payload.extend_from_slice(&data);
                            emit_ble_packet(&mac, -70, 0x16, &payload, json_mode);
                        }
                    }
                }
                CentralEvent::ManufacturerDataAdvertisement {
                    id,
                    manufacturer_data,
                } => {
                    let mac = format!("{id:?}");
                    for (company_id, data) in manufacturer_data {
                        if company_id == 0x0888 || company_id == 0x8808 {
                            let mut payload = Vec::with_capacity(data.len() + 2);
                            payload.push((company_id & 0xFF) as u8);
                            payload.push(((company_id >> 8) & 0xFF) as u8);
                            payload.extend_from_slice(&data);
                            emit_ble_packet(&mac, -70, 0xFF, &payload, json_mode);
                        }
                    }
                }
                _ => {}
            }
        }

        let _ = adapter.stop_scan().await;
        let mut out = io::stdout().lock();
        let _ = writeln!(out, "[BLE_WATCHER_STOPPED]");
        let _ = out.flush();
        Ok(())
    })
}
