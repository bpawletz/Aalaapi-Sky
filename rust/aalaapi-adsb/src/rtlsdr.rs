//! Pure-Rust RTL-SDR USB Driver (RTL2832U + R820T / R820T2 / R828D)
//!
//! Built directly on `nusb` (WinUSB on Windows, IOKit on macOS, usbfs on Linux)
//! with zero C dependencies (`libusb` / `librtlsdr` not required).

use nusb::transfer::{ControlIn, ControlOut, ControlType, Recipient, RequestBuffer};
use nusb::{DeviceInfo, Interface};
use serde::Serialize;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll, Wake, Waker};
use std::thread;
use std::time::Duration;

/// Known RTL2832U USB Vendor/Product IDs (RTL-SDR Blog V3/V4, Nooelec, Generic).
const KNOWN_RTL_VID_PIDS: &[(u16, u16, &str)] = &[
    (0x0BDA, 0x2838, "Realtek RTL2838 / RTL-SDR"),
    (0x0BDA, 0x2832, "Realtek RTL2832U"),
    (0x0CCD, 0x00A9, "Terratec Cinergy T Stick Black"),
    (0x0CCD, 0x00B3, "Terratec NOXON DAB/DAB+"),
    (0x1D19, 0x1101, "Dexatek DK DVB-T Dongle"),
    (0x1F4D, 0xC803, "MyGica TD312 / Generic RTL2832U"),
];

const BLOCK_USB: u16 = 1;
const BLOCK_SYS: u16 = 2;
const BLOCK_IIC: u16 = 6;

const R820T_I2C_ADDR: u16 = 0x34;
const R828D_I2C_ADDR: u16 = 0x74;
const R82XX_CHECK_ADDR: u8 = 0x00;
const R82XX_CHECK_VAL: u8 = 0x69;
const R82XX_IF_FREQ_HZ: u32 = 3_570_000;
const RTL_XTAL_HZ: u32 = 28_800_000;
const R828D_XTAL_HZ: u32 = 16_000_000;

/// Standard RTL2832U 16-tap FIR filter coefficients (matches osmocom librtlsdr).
const DEFAULT_FIR_COEFFS: [i32; 16] = [
    -54, -36, -41, -40, -32, -14, 14, 53, 101, 156, 215, 273, 327, 372, 404, 421,
];

/// R820T / R820T2 / R828D initialization register values (regs 0x05..=0x1F).
const R82XX_INIT_REGS: [u8; 27] = [
    0x83, 0x32, 0x75, 0xC0, 0x40, 0xD6, 0x6C, 0xF5, 0x63, 0x75, 0x68, 0x6C, 0x83, 0x80, 0x00,
    0x0F, 0x00, 0xC0, 0x30, 0x48, 0xCC, 0x60, 0x00, 0x54, 0xAE, 0x4A, 0xC0,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum TunerType {
    R820T,
    R828D,
    Unknown,
}

impl std::fmt::Display for TunerType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            TunerType::R820T => write!(f, "R820T/R820T2"),
            TunerType::R828D => write!(f, "R828D"),
            TunerType::Unknown => write!(f, "Unknown"),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RtlSdrDeviceSummary {
    pub index: usize,
    pub vendor_id: String,
    pub product_id: String,
    pub manufacturer: String,
    pub product: String,
    pub serial: String,
    pub label: String,
}

/// Minimal zero-dependency `block_on` for synchronous USB control/bulk transfers.
struct ThreadWaker(thread::Thread);
impl Wake for ThreadWaker {
    fn wake(self: Arc<Self>) {
        self.0.unpark();
    }
}

fn block_on<F: Future>(fut: F) -> F::Output {
    let mut fut = Box::pin(fut);
    let waker = Waker::from(Arc::new(ThreadWaker(thread::current())));
    let mut cx = Context::from_waker(&waker);
    loop {
        match Pin::as_mut(&mut fut).poll(&mut cx) {
            Poll::Ready(val) => return val,
            Poll::Pending => thread::park(),
        }
    }
}

fn is_known_rtlsdr(info: &DeviceInfo) -> Option<&'static str> {
    KNOWN_RTL_VID_PIDS
        .iter()
        .find(|(vid, pid, _)| *vid == info.vendor_id() && *pid == info.product_id())
        .map(|(_, _, label)| *label)
}

/// Enumerate all connected RTL-SDR USB dongles visible to the OS.
pub fn probe_devices() -> Result<Vec<RtlSdrDeviceSummary>, String> {
    let devices = nusb::list_devices().map_err(|e| format!("USB enumeration failed: {e}"))?;
    let mut out = Vec::new();
    for info in devices {
        if let Some(label) = is_known_rtlsdr(&info) {
            out.push(RtlSdrDeviceSummary {
                index: out.len(),
                vendor_id: format!("{:04X}", info.vendor_id()),
                product_id: format!("{:04X}", info.product_id()),
                manufacturer: info.manufacturer_string().unwrap_or("").to_string(),
                product: info.product_string().unwrap_or(label).to_string(),
                serial: info.serial_number().unwrap_or("").to_string(),
                label: label.to_string(),
            });
        }
    }
    Ok(out)
}

pub struct RtlSdr {
    iface: Interface,
    pub tuner: TunerType,
    tuner_i2c_addr: u16,
    tuner_xtal_hz: u32,
    r82xx_regs: [u8; 32],
}

impl RtlSdr {
    /// Open the RTL-SDR dongle at `device_index` (default `0`) and configure it for 1090 MHz @ 2.0 MSPS.
    pub fn open_for_adsb(device_index: usize) -> Result<Self, String> {
        let devices = nusb::list_devices().map_err(|e| format!("USB enumeration failed: {e}"))?;
        let matching: Vec<DeviceInfo> = devices
            .filter(|d| is_known_rtlsdr(d).is_some())
            .collect();

        let dev_info = matching.into_iter().nth(device_index).ok_or_else(|| {
            format!("No RTL-SDR USB dongle found at index {device_index} (ensure dongle is plugged in with WinUSB/libusb driver)")
        })?;

        let device = dev_info.open().map_err(|e| {
            format!("Failed to open RTL-SDR USB device ({:04X}:{:04X}): {e}. On Windows, install WinUSB via Zadig.", dev_info.vendor_id(), dev_info.product_id())
        })?;

        let iface = device
            .claim_interface(0)
            .map_err(|e| format!("Failed to claim USB interface 0: {e}"))?;

        let mut sdr = Self {
            iface,
            tuner: TunerType::Unknown,
            tuner_i2c_addr: R820T_I2C_ADDR,
            tuner_xtal_hz: RTL_XTAL_HZ,
            r82xx_regs: [0u8; 32],
        };
        sdr.r82xx_regs[5..32].copy_from_slice(&R82XX_INIT_REGS);

        sdr.init_baseband()?;
        sdr.detect_and_init_tuner()?;
        sdr.set_sample_rate(2_000_000)?;
        sdr.set_if_freq(R82XX_IF_FREQ_HZ)?;
        sdr.tune_1090_mhz()?;
        sdr.reset_buffer()?;

        Ok(sdr)
    }

    fn write_reg(&self, block: u16, addr: u16, val: u16, len: usize) -> Result<(), String> {
        let data = if len == 1 {
            vec![(val & 0xFF) as u8]
        } else {
            vec![((val >> 8) & 0xFF) as u8, (val & 0xFF) as u8]
        };
        let index = (block << 8) | 0x10;
        block_on(self.iface.control_out(ControlOut {
            control_type: ControlType::Vendor,
            recipient: Recipient::Device,
            request: 0,
            value: addr,
            index,
            data: &data,
        }))
        .into_result()
        .map_err(|e| format!("USB write_reg(0x{addr:04X}) failed: {e}"))?;
        Ok(())
    }

    fn demod_write_reg(&self, page: u16, addr: u16, val: u16, len: usize) -> Result<(), String> {
        let data = if len == 1 {
            vec![(val & 0xFF) as u8]
        } else {
            vec![((val >> 8) & 0xFF) as u8, (val & 0xFF) as u8]
        };
        let index = 0x10 | page;
        let shifted_addr = (addr << 8) | 0x20;
        block_on(self.iface.control_out(ControlOut {
            control_type: ControlType::Vendor,
            recipient: Recipient::Device,
            request: 0,
            value: shifted_addr,
            index,
            data: &data,
        }))
        .into_result()
        .map_err(|e| format!("USB demod_write_reg(page={page}, 0x{addr:02X}) failed: {e}"))?;
        // Dummy read to flush demodulator register pipeline
        let _ = self.demod_read_reg(0x0A, 0x01);
        Ok(())
    }

    fn demod_read_reg(&self, page: u16, addr: u16) -> Result<u8, String> {
        let shifted_addr = (addr << 8) | 0x20;
        let res = block_on(self.iface.control_in(ControlIn {
            control_type: ControlType::Vendor,
            recipient: Recipient::Device,
            request: 0,
            value: shifted_addr,
            index: page,
            length: 1,
        }))
        .into_result()
        .map_err(|e| format!("USB demod_read_reg failed: {e}"))?;
        Ok(res.first().copied().unwrap_or(0))
    }

    fn set_i2c_repeater(&self, on: bool) -> Result<(), String> {
        self.demod_write_reg(1, 0x01, if on { 0x18 } else { 0x10 }, 1)
    }

    fn i2c_write(&self, i2c_addr: u16, data: &[u8]) -> Result<(), String> {
        let index = (BLOCK_IIC << 8) | 0x10;
        block_on(self.iface.control_out(ControlOut {
            control_type: ControlType::Vendor,
            recipient: Recipient::Device,
            request: 0,
            value: i2c_addr,
            index,
            data,
        }))
        .into_result()
        .map_err(|e| format!("I2C write(0x{i2c_addr:02X}) failed: {e}"))?;
        Ok(())
    }

    fn i2c_read_byte(&self, i2c_addr: u16) -> Result<u8, String> {
        let index = BLOCK_IIC << 8;
        let res = block_on(self.iface.control_in(ControlIn {
            control_type: ControlType::Vendor,
            recipient: Recipient::Device,
            request: 0,
            value: i2c_addr,
            index,
            length: 1,
        }))
        .into_result()
        .map_err(|e| format!("I2C read(0x{i2c_addr:02X}) failed: {e}"))?;
        Ok(res.first().copied().unwrap_or(0))
    }

    fn i2c_read_reg(&self, i2c_addr: u16, reg: u8) -> Result<u8, String> {
        // R82xx tuners always read sequentially starting from register 0x00 without a preceding write.
        if reg == 0x00 {
            if let Ok(val) = self.i2c_read_byte(i2c_addr) {
                return Ok(val);
            }
        }
        self.i2c_write(i2c_addr, &[reg])?;
        self.i2c_read_byte(i2c_addr)
    }

    fn r82xx_write_reg(&mut self, reg: u8, val: u8) -> Result<(), String> {
        if (reg as usize) < self.r82xx_regs.len() {
            self.r82xx_regs[reg as usize] = val;
        }
        self.i2c_write(self.tuner_i2c_addr, &[reg, val])
    }

    fn r82xx_write_reg_mask(&mut self, reg: u8, val: u8, mask: u8) -> Result<(), String> {
        let cur = self.r82xx_regs[reg as usize];
        let next = (cur & !mask) | (val & mask);
        self.r82xx_write_reg(reg, next)
    }

    fn init_baseband(&self) -> Result<(), String> {
        // Initialize USB interface & bulk endpoint (matches osmocom librtlsdr)
        self.write_reg(BLOCK_USB, 0x2000, 0x09, 1)?; // USB_SYSCTL
        self.write_reg(BLOCK_USB, 0x2158, 0x0002, 2)?; // USB_EPA_MAXPKT (512 bytes)
        self.write_reg(BLOCK_USB, 0x2148, 0x1002, 2)?; // USB_EPA_CTL (stall + FIFO reset)

        // Power on demodulator (matches osmocom librtlsdr: DEMOD_CTL_1=0x300B, DEMOD_CTL=0x3000)
        self.write_reg(BLOCK_SYS, 0x300B, 0x22, 1)?; // SYS_DEMOD_CTL_1
        self.write_reg(BLOCK_SYS, 0x3000, 0xE8, 1)?; // SYS_DEMOD_CTL

        // Reset demodulator
        self.demod_write_reg(1, 0x01, 0x14, 1)?;
        self.demod_write_reg(1, 0x01, 0x10, 1)?;

        // Disable spectrum inversion & adjacent channel rejection
        self.demod_write_reg(1, 0x15, 0x00, 1)?;
        self.demod_write_reg(1, 0x16, 0x0000, 2)?;

        // Clear DDC shift registers
        for i in 0..6u16 {
            self.demod_write_reg(1, 0x16 + i, 0x00, 1)?;
        }

        // Program 16-tap FIR filter
        let mut fir = [0u8; 20];
        for i in 0..8 {
            fir[i] = DEFAULT_FIR_COEFFS[i] as i8 as u8;
        }
        for i in 0..4 {
            let v0 = DEFAULT_FIR_COEFFS[8 + i * 2];
            let v1 = DEFAULT_FIR_COEFFS[8 + i * 2 + 1];
            fir[8 + i * 3] = ((v0 >> 4) & 0xFF) as u8;
            fir[8 + i * 3 + 1] = (((v0 & 0x0F) << 4) | ((v1 >> 8) & 0x0F)) as u8;
            fir[8 + i * 3 + 2] = (v1 & 0xFF) as u8;
        }
        for (idx, &b) in fir.iter().enumerate() {
            self.demod_write_reg(1, 0x1C + idx as u16, b as u16, 1)?;
        }

        // Enable SDR mode, disable DAGC
        self.demod_write_reg(0, 0x19, 0x05, 1)?;
        self.demod_write_reg(1, 0x93, 0xF0, 1)?;
        self.demod_write_reg(1, 0x94, 0x0F, 1)?;
        self.demod_write_reg(1, 0x11, 0x00, 1)?;
        self.demod_write_reg(1, 0x04, 0x00, 1)?;
        self.demod_write_reg(0, 0x61, 0x60, 1)?;
        self.demod_write_reg(0, 0x06, 0x80, 1)?; // Default ADC_I/Q mode
        self.demod_write_reg(1, 0xB1, 0x1B, 1)?; // Enable zero-IF
        self.demod_write_reg(0, 0x0D, 0x83, 1)?; // Enable in-phase + quadrature ADC

        Ok(())
    }

    fn detect_and_init_tuner(&mut self) -> Result<(), String> {
        self.set_i2c_repeater(true)?;
        let res = (|| -> Result<(), String> {
            if self.i2c_read_reg(R820T_I2C_ADDR, R82XX_CHECK_ADDR).ok() == Some(R82XX_CHECK_VAL) {
                self.tuner = TunerType::R820T;
                self.tuner_i2c_addr = R820T_I2C_ADDR;
                self.tuner_xtal_hz = RTL_XTAL_HZ;
            } else if self.i2c_read_reg(R828D_I2C_ADDR, R82XX_CHECK_ADDR).ok()
                == Some(R82XX_CHECK_VAL)
            {
                self.tuner = TunerType::R828D;
                self.tuner_i2c_addr = R828D_I2C_ADDR;
                self.tuner_xtal_hz = R828D_XTAL_HZ;
            } else {
                return Err("Unsupported or undetected RTL-SDR tuner chip (expected R820T, R820T2, or R828D)".to_string());
            }

            // Write initial R82xx register bank (0x05..=0x1F)
            for (i, &val) in R82XX_INIT_REGS.iter().enumerate() {
                self.r82xx_write_reg(5 + i as u8, val)?;
            }

            // Configure R82xx for wide 1090 MHz ADS-B reception & high gain
            self.r82xx_write_reg_mask(0x0C, 0x00, 0x0F)?; // LNA auto/max
            self.r82xx_write_reg_mask(0x05, 0x00, 0x10)?; // LNA AGC off -> manual max
            self.r82xx_write_reg_mask(0x05, 0x0F, 0x0F)?; // Max LNA gain
            self.r82xx_write_reg_mask(0x07, 0x00, 0x10)?; // Mixer AGC off -> manual max
            self.r82xx_write_reg_mask(0x07, 0x0F, 0x0F)?; // Max Mixer gain
            self.r82xx_write_reg_mask(0x0C, 0x0B, 0x0F)?; // VGA gain high
            Ok(())
        })();
        let _ = self.set_i2c_repeater(false);
        res?;

        // Configure RTL2832U demodulator for R820T/R820T2/R828D low-IF operation (matches librtlsdr)
        self.demod_write_reg(1, 0xB1, 0x1A, 1)?; // Disable zero-IF mode
        self.demod_write_reg(0, 0x08, 0x4D, 1)?; // Enable In-phase ADC input only
        self.demod_write_reg(1, 0x15, 0x01, 1)?; // Enable spectrum inversion
        Ok(())
    }

    fn set_sample_rate(&self, rate_hz: u32) -> Result<(), String> {
        let ratio = ((RTL_XTAL_HZ as u64) << 22) / (rate_hz as u64);
        let ratio = (ratio & 0x0FFF_FFC0) as u32;
        self.demod_write_reg(1, 0x9F, ((ratio >> 16) & 0xFFFF) as u16, 2)?;
        self.demod_write_reg(1, 0xA1, (ratio & 0xFFFF) as u16, 2)?;
        // Reset demodulator after sample rate change
        self.demod_write_reg(1, 0x01, 0x14, 1)?;
        self.demod_write_reg(1, 0x01, 0x10, 1)?;
        Ok(())
    }

    fn set_if_freq(&self, if_freq_hz: u32) -> Result<(), String> {
        let if_freq = -(((if_freq_hz as i64) * (1i64 << 22)) / (RTL_XTAL_HZ as i64));
        self.demod_write_reg(1, 0x19, ((if_freq >> 16) & 0x3F) as u16, 1)?;
        self.demod_write_reg(1, 0x1A, ((if_freq >> 8) & 0xFF) as u16, 1)?;
        self.demod_write_reg(1, 0x1B, (if_freq & 0xFF) as u16, 1)?;
        Ok(())
    }

    /// Tune R820T / R820T2 / R828D PLL to 1090.000 MHz + 3.57 MHz IF.
    fn tune_1090_mhz(&mut self) -> Result<(), String> {
        let target_lo_hz: u64 = 1_090_000_000 + R82XX_IF_FREQ_HZ as u64;
        // VCO range is 1770..3540 MHz; for ~1093.57 MHz, mix_div = 2 (vco = ~2187.14 MHz)
        let mix_div: u64 = 2;
        let div_num: u8 = 0; // log2(mix_div) - 1 = 0
        let vco_hz = target_lo_hz * mix_div;
        let pll_ref = self.tuner_xtal_hz as u64;

        let nint = (vco_hz / (2 * pll_ref)) as u32;
        let vco_fra = vco_hz % (2 * pll_ref);
        let sdm = ((vco_fra << 16) / (2 * pll_ref)) as u16;

        let ni = (nint.saturating_sub(13)) / 4;
        let si = (nint.saturating_sub(13)) % 4;
        let reg14 = ((ni as u8) & 0x3F) | (((si as u8) & 0x03) << 6);

        self.set_i2c_repeater(true)?;
        let res = (|| -> Result<(), String> {
            // Set mixer divider & L-band mux
            self.r82xx_write_reg_mask(0x10, div_num << 5, 0xE0)?;
            self.r82xx_write_reg_mask(0x12, 0x00, 0x08)?; // Enable SDM
            self.r82xx_write_reg(0x14, reg14)?;
            self.r82xx_write_reg(0x15, (sdm & 0xFF) as u8)?;
            self.r82xx_write_reg(0x16, ((sdm >> 8) & 0xFF) as u8)?;
            // Select wide IF filter (~2.2 MHz) for crisp 1090 MHz 0.5 us Mode-S pulses
            self.r82xx_write_reg_mask(0x0A, 0x0F, 0x0F)?;
            self.r82xx_write_reg_mask(0x0B, 0x6B, 0xEF)?;
            thread::sleep(Duration::from_millis(15));
            Ok(())
        })();
        let _ = self.set_i2c_repeater(false);
        res?;

        // Configure RTL2832U demodulator for R820T/R820T2/R828D low-IF operation (matches librtlsdr)
        self.demod_write_reg(1, 0xB1, 0x1A, 1)?; // Disable zero-IF mode
        self.demod_write_reg(0, 0x08, 0x4D, 1)?; // Enable In-phase ADC input only
        self.demod_write_reg(1, 0x15, 0x01, 1)?; // Enable spectrum inversion
        Ok(())
    }

    fn reset_buffer(&self) -> Result<(), String> {
        self.write_reg(BLOCK_USB, 0x2148, 0x1002, 2)?; // USB_EPA_CTL: stall + reset FIFO
        self.write_reg(BLOCK_USB, 0x2148, 0x0000, 2)?; // USB_EPA_CTL: release endpoint
        Ok(())
    }

    /// Stream continuous 256 KB bulk IQ chunks from endpoint 0x81 until `stop_flag` is set.
    pub fn stream_iq<F>(&self, stop_flag: &AtomicBool, mut on_chunk: F) -> Result<(), String>
    where
        F: FnMut(&[u8]),
    {
        const CHUNK_SIZE: usize = 262_144;
        while !stop_flag.load(Ordering::SeqCst) {
            let completion = block_on(self.iface.bulk_in(0x81, RequestBuffer::new(CHUNK_SIZE)));
            match completion.into_result() {
                Ok(buf) => {
                    if !buf.is_empty() {
                        on_chunk(&buf);
                    }
                }
                Err(e) => {
                    if stop_flag.load(Ordering::SeqCst) {
                        break;
                    }
                    return Err(format!("RTL-SDR bulk IQ transfer error: {e}"));
                }
            }
        }
        Ok(())
    }
}
