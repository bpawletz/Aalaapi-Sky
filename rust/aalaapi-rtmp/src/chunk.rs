//! RTMP 1.0 Chunk Stream Parser & Zero-Copy Writer.

use bytes::{BufMut, Bytes, BytesMut};
use std::collections::HashMap;

pub const RTMP_TYPE_SET_CHUNK_SIZE: u8 = 1;
pub const RTMP_TYPE_ABORT: u8 = 2;
pub const RTMP_TYPE_ACK: u8 = 3;
pub const RTMP_TYPE_USER_CONTROL: u8 = 4;
pub const RTMP_TYPE_WINDOW_ACK_SIZE: u8 = 5;
pub const RTMP_TYPE_SET_PEER_BANDWIDTH: u8 = 6;
pub const RTMP_TYPE_AUDIO: u8 = 8;
pub const RTMP_TYPE_VIDEO: u8 = 9;
pub const RTMP_TYPE_DATA_AMF0: u8 = 18;
pub const RTMP_TYPE_INVOKE_AMF0: u8 = 20;

#[derive(Debug, Clone)]
pub struct RtmpMessage {
    pub csid: u32,
    pub timestamp: u32,
    pub message_type_id: u8,
    pub message_stream_id: u32,
    pub payload: Bytes,
}

#[derive(Debug, Default)]
struct ChunkState {
    timestamp: u32,
    timestamp_delta: u32,
    message_length: usize,
    message_type_id: u8,
    message_stream_id: u32,
    has_ext_timestamp: bool,
    buffer: BytesMut,
}

pub struct ChunkParser {
    pub in_chunk_size: usize,
    streams: HashMap<u32, ChunkState>,
}

impl ChunkParser {
    pub fn new() -> Self {
        Self {
            in_chunk_size: 128,
            streams: HashMap::new(),
        }
    }

    /// Consume as many complete RTMP messages as available from `buf`.
    pub fn parse(&mut self, buf: &mut BytesMut) -> Vec<RtmpMessage> {
        let mut messages = Vec::new();
        loop {
            if buf.is_empty() {
                break;
            }
            let first = buf[0];
            let fmt = (first >> 6) & 0x03;
            let mut csid = (first & 0x3F) as u32;
            let mut header_len = 1usize;

            if csid == 0 {
                if buf.len() < 2 {
                    break;
                }
                csid = (buf[1] as u32) + 64;
                header_len = 2;
            } else if csid == 1 {
                if buf.len() < 3 {
                    break;
                }
                csid = ((buf[2] as u32) << 8) + (buf[1] as u32) + 64;
                header_len = 3;
            }

            let msg_hdr_len = match fmt {
                0 => 11,
                1 => 7,
                2 => 3,
                _ => 0,
            };
            if buf.len() < header_len + msg_hdr_len {
                break;
            }

            let hdr = &buf[header_len..header_len + msg_hdr_len];
            let prev = self.streams.entry(csid).or_default();

            let mut ts_field: u32 = 0;
            let mut needs_ext_ts = false;
            match fmt {
                0 => {
                    ts_field = ((hdr[0] as u32) << 16) | ((hdr[1] as u32) << 8) | (hdr[2] as u32);
                    needs_ext_ts = ts_field == 0xFF_FFFF;
                }
                1 => {
                    ts_field = ((hdr[0] as u32) << 16) | ((hdr[1] as u32) << 8) | (hdr[2] as u32);
                    needs_ext_ts = ts_field == 0xFF_FFFF;
                }
                2 => {
                    ts_field = ((hdr[0] as u32) << 16) | ((hdr[1] as u32) << 8) | (hdr[2] as u32);
                    needs_ext_ts = ts_field == 0xFF_FFFF;
                }
                _ => {
                    needs_ext_ts = prev.has_ext_timestamp;
                }
            }

            let ext_ts_len = if needs_ext_ts { 4 } else { 0 };
            let total_hdr_len = header_len + msg_hdr_len + ext_ts_len;
            if buf.len() < total_hdr_len {
                break;
            }

            let expected_msg_len = match fmt {
                0 | 1 => {
                    (((hdr[3] as usize) << 16) | ((hdr[4] as usize) << 8) | (hdr[5] as usize))
                }
                _ => prev.message_length,
            };

            let remaining = expected_msg_len.saturating_sub(prev.buffer.len());
            let chunk_bytes = remaining.min(self.in_chunk_size);
            if buf.len() < total_hdr_len + chunk_bytes {
                break;
            }

            // Commit header updates now that the full chunk is present
            let ext_ts = if needs_ext_ts {
                let e = &buf[header_len + msg_hdr_len..total_hdr_len];
                u32::from_be_bytes([e[0], e[1], e[2], e[3]])
            } else {
                ts_field
            };

            match fmt {
                0 => {
                    prev.timestamp = ext_ts;
                    prev.timestamp_delta = 0;
                    prev.message_length = expected_msg_len;
                    prev.message_type_id = hdr[6];
                    prev.message_stream_id =
                        u32::from_le_bytes([hdr[7], hdr[8], hdr[9], hdr[10]]);
                    prev.has_ext_timestamp = needs_ext_ts;
                    prev.buffer.clear();
                }
                1 => {
                    prev.timestamp_delta = ext_ts;
                    prev.timestamp = prev.timestamp.wrapping_add(ext_ts);
                    prev.message_length = expected_msg_len;
                    prev.message_type_id = hdr[6];
                    prev.has_ext_timestamp = needs_ext_ts;
                    prev.buffer.clear();
                }
                2 => {
                    prev.timestamp_delta = ext_ts;
                    prev.timestamp = prev.timestamp.wrapping_add(ext_ts);
                    prev.has_ext_timestamp = needs_ext_ts;
                }
                _ => {
                    if prev.buffer.is_empty() {
                        prev.timestamp = prev.timestamp.wrapping_add(prev.timestamp_delta);
                    }
                }
            }

            let _ = buf.split_to(total_hdr_len);
            let chunk_data = buf.split_to(chunk_bytes);
            prev.buffer.extend_from_slice(&chunk_data);

            if prev.buffer.len() >= prev.message_length {
                let payload = prev.buffer.split_to(prev.message_length).freeze();
                let msg = RtmpMessage {
                    csid,
                    timestamp: prev.timestamp,
                    message_type_id: prev.message_type_id,
                    message_stream_id: prev.message_stream_id,
                    payload,
                };
                if msg.message_type_id == RTMP_TYPE_SET_CHUNK_SIZE && msg.payload.len() >= 4 {
                    let next_size = u32::from_be_bytes([
                        msg.payload[0] & 0x7F,
                        msg.payload[1],
                        msg.payload[2],
                        msg.payload[3],
                    ]) as usize;
                    if (1..=65_536).contains(&next_size) {
                        self.in_chunk_size = next_size;
                    }
                }
                messages.push(msg);
            }
        }
        messages
    }
}

/// Serialize an RTMP message into chunked wire bytes using `out_chunk_size`.
pub fn write_message(msg: &RtmpMessage, out_chunk_size: usize) -> Bytes {
    let chunk_size = out_chunk_size.max(128);
    let len = msg.payload.len();
    let num_chunks = (len + chunk_size - 1) / chunk_size.max(1);
    let mut out = BytesMut::with_capacity(len + num_chunks * 16 + 16);

    let mut offset = 0usize;
    let mut first = true;
    loop {
        let fmt: u8 = if first { 0 } else { 3 };
        if msg.csid < 64 {
            out.put_u8((fmt << 6) | (msg.csid as u8));
        } else if msg.csid < 320 {
            out.put_u8(fmt << 6);
            out.put_u8((msg.csid - 64) as u8);
        } else {
            out.put_u8((fmt << 6) | 1);
            let v = msg.csid - 64;
            out.put_u8((v & 0xFF) as u8);
            out.put_u8(((v >> 8) & 0xFF) as u8);
        }

        let ext_ts = msg.timestamp >= 0xFF_FFFF;
        if first {
            let ts_hdr = if ext_ts { 0xFF_FFFF } else { msg.timestamp };
            out.put_u8(((ts_hdr >> 16) & 0xFF) as u8);
            out.put_u8(((ts_hdr >> 8) & 0xFF) as u8);
            out.put_u8((ts_hdr & 0xFF) as u8);
            out.put_u8(((len >> 16) & 0xFF) as u8);
            out.put_u8(((len >> 8) & 0xFF) as u8);
            out.put_u8((len & 0xFF) as u8);
            out.put_u8(msg.message_type_id);
            out.put_u32_le(msg.message_stream_id);
            if ext_ts {
                out.put_u32(msg.timestamp);
            }
            first = false;
        } else if ext_ts {
            out.put_u32(msg.timestamp);
        }

        let end = (offset + chunk_size).min(len);
        out.extend_from_slice(&msg.payload[offset..end]);
        offset = end;
        if offset >= len {
            break;
        }
    }
    out.freeze()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_multi_chunk_video_payload() {
        let payload = Bytes::from(vec![0x17u8; 512]);
        let msg = RtmpMessage {
            csid: 6,
            timestamp: 12345,
            message_type_id: RTMP_TYPE_VIDEO,
            message_stream_id: 1,
            payload: payload.clone(),
        };
        let wire = write_message(&msg, 128);
        let mut buf = BytesMut::from(&wire[..]);
        let mut parser = ChunkParser::new();
        let parsed = parser.parse(&mut buf);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].timestamp, 12345);
        assert_eq!(parsed[0].message_type_id, RTMP_TYPE_VIDEO);
        assert_eq!(parsed[0].payload, payload);
    }
}
