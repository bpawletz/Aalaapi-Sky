mod amf0;
mod chunk;
mod hub;
mod session;

use hub::StreamHub;
use serde_json::json;
use std::env;
use std::io::{self, BufRead};
use std::net::TcpListener;
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

fn print_usage() {
    eprintln!(
        "aalaapi-rtmp v{} — Zero-Copy Native Rust RTMP 1.0 Ingest & Relay Server\n\
         \n\
         USAGE:\n\
           aalaapi-rtmp [--host=0.0.0.0] [--port=1935]\n\
           aalaapi-rtmp --version",
        env!("CARGO_PKG_VERSION")
    );
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let mut host = "0.0.0.0".to_string();
    let mut port: u16 = 1935;

    for arg in &args {
        if arg == "--version" || arg == "-V" {
            println!("aalaapi-rtmp {}", env!("CARGO_PKG_VERSION"));
            return ExitCode::SUCCESS;
        }
        if arg == "--help" || arg == "-h" {
            print_usage();
            return ExitCode::SUCCESS;
        }
        if let Some(h) = arg.strip_prefix("--host=") {
            host = h.to_string();
        } else if let Some(p) = arg.strip_prefix("--port=") {
            if let Ok(parsed) = p.parse::<u16>() {
                port = parsed;
            }
        }
    }

    let bind_addr = format!("{host}:{port}");
    let listener = match TcpListener::bind(&bind_addr) {
        Ok(l) => l,
        Err(e) => {
            StreamHub::emit_event(json!({
                "event": "error",
                "message": format!("Failed to bind RTMP server on {bind_addr}: {e}")
            }));
            return ExitCode::FAILURE;
        }
    };
    let _ = listener.set_nonblocking(true);

    let bound_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);
    StreamHub::emit_event(json!({
        "event": "listening",
        "host": host,
        "port": bound_port,
        "engine": "rust"
    }));

    let stop_flag = Arc::new(AtomicBool::new(false));
    let stop_stdin = Arc::clone(&stop_flag);
    thread::spawn(move || {
        let stdin = io::stdin();
        for line_res in stdin.lock().lines() {
            match line_res {
                Ok(line) => {
                    let t = line.trim();
                    if t.eq_ignore_ascii_case("quit") || t.eq_ignore_ascii_case("exit") {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
        stop_stdin.store(true, Ordering::SeqCst);
    });

    let hub = StreamHub::new();
    let stats_hub = hub.clone();
    let stop_stats = Arc::clone(&stop_flag);
    thread::spawn(move || {
        while !stop_stats.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_secs(1));
            if !stop_stats.load(Ordering::SeqCst) {
                stats_hub.emit_stats_if_active();
            }
        }
    });

    let next_id = AtomicU64::new(1);
    while !stop_flag.load(Ordering::SeqCst) {
        match listener.accept() {
            Ok((socket, addr)) => {
                let _ = socket.set_nonblocking(false);
                let sid = next_id.fetch_add(1, Ordering::Relaxed);
                let remote_ip = addr.ip().to_string();
                let conn_hub = hub.clone();
                thread::spawn(move || {
                    session::handle_connection(socket, sid, remote_ip, conn_hub);
                });
            }
            Err(ref e) if e.kind() == io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(25));
            }
            Err(_) => {
                thread::sleep(Duration::from_millis(50));
            }
        }
    }

    StreamHub::emit_event(json!({ "event": "stopped" }));
    ExitCode::SUCCESS
}
