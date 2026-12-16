//! High-Speed 2.0 MSPS 8-bit Unsigned IQ -> Mode-S ADS-B Demodulator
//!
//! Uses a precomputed 65,536-entry 16-bit magnitude LUT, an 8 us Mode-S
//! preamble detector, and a 56/112-bit PPM Manchester bit slicer.

use crate::modes::{decode_frame, DecodedFrame};

/// Precomputed magnitude lookup table for all 256 x 256 (I, Q) unsigned 8-bit pairs.
pub struct Demodulator {
    mag_lut: Vec<u16>,
    tail: Vec<u8>,
}

impl Demodulator {
    pub fn new() -> Self {
        let mut mag_lut = vec![0u16; 65_536];
        for i in 0..256usize {
            let fi = (i as f64) - 127.5;
            for q in 0..256usize {
                let fq = (q as f64) - 127.5;
                let mag = (fi * fi + fq * fq).sqrt() * 360.0;
                mag_lut[(i << 8) | q] = mag.min(65_535.0) as u16;
            }
        }
        Self {
            mag_lut,
            tail: Vec::new(),
        }
    }

    /// Feed a chunk of interleaved unsigned 8-bit IQ bytes (I0, Q0, I1, Q1, ...) at 2.0 MSPS.
    /// Invokes `on_frame` for every valid CRC-verified Mode-S frame detected.
    pub fn process_iq<F>(&mut self, iq_chunk: &[u8], mut on_frame: F)
    where
        F: FnMut(DecodedFrame),
    {
        // Overlap tail from previous buffer so frames straddling USB transfers aren't dropped
        const OVERLAP_SAMPLES: usize = 256; // > 16 preamble + 224 data samples
        const OVERLAP_BYTES: usize = OVERLAP_SAMPLES * 2;

        let combined: Vec<u8>;
        let data: &[u8] = if self.tail.is_empty() {
            iq_chunk
        } else {
            combined = [&self.tail[..], iq_chunk].concat();
            &combined
        };

        let num_samples = data.len() / 2;
        if num_samples < 240 {
            self.tail = data.to_vec();
            return;
        }

        let mut mag = Vec::with_capacity(num_samples);
        for s in 0..num_samples {
            let i = data[s * 2] as usize;
            let q = data[s * 2 + 1] as usize;
            mag.push(self.mag_lut[(i << 8) | q]);
        }

        let limit = num_samples.saturating_sub(240);
        let mut j = 0usize;
        while j < limit {
            // Mode-S 8 us preamble @ 2.0 MSPS:
            // High pulses at: j+0, j+2, j+7, j+9
            // Low valleys at: j+1, j+3, j+4, j+5, j+6, j+8, j+10..j+15
            let m = &mag[j..j + 16];
            if !(m[0] > m[1]
                && m[1] < m[2]
                && m[2] > m[3]
                && m[3] < m[0]
                && m[4] < m[0]
                && m[5] < m[0]
                && m[6] < m[0]
                && m[7] > m[6]
                && m[7] > m[8]
                && m[8] < m[9]
                && m[9] > m[10])
            {
                j += 1;
                continue;
            }

            let high = (m[0] as u32 + m[2] as u32 + m[7] as u32 + m[9] as u32) / 4;
            let low = (m[1] as u32 + m[3] as u32 + m[4] as u32 + m[5] as u32 + m[8] as u32) / 5;
            if high < 450 || high < low.saturating_mul(2) {
                j += 1;
                continue;
            }

            // Quiet zone check (samples 11..15 should stay below peak average)
            if (m[11] as u32) >= high
                || (m[12] as u32) >= high
                || (m[13] as u32) >= high
                || (m[14] as u32) >= high
            {
                j += 1;
                continue;
            }

            // Slice 112 bits (224 samples) starting at j + 16
            let mut raw = [0u8; 14];
            let base = j + 16;
            for bit in 0..112 {
                let s0 = mag[base + bit * 2];
                let s1 = mag[base + bit * 2 + 1];
                if s0 > s1 {
                    raw[bit / 8] |= 0x80u8 >> (bit % 8);
                }
            }

            let df = (raw[0] >> 3) & 0x1F;
            let frame_len = match df {
                16 | 17 | 18 | 19 | 20 | 21 | 22 | 24 => 14,
                0 | 4 | 5 | 11 => 7,
                _ => 0,
            };

            if frame_len > 0 {
                if let Some(decoded) = decode_frame(&raw[..frame_len]) {
                    on_frame(decoded);
                    j += 16 + frame_len * 16;
                    continue;
                }
            }
            j += 1;
        }

        // Preserve overlap tail for next chunk
        let keep = data.len().min(OVERLAP_BYTES);
        self.tail = data[data.len() - keep..].to_vec();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Synthesize an 8-bit unsigned 2.0 MSPS IQ buffer containing a Mode-S frame
    /// so we can test the full IQ -> preamble -> PPM slicer -> CRC -> decoder path.
    fn synthesize_iq_for_frame(frame: &[u8]) -> Vec<u8> {
        let mut iq = Vec::new();
        let push_sample = |buf: &mut Vec<u8>, high: bool| {
            if high {
                buf.push(240); // I high
                buf.push(128); // Q mid
            } else {
                buf.push(128); // I noise floor
                buf.push(128); // Q noise floor
            }
        };

        // 50 quiet lead-in samples
        for _ in 0..50 {
            push_sample(&mut iq, false);
        }
        // 8 us preamble (16 samples: high at 0, 2, 7, 9)
        let preamble = [
            true, false, true, false, false, false, false, true, false, true, false, false, false,
            false, false, false,
        ];
        for high in preamble {
            push_sample(&mut iq, high);
        }
        // PPM Manchester data bits
        for &byte in frame {
            for bit in 0..8 {
                let one = (byte & (0x80u8 >> bit)) != 0;
                push_sample(&mut iq, one);
                push_sample(&mut iq, !one);
            }
        }
        // 300 quiet trailing samples
        for _ in 0..300 {
            push_sample(&mut iq, false);
        }
        iq
    }

    #[test]
    fn demodulates_synthetic_2msps_iq_to_valid_adsb_frame() {
        let frame_bytes = hex::decode("8D4840D6202CC371C32CE0576098").unwrap();
        let iq = synthesize_iq_for_frame(&frame_bytes);

        let mut demod = Demodulator::new();
        let mut found = Vec::new();
        demod.process_iq(&iq, |f| found.push(f));

        assert_eq!(found.len(), 1, "should recover exactly 1 DF17 frame");
        assert_eq!(found[0].icao, "4840D6");
        assert_eq!(found[0].callsign.as_deref(), Some("KLM1023"));
    }
}
