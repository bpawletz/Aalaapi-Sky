//! Multi-Client SBS-1 (:30003) & AVR (:30002) TCP Broadcaster and `rtl_tcp` Client.

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

#[derive(Clone)]
pub struct TcpBroadcaster {
    clients: Arc<Mutex<Vec<TcpStream>>>,
}

impl TcpBroadcaster {
    pub fn bind(bind_addr: &str, stop_flag: Arc<AtomicBool>) -> Result<Self, String> {
        let listener = TcpListener::bind(bind_addr)
            .map_err(|e| format!("Failed to bind TCP listener on {bind_addr}: {e}"))?;
        listener
            .set_nonblocking(true)
            .map_err(|e| format!("Failed to set non-blocking on {bind_addr}: {e}"))?;

        let clients: Arc<Mutex<Vec<TcpStream>>> = Arc::new(Mutex::new(Vec::new()));
        let clients_bg = Arc::clone(&clients);

        thread::spawn(move || {
            while !stop_flag.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _addr)) => {
                        let _ = stream.set_nodelay(true);
                        let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
                        if let Ok(mut list) = clients_bg.lock() {
                            list.push(stream);
                        }
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(50));
                    }
                    Err(_) => {
                        thread::sleep(Duration::from_millis(100));
                    }
                }
            }
        });

        Ok(Self { clients })
    }

    pub fn broadcast_line(&self, line: &str) {
        let payload = format!("{line}\r\n");
        let bytes = payload.as_bytes();
        if let Ok(mut list) = self.clients.lock() {
            list.retain_mut(|stream| stream.write_all(bytes).is_ok());
        }
    }
}

/// Connect to a remote `rtl_tcp` server (e.g. Raspberry Pi or Android Aalaapi Comms),
/// configure 1090 MHz @ 2.0 MSPS, and stream 8-bit IQ chunks.
pub fn stream_rtl_tcp<F>(
    addr: &str,
    stop_flag: &AtomicBool,
    mut on_chunk: F,
) -> Result<(), String>
where
    F: FnMut(&[u8]),
{
    let mut stream =
        TcpStream::connect(addr).map_err(|e| format!("Failed to connect to rtl_tcp {addr}: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));

    // Read 12-byte RTL0 dongle header
    let mut header = [0u8; 12];
    let _ = stream.read_exact(&mut header);

    // Send standard 5-byte rtl_tcp commands: [cmd: u8, param: u32 BE]
    let send_cmd = |s: &mut TcpStream, cmd: u8, param: u32| -> Result<(), String> {
        let mut buf = [0u8; 5];
        buf[0] = cmd;
        buf[1..5].copy_from_slice(&param.to_be_bytes());
        s.write_all(&buf)
            .map_err(|e| format!("rtl_tcp command 0x{cmd:02X} failed: {e}"))
    };

    send_cmd(&mut stream, 0x01, 1_090_000_000)?; // Frequency: 1090 MHz
    send_cmd(&mut stream, 0x02, 2_000_000)?; // Sample rate: 2.0 MSPS
    send_cmd(&mut stream, 0x03, 0)?; // Gain mode: auto/max
    send_cmd(&mut stream, 0x08, 1)?; // AGC on

    let mut buf = vec![0u8; 65_536];
    while !stop_flag.load(Ordering::SeqCst) {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => on_chunk(&buf[..n]),
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut =>
            {
                continue;
            }
            Err(e) => return Err(format!("rtl_tcp read error: {e}")),
        }
    }
    Ok(())
}
