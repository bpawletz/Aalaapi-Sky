//! Native Multi-Threaded RTMP 1.0 Per-Connection Session State Machine.

use crate::amf0::{self, make_object, Amf0Value};
use crate::chunk::{
    write_message, ChunkParser, RtmpMessage, RTMP_TYPE_AUDIO, RTMP_TYPE_DATA_AMF0,
    RTMP_TYPE_INVOKE_AMF0, RTMP_TYPE_SET_CHUNK_SIZE, RTMP_TYPE_SET_PEER_BANDWIDTH,
    RTMP_TYPE_USER_CONTROL, RTMP_TYPE_VIDEO, RTMP_TYPE_WINDOW_ACK_SIZE,
};
use crate::hub::StreamHub;
use bytes::{Bytes, BytesMut};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::mpsc::{self, Sender};
use std::thread;

const OUT_CHUNK_SIZE: usize = 4096;

pub fn handle_connection(
    mut stream: TcpStream,
    session_id: u64,
    remote_ip: String,
    hub: StreamHub,
) {
    let _ = stream.set_nodelay(true);

    // 1. RTMP 1.0 Handshake: C0 (1) + C1 (1536) -> S0 (1) + S1 (1536) + S2 (1536) -> C2 (1536)
    let mut c0c1 = vec![0u8; 1537];
    if stream.read_exact(&mut c0c1).is_err() || c0c1[0] != 0x03 {
        return;
    }

    let mut s0s1s2 = vec![0u8; 3073];
    s0s1s2[0] = 0x03;
    s0s1s2[1537..3073].copy_from_slice(&c0c1[1..1537]);
    if stream.write_all(&s0s1s2).is_err() {
        return;
    }

    let mut c2 = vec![0u8; 1536];
    if stream.read_exact(&mut c2).is_err() {
        return;
    }

    let Ok(mut writer) = stream.try_clone() else {
        return;
    };
    let (out_tx, out_rx) = mpsc::channel::<RtmpMessage>();

    let writer_thread = thread::spawn(move || {
        let mut out_chunk_size = 128usize;
        while let Ok(msg) = out_rx.recv() {
            let wire = write_message(&msg, out_chunk_size);
            if writer.write_all(&wire).is_err() {
                break;
            }
            if msg.message_type_id == RTMP_TYPE_SET_CHUNK_SIZE && msg.payload.len() >= 4 {
                let sz = u32::from_be_bytes([
                    msg.payload[0] & 0x7F,
                    msg.payload[1],
                    msg.payload[2],
                    msg.payload[3],
                ]) as usize;
                if (128..=65_536).contains(&sz) {
                    out_chunk_size = sz;
                }
            }
        }
    });

    let mut parser = ChunkParser::new();
    let mut read_buf = BytesMut::with_capacity(65_536);
    let mut app_name = String::from("live");
    let mut publishing_path: Option<String> = None;
    let mut subscribing_path: Option<String> = None;

    let mut tmp = vec![0u8; 32_768];
    loop {
        match stream.read(&mut tmp) {
            Ok(0) => break,
            Ok(n) => {
                read_buf.extend_from_slice(&tmp[..n]);
                let messages = parser.parse(&mut read_buf);
                for msg in messages {
                    match msg.message_type_id {
                        RTMP_TYPE_INVOKE_AMF0 => {
                            let vals = amf0::decode_all(&msg.payload);
                            let Some(cmd) = vals.first().and_then(|v| v.as_str()) else {
                                continue;
                            };
                            let tx_id = vals.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);

                            match cmd {
                                "connect" => {
                                    if let Some(obj) = vals.get(2).and_then(|v| v.as_object()) {
                                        if let Some(a) = obj.get("app").and_then(|v| v.as_str()) {
                                            app_name = a.to_string();
                                        }
                                    }
                                    send_control_setup(&out_tx);
                                    let props = make_object(&[
                                        ("fmsVer", Amf0Value::String("FMS/3,0,1,123".to_string())),
                                        ("capabilities", Amf0Value::Number(31.0)),
                                    ]);
                                    let info = make_object(&[
                                        ("level", Amf0Value::String("status".to_string())),
                                        (
                                            "code",
                                            Amf0Value::String(
                                                "NetConnection.Connect.Success".to_string(),
                                            ),
                                        ),
                                        (
                                            "description",
                                            Amf0Value::String("Connection succeeded.".to_string()),
                                        ),
                                        ("objectEncoding", Amf0Value::Number(0.0)),
                                    ]);
                                    send_amf0_cmd(
                                        &out_tx,
                                        3,
                                        0,
                                        &[
                                            Amf0Value::String("_result".to_string()),
                                            Amf0Value::Number(tx_id),
                                            props,
                                            info,
                                        ],
                                    );
                                }
                                "releaseStream" | "FCPublish" | "FCUnpublish" => {
                                    send_amf0_cmd(
                                        &out_tx,
                                        3,
                                        0,
                                        &[
                                            Amf0Value::String("_result".to_string()),
                                            Amf0Value::Number(tx_id),
                                            Amf0Value::Null,
                                            Amf0Value::Undefined,
                                        ],
                                    );
                                }
                                "createStream" => {
                                    send_amf0_cmd(
                                        &out_tx,
                                        3,
                                        0,
                                        &[
                                            Amf0Value::String("_result".to_string()),
                                            Amf0Value::Number(tx_id),
                                            Amf0Value::Null,
                                            Amf0Value::Number(1.0),
                                        ],
                                    );
                                }
                                "publish" => {
                                    let key = vals.get(3).and_then(|v| v.as_str()).unwrap_or("");
                                    let full_path =
                                        StreamHub::normalize_stream_path(&app_name, key);
                                    match hub.register_publisher(&full_path, session_id, &remote_ip)
                                    {
                                        Ok(()) => {
                                            publishing_path = Some(full_path.clone());
                                            send_on_status(
                                                &out_tx,
                                                1,
                                                "status",
                                                "NetStream.Publish.Start",
                                                &format!("Publishing {full_path}"),
                                            );
                                        }
                                        Err(active_ip) => {
                                            send_on_status(
                                                &out_tx,
                                                1,
                                                "error",
                                                "NetStream.Publish.BadName",
                                                &format!("Stream busy by {active_ip}"),
                                            );
                                        }
                                    }
                                }
                                "play" => {
                                    let key = vals.get(3).and_then(|v| v.as_str()).unwrap_or("");
                                    let full_path =
                                        StreamHub::normalize_stream_path(&app_name, key);
                                    let _ = out_tx.send(RtmpMessage {
                                        csid: 2,
                                        timestamp: 0,
                                        message_type_id: RTMP_TYPE_USER_CONTROL,
                                        message_stream_id: 0,
                                        payload: Bytes::from_static(&[
                                            0x00, 0x00, 0x00, 0x00, 0x00, 0x01,
                                        ]),
                                    });
                                    send_on_status(
                                        &out_tx,
                                        1,
                                        "status",
                                        "NetStream.Play.Reset",
                                        &format!("Resetting {full_path}"),
                                    );
                                    send_on_status(
                                        &out_tx,
                                        1,
                                        "status",
                                        "NetStream.Play.Start",
                                        &format!("Playing {full_path}"),
                                    );
                                    subscribing_path = Some(full_path.clone());
                                    hub.register_subscriber(
                                        &full_path,
                                        session_id,
                                        &remote_ip,
                                        out_tx.clone(),
                                    );
                                }
                                "deleteStream" => {
                                    if let Some(ref path) = publishing_path.take() {
                                        hub.unregister_publisher(path, session_id);
                                    }
                                    if let Some(ref path) = subscribing_path.take() {
                                        hub.unregister_subscriber(path, session_id);
                                    }
                                }
                                _ => {}
                            }
                        }
                        RTMP_TYPE_VIDEO | RTMP_TYPE_AUDIO | RTMP_TYPE_DATA_AMF0 => {
                            if let Some(ref path) = publishing_path {
                                hub.relay_media(path, msg);
                            }
                        }
                        _ => {}
                    }
                }
            }
            Err(_) => break,
        }
    }

    if let Some(ref path) = publishing_path {
        hub.unregister_publisher(path, session_id);
    }
    if let Some(ref path) = subscribing_path {
        hub.unregister_subscriber(path, session_id);
    }
    drop(out_tx);
    let _ = writer_thread.join();
}

fn send_control_setup(tx: &Sender<RtmpMessage>) {
    let _ = tx.send(RtmpMessage {
        csid: 2,
        timestamp: 0,
        message_type_id: RTMP_TYPE_WINDOW_ACK_SIZE,
        message_stream_id: 0,
        payload: Bytes::from(2_500_000u32.to_be_bytes().to_vec()),
    });
    let mut bw = Vec::with_capacity(5);
    bw.extend_from_slice(&2_500_000u32.to_be_bytes());
    bw.push(2);
    let _ = tx.send(RtmpMessage {
        csid: 2,
        timestamp: 0,
        message_type_id: RTMP_TYPE_SET_PEER_BANDWIDTH,
        message_stream_id: 0,
        payload: Bytes::from(bw),
    });
    let _ = tx.send(RtmpMessage {
        csid: 2,
        timestamp: 0,
        message_type_id: RTMP_TYPE_SET_CHUNK_SIZE,
        message_stream_id: 0,
        payload: Bytes::from((OUT_CHUNK_SIZE as u32).to_be_bytes().to_vec()),
    });
}

fn send_amf0_cmd(tx: &Sender<RtmpMessage>, csid: u32, stream_id: u32, values: &[Amf0Value]) {
    let encoded = amf0::encode_all(values);
    let _ = tx.send(RtmpMessage {
        csid,
        timestamp: 0,
        message_type_id: RTMP_TYPE_INVOKE_AMF0,
        message_stream_id: stream_id,
        payload: Bytes::from(encoded),
    });
}

fn send_on_status(
    tx: &Sender<RtmpMessage>,
    stream_id: u32,
    level: &str,
    code: &str,
    description: &str,
) {
    let info = make_object(&[
        ("level", Amf0Value::String(level.to_string())),
        ("code", Amf0Value::String(code.to_string())),
        ("description", Amf0Value::String(description.to_string())),
    ]);
    send_amf0_cmd(
        tx,
        5,
        stream_id,
        &[
            Amf0Value::String("onStatus".to_string()),
            Amf0Value::Number(0.0),
            Amf0Value::Null,
            info,
        ],
    );
}
