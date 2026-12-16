mod demod;
mod modes;
mod net;
mod rtlsdr;

use demod::Demodulator;
use modes::{decode_frame, AircraftTracker};
use net::TcpBroadcaster;
use std::env;
use std::fs::File;
use std::io::{self, BufRead, Read, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

fn print_usage() {
    eprintln!(
        "aalaapi-adsb v{} — Pure-Rust 1090 MHz RTL-SDR ADS-B Demodulator & Mode-S Daemon\n\
         \n\
         USAGE:\n\
           aalaapi-adsb rtlsdr [--sbs-port=30003] [--avr-port=30002] [--device=0] [--ref-lat=LAT] [--ref-lon=LON] [--stdout]\n\
           aalaapi-adsb rtl-tcp <HOST:PORT> [--sbs-port=30003] [--avr-port=30002] [--ref-lat=LAT] [--ref-lon=LON] [--stdout]\n\
           aalaapi-adsb iq-file <PATH> [--ref-lat=LAT] [--ref-lon=LON] [--sbs|--json]\n\
           aalaapi-adsb decode <AVR_HEX> [--ref-lat=LAT] [--ref-lon=LON] [--sbs]\n\
           aalaapi-adsb probe\n\
           aalaapi-adsb --version",
        env!("CARGO_PKG_VERSION")
    );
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

fn parse_flag_u16(args: &[String], prefix: &str, default_val: u16) -> u16 {
    for arg in args {
        if let Some(v) = arg.strip_prefix(prefix) {
            if let Ok(n) = v.parse::<u16>() {
                return n;
            }
        }
    }
    default_val
}

fn parse_flag_f64(args: &[String], prefix: &str) -> Option<f64> {
    for arg in args {
        if let Some(v) = arg.strip_prefix(prefix) {
            if let Ok(n) = v.parse::<f64>() {
                return Some(n);
            }
        }
    }
    None
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        print_usage();
        return ExitCode::from(2);
    }

    match args[0].as_str() {
        "--version" | "-V" | "version" => {
            println!("aalaapi-adsb {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        "--help" | "-h" | "help" => {
            print_usage();
            ExitCode::SUCCESS
        }
        "probe" => match rtlsdr::probe_devices() {
            Ok(devices) => {
                match serde_json::to_string_pretty(&devices) {
                    Ok(s) => println!("{s}"),
                    Err(e) => {
                        eprintln!("JSON error: {e}");
                        return ExitCode::FAILURE;
                    }
                }
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("[ADSB_PROBE_ERROR] {e}");
                ExitCode::FAILURE
            }
        },
        "decode" => {
            let Some(raw_arg) = args.get(1) else {
                eprintln!("Usage: aalaapi-adsb decode <AVR_HEX> [--ref-lat=LAT] [--ref-lon=LON] [--sbs]");
                return ExitCode::from(2);
            };
            let rest = &args[2..];
            let ref_lat = parse_flag_f64(rest, "--ref-lat=");
            let ref_lon = parse_flag_f64(rest, "--ref-lon=");
            let sbs_mode = rest.iter().any(|a| a == "--sbs");

            let cleaned: String = raw_arg
                .trim()
                .trim_start_matches('*')
                .trim_end_matches(';')
                .chars()
                .filter(|c| c.is_ascii_hexdigit())
                .collect();

            let bytes = match hex::decode(&cleaned) {
                Ok(b) => b,
                Err(e) => {
                    eprintln!("Invalid hex frame: {e}");
                    return ExitCode::from(2);
                }
            };
            let Some(mut frame) = decode_frame(&bytes) else {
                println!("null");
                return ExitCode::SUCCESS;
            };
            let mut tracker = AircraftTracker::new(ref_lat, ref_lon);
            let sbs_line = tracker.update(&mut frame);

            if sbs_mode {
                if let Some(line) = sbs_line {
                    println!("{line}");
                }
            } else {
                let out = serde_json::json!({
                    "frame": frame,
                    "sbs": sbs_line,
                });
                println!("{out}");
            }
            ExitCode::SUCCESS
        }
        "iq-file" => {
            let Some(path) = args.get(1) else {
                eprintln!("Usage: aalaapi-adsb iq-file <PATH> [--ref-lat=LAT] [--ref-lon=LON] [--sbs|--json]");
                return ExitCode::from(2);
            };
            let rest = &args[2..];
            let ref_lat = parse_flag_f64(rest, "--ref-lat=");
            let ref_lon = parse_flag_f64(rest, "--ref-lon=");
            let sbs_mode = rest.iter().any(|a| a == "--sbs");

            let mut file = match File::open(path) {
                Ok(f) => f,
                Err(e) => {
                    eprintln!("Failed to open IQ file {path}: {e}");
                    return ExitCode::FAILURE;
                }
            };
            let mut demod = Demodulator::new();
            let mut tracker = AircraftTracker::new(ref_lat, ref_lon);
            let mut buf = vec![0u8; 262_144];
            loop {
                match file.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        demod.process_iq(&buf[..n], |mut frame| {
                            let sbs = tracker.update(&mut frame);
                            if sbs_mode {
                                if let Some(line) = sbs {
                                    println!("{line}");
                                }
                            } else if let Ok(s) = serde_json::to_string(&frame) {
                                println!("{s}");
                            }
                        });
                    }
                    Err(e) => {
                        eprintln!("Read error: {e}");
                        return ExitCode::FAILURE;
                    }
                }
            }
            ExitCode::SUCCESS
        }
        "rtlsdr" => {
            let rest = &args[1..];
            let sbs_port = parse_flag_u16(rest, "--sbs-port=", 30003);
            let avr_port = parse_flag_u16(rest, "--avr-port=", 30002);
            let device_idx = parse_flag_u16(rest, "--device=", 0) as usize;
            let ref_lat = parse_flag_f64(rest, "--ref-lat=");
            let ref_lon = parse_flag_f64(rest, "--ref-lon=");
            let emit_stdout = rest.iter().any(|a| a == "--stdout");

            let stop_flag = Arc::new(AtomicBool::new(false));
            spawn_stdin_stop_listener(Arc::clone(&stop_flag));

            let sdr = match rtlsdr::RtlSdr::open_for_adsb(device_idx) {
                Ok(s) => s,
                Err(e) => {
                    eprintln!("[ADSB_DAEMON_ERROR] {e}");
                    return ExitCode::FAILURE;
                }
            };

            let sbs_srv = if sbs_port > 0 {
                match TcpBroadcaster::bind(&format!("0.0.0.0:{sbs_port}"), Arc::clone(&stop_flag)) {
                    Ok(b) => Some(b),
                    Err(e) => {
                        eprintln!("[ADSB_DAEMON_ERROR] {e}");
                        return ExitCode::FAILURE;
                    }
                }
            } else {
                None
            };

            let avr_srv = if avr_port > 0 {
                TcpBroadcaster::bind(&format!("0.0.0.0:{avr_port}"), Arc::clone(&stop_flag)).ok()
            } else {
                None
            };

            {
                let mut out = io::stdout().lock();
                let _ = writeln!(
                    out,
                    "[ADSB_DAEMON_STARTED] engine=rust tuner={} sbs_port={} avr_port={}",
                    sdr.tuner, sbs_port, avr_port
                );
                let _ = out.flush();
            }

            let mut demod = Demodulator::new();
            let mut tracker = AircraftTracker::new(ref_lat, ref_lon);
            let stream_res = sdr.stream_iq(&stop_flag, |chunk| {
                demod.process_iq(chunk, |mut frame| {
                    if let Some(ref avr) = avr_srv {
                        avr.broadcast_line(&format!("*{};", frame.raw_hex));
                    }
                    if let Some(sbs_line) = tracker.update(&mut frame) {
                        if let Some(ref sbs) = sbs_srv {
                            sbs.broadcast_line(&sbs_line);
                        }
                        if emit_stdout {
                            println!("{sbs_line}");
                        }
                    }
                });
            });

            let mut out = io::stdout().lock();
            let _ = writeln!(out, "[ADSB_DAEMON_STOPPED]");
            let _ = out.flush();

            if let Err(e) = stream_res {
                eprintln!("[ADSB_DAEMON_ERROR] {e}");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        "rtl-tcp" => {
            let Some(addr) = args.get(1) else {
                eprintln!("Usage: aalaapi-adsb rtl-tcp <HOST:PORT> [--sbs-port=30003] [--avr-port=30002]");
                return ExitCode::from(2);
            };
            let rest = &args[2..];
            let sbs_port = parse_flag_u16(rest, "--sbs-port=", 30003);
            let avr_port = parse_flag_u16(rest, "--avr-port=", 30002);
            let ref_lat = parse_flag_f64(rest, "--ref-lat=");
            let ref_lon = parse_flag_f64(rest, "--ref-lon=");
            let emit_stdout = rest.iter().any(|a| a == "--stdout");

            let stop_flag = Arc::new(AtomicBool::new(false));
            spawn_stdin_stop_listener(Arc::clone(&stop_flag));

            let sbs_srv = if sbs_port > 0 {
                TcpBroadcaster::bind(&format!("0.0.0.0:{sbs_port}"), Arc::clone(&stop_flag)).ok()
            } else {
                None
            };
            let avr_srv = if avr_port > 0 {
                TcpBroadcaster::bind(&format!("0.0.0.0:{avr_port}"), Arc::clone(&stop_flag)).ok()
            } else {
                None
            };

            {
                let mut out = io::stdout().lock();
                let _ = writeln!(
                    out,
                    "[ADSB_DAEMON_STARTED] engine=rust source=rtl-tcp target={addr} sbs_port={sbs_port} avr_port={avr_port}"
                );
                let _ = out.flush();
            }

            let mut demod = Demodulator::new();
            let mut tracker = AircraftTracker::new(ref_lat, ref_lon);
            let res = net::stream_rtl_tcp(addr, &stop_flag, |chunk| {
                demod.process_iq(chunk, |mut frame| {
                    if let Some(ref avr) = avr_srv {
                        avr.broadcast_line(&format!("*{};", frame.raw_hex));
                    }
                    if let Some(sbs_line) = tracker.update(&mut frame) {
                        if let Some(ref sbs) = sbs_srv {
                            sbs.broadcast_line(&sbs_line);
                        }
                        if emit_stdout {
                            println!("{sbs_line}");
                        }
                    }
                });
            });

            let mut out = io::stdout().lock();
            let _ = writeln!(out, "[ADSB_DAEMON_STOPPED]");
            let _ = out.flush();

            if let Err(e) = res {
                eprintln!("[ADSB_DAEMON_ERROR] {e}");
                return ExitCode::FAILURE;
            }
            ExitCode::SUCCESS
        }
        other => {
            eprintln!("Unknown subcommand: {other}");
            print_usage();
            ExitCode::from(2)
        }
    }
}
