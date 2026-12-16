//! Zero-Copy RTMP Stream Registry, Sequence Header Cache, and JSON Event Emitter.

use crate::chunk::{RtmpMessage, RTMP_TYPE_AUDIO, RTMP_TYPE_DATA_AMF0, RTMP_TYPE_VIDEO};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{self, Write};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub type SubscriberId = u64;

pub struct StreamEntry {
    pub publisher_id: Option<u64>,
    pub publisher_ip: Option<String>,
    pub started_at: Option<Instant>,
    pub bytes_relayed: u64,
    pub metadata: Option<RtmpMessage>,
    pub avc_seq_header: Option<RtmpMessage>,
    pub aac_seq_header: Option<RtmpMessage>,
    pub subscribers: HashMap<SubscriberId, Sender<RtmpMessage>>,
}

impl StreamEntry {
    fn new() -> Self {
        Self {
            publisher_id: None,
            publisher_ip: None,
            started_at: None,
            bytes_relayed: 0,
            metadata: None,
            avc_seq_header: None,
            aac_seq_header: None,
            subscribers: HashMap::new(),
        }
    }
}

#[derive(Clone)]
pub struct StreamHub {
    streams: Arc<Mutex<HashMap<String, StreamEntry>>>,
}

impl StreamHub {
    pub fn new() -> Self {
        Self {
            streams: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Normalize DJI RC 2 / DJI Fly RTMP app + stream key into a clean path (default `live/stream`).
    pub fn normalize_stream_path(app: &str, key: &str) -> String {
        let clean_app = app.trim().trim_matches('/').split('?').next().unwrap_or("");
        let clean_key = key.trim().trim_matches('/').split('?').next().unwrap_or("");
        let final_app = if clean_app.is_empty() { "live" } else { clean_app };
        let final_key = if clean_key.is_empty() { "stream" } else { clean_key };
        format!("{final_app}/{final_key}")
    }

    pub fn emit_event(payload: Value) {
        let mut out = io::stdout().lock();
        let _ = writeln!(out, "{payload}");
        let _ = out.flush();
    }

    /// Register a publisher for `stream_path`. Returns `Err(active_ip)` on collision.
    pub fn register_publisher(
        &self,
        stream_path: &str,
        session_id: u64,
        remote_ip: &str,
    ) -> Result<(), String> {
        let mut map = self.streams.lock().unwrap();
        let entry = map
            .entry(stream_path.to_string())
            .or_insert_with(StreamEntry::new);

        if let Some(existing_id) = entry.publisher_id {
            if existing_id != session_id {
                let active_ip = entry
                    .publisher_ip
                    .clone()
                    .unwrap_or_else(|| "unknown".to_string());
                Self::emit_event(json!({
                    "event": "publisher_collision",
                    "streamPath": stream_path,
                    "rejectedPublisherIp": remote_ip,
                    "activePublisherIp": active_ip,
                    "message": format!("Stream '{stream_path}' is already being published by {active_ip}")
                }));
                return Err(active_ip);
            }
        }

        entry.publisher_id = Some(session_id);
        entry.publisher_ip = Some(remote_ip.to_string());
        entry.started_at = Some(Instant::now());
        entry.bytes_relayed = 0;
        entry.metadata = None;
        entry.avc_seq_header = None;
        entry.aac_seq_header = None;

        Self::emit_event(json!({
            "event": "publisher_connect",
            "streamPath": stream_path,
            "publisherIp": remote_ip
        }));
        Ok(())
    }

    pub fn unregister_publisher(&self, stream_path: &str, session_id: u64) {
        let mut map = self.streams.lock().unwrap();
        if let Some(entry) = map.get_mut(stream_path) {
            if entry.publisher_id == Some(session_id) {
                let ip = entry.publisher_ip.take().unwrap_or_default();
                entry.publisher_id = None;
                entry.started_at = None;
                Self::emit_event(json!({
                    "event": "publisher_disconnect",
                    "streamPath": stream_path,
                    "publisherIp": ip
                }));
            }
        }
    }

    /// Register a subscriber and immediately replay cached metadata + AVC/AAC sequence headers.
    pub fn register_subscriber(
        &self,
        stream_path: &str,
        sub_id: SubscriberId,
        remote_ip: &str,
        tx: Sender<RtmpMessage>,
    ) {
        let mut map = self.streams.lock().unwrap();
        let entry = map
            .entry(stream_path.to_string())
            .or_insert_with(StreamEntry::new);

        if let Some(ref meta) = entry.metadata {
            let _ = tx.send(meta.clone());
        }
        if let Some(ref avc) = entry.avc_seq_header {
            let _ = tx.send(avc.clone());
        }
        if let Some(ref aac) = entry.aac_seq_header {
            let _ = tx.send(aac.clone());
        }

        entry.subscribers.insert(sub_id, tx);
        let count = entry.subscribers.len();
        Self::emit_event(json!({
            "event": "subscriber_connect",
            "streamPath": stream_path,
            "subscriberIp": remote_ip,
            "subscriberCount": count
        }));
    }

    pub fn unregister_subscriber(&self, stream_path: &str, sub_id: SubscriberId) {
        let mut map = self.streams.lock().unwrap();
        if let Some(entry) = map.get_mut(stream_path) {
            if entry.subscribers.remove(&sub_id).is_some() {
                Self::emit_event(json!({
                    "event": "subscriber_disconnect",
                    "streamPath": stream_path,
                    "subscriberCount": entry.subscribers.len()
                }));
            }
        }
    }

    /// Zero-copy relay of an incoming audio/video/metadata RTMP message to all subscribers.
    pub fn relay_media(&self, stream_path: &str, msg: RtmpMessage) {
        let mut map = self.streams.lock().unwrap();
        let Some(entry) = map.get_mut(stream_path) else {
            return;
        };

        match msg.message_type_id {
            RTMP_TYPE_DATA_AMF0 => {
                entry.metadata = Some(msg.clone());
            }
            RTMP_TYPE_VIDEO if msg.payload.len() >= 2 => {
                if msg.payload[0] == 0x17 && msg.payload[1] == 0x00 {
                    entry.avc_seq_header = Some(msg.clone());
                }
            }
            RTMP_TYPE_AUDIO if msg.payload.len() >= 2 => {
                if (msg.payload[0] >> 4) == 10 && msg.payload[1] == 0x00 {
                    entry.aac_seq_header = Some(msg.clone());
                }
            }
            _ => {}
        }

        let payload_len = msg.payload.len() as u64;
        entry.bytes_relayed += payload_len;
        if !entry.subscribers.is_empty() {
            entry.subscribers.retain(|_, tx| tx.send(msg.clone()).is_ok());
        }
    }

    pub fn emit_stats_if_active(&self) {
        let map = self.streams.lock().unwrap();
        let mut active = Vec::new();
        for (path, entry) in map.iter() {
            if entry.publisher_id.is_some() {
                let dur = entry.started_at.map(|t| t.elapsed().as_secs()).unwrap_or(0);
                active.push(json!({
                    "path": path,
                    "publisherIp": entry.publisher_ip.clone().unwrap_or_default(),
                    "durationSec": dur,
                    "subscriberCount": entry.subscribers.len(),
                    "bytesRelayed": entry.bytes_relayed
                }));
            }
        }
        if !active.is_empty() {
            Self::emit_event(json!({
                "event": "stats",
                "activeStreams": active
            }));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::Bytes;
    use std::sync::mpsc;

    #[test]
    fn normalizes_dji_paths_and_enforces_collision() {
        assert_eq!(StreamHub::normalize_stream_path("", ""), "live/stream");
        assert_eq!(
            StreamHub::normalize_stream_path("/live/", "rc2?key=1"),
            "live/rc2"
        );

        let hub = StreamHub::new();
        assert!(hub
            .register_publisher("live/stream", 1, "192.168.1.50")
            .is_ok());
        assert!(hub
            .register_publisher("live/stream", 2, "192.168.1.51")
            .is_err());

        let seq = RtmpMessage {
            csid: 6,
            timestamp: 0,
            message_type_id: RTMP_TYPE_VIDEO,
            message_stream_id: 1,
            payload: Bytes::from_static(&[0x17, 0x00, 0x00, 0x00, 0x00, 0x01, 0x64]),
        };
        hub.relay_media("live/stream", seq.clone());

        let (tx, rx) = mpsc::channel();
        hub.register_subscriber("live/stream", 10, "127.0.0.1", tx);
        let received = rx
            .try_recv()
            .expect("late subscriber should receive cached AVC header");
        assert_eq!(received.payload, seq.payload);
    }
}
