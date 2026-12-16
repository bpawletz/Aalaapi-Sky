//! AMF0 Serializer & Deserializer for RTMP 1.0 Command and Metadata Payloads.

use std::collections::BTreeMap;

pub const AMF0_NUMBER: u8 = 0x00;
pub const AMF0_BOOLEAN: u8 = 0x01;
pub const AMF0_STRING: u8 = 0x02;
pub const AMF0_OBJECT: u8 = 0x03;
pub const AMF0_NULL: u8 = 0x05;
pub const AMF0_UNDEFINED: u8 = 0x06;
pub const AMF0_ECMA_ARRAY: u8 = 0x08;
pub const AMF0_OBJECT_END: u8 = 0x09;
pub const AMF0_STRICT_ARRAY: u8 = 0x0A;
pub const AMF0_LONG_STRING: u8 = 0x0C;

#[derive(Debug, Clone, PartialEq)]
pub enum Amf0Value {
    Number(f64),
    Boolean(bool),
    String(String),
    Object(BTreeMap<String, Amf0Value>),
    Null,
    Undefined,
    Array(Vec<Amf0Value>),
}

impl Amf0Value {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Amf0Value::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_f64(&self) -> Option<f64> {
        match self {
            Amf0Value::Number(n) => Some(*n),
            _ => None,
        }
    }

    pub fn as_object(&self) -> Option<&BTreeMap<String, Amf0Value>> {
        match self {
            Amf0Value::Object(m) => Some(m),
            _ => None,
        }
    }
}

pub fn decode_all(buf: &[u8]) -> Vec<Amf0Value> {
    let mut values = Vec::new();
    let mut pos = 0usize;
    while pos < buf.len() {
        match decode_one(buf, &mut pos) {
            Some(v) => values.push(v),
            None => break,
        }
    }
    values
}

fn decode_one(buf: &[u8], pos: &mut usize) -> Option<Amf0Value> {
    if *pos >= buf.len() {
        return None;
    }
    let marker = buf[*pos];
    *pos += 1;

    match marker {
        AMF0_NUMBER => {
            if *pos + 8 > buf.len() {
                return None;
            }
            let val = f64::from_be_bytes(buf[*pos..*pos + 8].try_into().ok()?);
            *pos += 8;
            Some(Amf0Value::Number(val))
        }
        AMF0_BOOLEAN => {
            if *pos + 1 > buf.len() {
                return None;
            }
            let val = buf[*pos] != 0;
            *pos += 1;
            Some(Amf0Value::Boolean(val))
        }
        AMF0_STRING => {
            if *pos + 2 > buf.len() {
                return None;
            }
            let len = u16::from_be_bytes([buf[*pos], buf[*pos + 1]]) as usize;
            *pos += 2;
            if *pos + len > buf.len() {
                return None;
            }
            let s = String::from_utf8_lossy(&buf[*pos..*pos + len]).to_string();
            *pos += len;
            Some(Amf0Value::String(s))
        }
        AMF0_LONG_STRING => {
            if *pos + 4 > buf.len() {
                return None;
            }
            let len = u32::from_be_bytes(buf[*pos..*pos + 4].try_into().ok()?) as usize;
            *pos += 4;
            if *pos + len > buf.len() {
                return None;
            }
            let s = String::from_utf8_lossy(&buf[*pos..*pos + len]).to_string();
            *pos += len;
            Some(Amf0Value::String(s))
        }
        AMF0_NULL => Some(Amf0Value::Null),
        AMF0_UNDEFINED => Some(Amf0Value::Undefined),
        AMF0_OBJECT => Some(Amf0Value::Object(decode_object_props(buf, pos))),
        AMF0_ECMA_ARRAY => {
            if *pos + 4 > buf.len() {
                return None;
            }
            *pos += 4; // Skip approximate count
            Some(Amf0Value::Object(decode_object_props(buf, pos)))
        }
        AMF0_STRICT_ARRAY => {
            if *pos + 4 > buf.len() {
                return None;
            }
            let count = u32::from_be_bytes(buf[*pos..*pos + 4].try_into().ok()?) as usize;
            *pos += 4;
            let mut items = Vec::with_capacity(count.min(1024));
            for _ in 0..count {
                match decode_one(buf, pos) {
                    Some(v) => items.push(v),
                    None => break,
                }
            }
            Some(Amf0Value::Array(items))
        }
        _ => None,
    }
}

fn decode_object_props(buf: &[u8], pos: &mut usize) -> BTreeMap<String, Amf0Value> {
    let mut map = BTreeMap::new();
    while *pos + 2 <= buf.len() {
        let key_len = u16::from_be_bytes([buf[*pos], buf[*pos + 1]]) as usize;
        *pos += 2;
        if key_len == 0 && *pos < buf.len() && buf[*pos] == AMF0_OBJECT_END {
            *pos += 1;
            break;
        }
        if *pos + key_len > buf.len() {
            break;
        }
        let key = String::from_utf8_lossy(&buf[*pos..*pos + key_len]).to_string();
        *pos += key_len;
        match decode_one(buf, pos) {
            Some(val) => {
                map.insert(key, val);
            }
            None => break,
        }
    }
    map
}

pub fn encode_all(values: &[Amf0Value]) -> Vec<u8> {
    let mut out = Vec::new();
    for v in values {
        encode_one(v, &mut out);
    }
    out
}

pub fn encode_one(val: &Amf0Value, out: &mut Vec<u8>) {
    match val {
        Amf0Value::Number(n) => {
            out.push(AMF0_NUMBER);
            out.extend_from_slice(&n.to_be_bytes());
        }
        Amf0Value::Boolean(b) => {
            out.push(AMF0_BOOLEAN);
            out.push(if *b { 1 } else { 0 });
        }
        Amf0Value::String(s) => {
            let bytes = s.as_bytes();
            if bytes.len() <= u16::MAX as usize {
                out.push(AMF0_STRING);
                out.extend_from_slice(&(bytes.len() as u16).to_be_bytes());
                out.extend_from_slice(bytes);
            } else {
                out.push(AMF0_LONG_STRING);
                out.extend_from_slice(&(bytes.len() as u32).to_be_bytes());
                out.extend_from_slice(bytes);
            }
        }
        Amf0Value::Null => out.push(AMF0_NULL),
        Amf0Value::Undefined => out.push(AMF0_UNDEFINED),
        Amf0Value::Object(map) => {
            out.push(AMF0_OBJECT);
            for (k, v) in map {
                let kb = k.as_bytes();
                out.extend_from_slice(&(kb.len() as u16).to_be_bytes());
                out.extend_from_slice(kb);
                encode_one(v, out);
            }
            out.extend_from_slice(&[0x00, 0x00, AMF0_OBJECT_END]);
        }
        Amf0Value::Array(items) => {
            out.push(AMF0_STRICT_ARRAY);
            out.extend_from_slice(&(items.len() as u32).to_be_bytes());
            for item in items {
                encode_one(item, out);
            }
        }
    }
}

pub fn make_object(pairs: &[(&str, Amf0Value)]) -> Amf0Value {
    let mut map = BTreeMap::new();
    for (k, v) in pairs {
        map.insert((*k).to_string(), v.clone());
    }
    Amf0Value::Object(map)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_connect_and_status_commands() {
        let cmd = vec![
            Amf0Value::String("connect".to_string()),
            Amf0Value::Number(1.0),
            make_object(&[
                ("app", Amf0Value::String("live".to_string())),
                ("flashVer", Amf0Value::String("FMLE/3.0".to_string())),
                ("objectEncoding", Amf0Value::Number(0.0)),
            ]),
        ];
        let encoded = encode_all(&cmd);
        let decoded = decode_all(&encoded);
        assert_eq!(decoded, cmd);
    }
}
