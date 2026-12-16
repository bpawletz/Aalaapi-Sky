mod ble;
mod odid;
mod wifi;

use odid::parse_remote_id_payload;
use std::env;
use std::process::ExitCode;

fn print_usage() {
    eprintln!(
        "aalaapi-remote-id v{} — Native Rust Remote ID Scanner & ASTM F3411 Decoder\n\
         \n\
         USAGE:\n\
           aalaapi-remote-id ble [--active|--passive] [--extended|--no-extended] [--json]\n\
           aalaapi-remote-id wifi [--active-scan|--passive] [--interval=<ms>] [--json]\n\
           aalaapi-remote-id decode <HEX_PAYLOAD> [--type=<16|FF>]\n\
           aalaapi-remote-id --version",
        env!("CARGO_PKG_VERSION")
    );
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        print_usage();
        return ExitCode::from(2);
    }

    match args[0].as_str() {
        "--version" | "-V" | "version" => {
            println!("aalaapi-remote-id {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        "--help" | "-h" | "help" => {
            print_usage();
            ExitCode::SUCCESS
        }
        "ble" => {
            let mut active = false;
            let mut extended = false;
            let mut json_mode = false;
            for arg in &args[1..] {
                match arg.to_ascii_lowercase().as_str() {
                    "--active" => active = true,
                    "--passive" => active = false,
                    "--extended" => extended = true,
                    "--no-extended" => extended = false,
                    "--json" => json_mode = true,
                    _ => {}
                }
            }
            if let Err(err) = ble::run_ble_scanner(active, extended, json_mode) {
                eprintln!("[BLE_SCANNER_ERROR] {err}");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        "wifi" => {
            let mut active = false;
            let mut interval_ms: u64 = 15_000;
            let mut json_mode = false;
            for arg in &args[1..] {
                let lower = arg.to_ascii_lowercase();
                if lower == "--active-scan" || lower == "--active" {
                    active = true;
                } else if lower == "--passive" {
                    active = false;
                } else if lower == "--json" {
                    json_mode = true;
                } else if let Some(val) = lower.strip_prefix("--interval=") {
                    if let Ok(parsed) = val.parse::<u64>() {
                        interval_ms = parsed.clamp(3500, 300_000);
                    }
                }
            }
            if let Err(err) = wifi::run_wifi_scanner(active, interval_ms, json_mode) {
                eprintln!("[WIFI_SCANNER_ERROR] {err}");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        "decode" => {
            let Some(hex_arg) = args.get(1) else {
                eprintln!("Missing hex payload argument. Usage: aalaapi-remote-id decode <HEX> [--type=<16|FF>]");
                return ExitCode::from(2);
            };
            let mut data_type: Option<u8> = None;
            for arg in &args[2..] {
                if let Some(val) = arg.strip_prefix("--type=") {
                    data_type = u8::from_str_radix(val.trim_start_matches("0x"), 16).ok();
                }
            }
            let cleaned: String = hex_arg
                .chars()
                .filter(|c| !c.is_whitespace() && *c != ':' && *c != '-')
                .collect();
            let bytes = match hex::decode(&cleaned) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Invalid hex payload: {e}");
                    return ExitCode::from(2);
                }
            };
            let msgs = parse_remote_id_payload(&bytes, data_type);
            match serde_json::to_string(&msgs) {
                Ok(json_str) => {
                    println!("{json_str}");
                    ExitCode::SUCCESS
                }
                Err(e) => {
                    eprintln!("JSON serialization failed: {e}");
                    ExitCode::FAILURE
                }
            }
        }
        other => {
            eprintln!("Unknown subcommand: {other}");
            print_usage();
            ExitCode::from(2)
        }
    }
}
