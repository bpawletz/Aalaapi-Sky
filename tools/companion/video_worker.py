#!/usr/bin/env python3
"""
Aalaapi Sky - Video Worker (OpenCV Ingest & Recording Pipeline)

Captures video feeds from RTMP, RTSP, UVC/USB capture cards, or a synthetic HUD test pattern.
Compresses frames to JPEG for low-latency binary casting and records uncompressed/lossless
MP4 streams to disk concurrently.

Communication with Node.js companion service:
- stdin: JSON control commands (newline-delimited)
- stdout: Binary JPEG byte stream with 4-byte big-endian length headers
- stderr: JSON status and log events prefixed with "STATUS:" or "LOG:"
"""

import sys
import os
import json
import time
import math
import threading

try:
    import numpy as np
    HAS_NUMPY = True
except ImportError:
    np = None
    HAS_NUMPY = False

try:
    import cv2
    OPENCV_AVAILABLE = True
except ImportError:
    cv2 = None
    OPENCV_AVAILABLE = False


class TemplateMatchTracker:
    """Lightweight correlation tracker fallback when opencv-contrib CSRT/KCF is absent."""
    def __init__(self):
        self.template = None
        self.bbox = None

    def init(self, frame, bbox):
        x, y, w, h = [int(round(v)) for v in bbox]
        fh, fw = frame.shape[:2]
        x = max(0, min(fw - 8, x))
        y = max(0, min(fh - 8, y))
        w = max(8, min(fw - x, w))
        h = max(8, min(fh - y, h))
        self.template = frame[y:y + h, x:x + w].copy()
        self.bbox = (x, y, w, h)
        return True

    def update(self, frame):
        if self.template is None or self.bbox is None:
            return False, (0, 0, 0, 0)
        x, y, w, h = self.bbox
        fh, fw = frame.shape[:2]
        pad_x = max(24, w)
        pad_y = max(24, h)
        sx0 = max(0, x - pad_x)
        sy0 = max(0, y - pad_y)
        sx1 = min(fw, x + w + pad_x)
        sy1 = min(fh, y + h + pad_y)
        roi = frame[sy0:sy1, sx0:sx1]
        if roi.shape[0] < h or roi.shape[1] < w:
            return False, self.bbox
        res = cv2.matchTemplate(roi, self.template, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if max_val < 0.30:
            return False, self.bbox
        nx = sx0 + int(max_loc[0])
        ny = sy0 + int(max_loc[1])
        self.bbox = (nx, ny, w, h)
        # Gentle appearance adaptation
        patch = frame[ny:ny + h, nx:nx + w]
        if patch.shape == self.template.shape:
            self.template = cv2.addWeighted(self.template, 0.85, patch, 0.15, 0)
        return True, self.bbox


def create_poi_tracker():
    """Creates OpenCV CSRT tracker (preferred), falling back to KCF or TemplateMatchTracker."""
    if not OPENCV_AVAILABLE:
        return None, "none"
    if hasattr(cv2, "TrackerCSRT_create"):
        try:
            return cv2.TrackerCSRT_create(), "csrt"
        except Exception:
            pass
    if hasattr(cv2, "legacy") and hasattr(cv2.legacy, "TrackerCSRT_create"):
        try:
            return cv2.legacy.TrackerCSRT_create(), "csrt_legacy"
        except Exception:
            pass
    if hasattr(cv2, "TrackerKCF_create"):
        try:
            return cv2.TrackerKCF_create(), "kcf"
        except Exception:
            pass
    return TemplateMatchTracker(), "template_ncc"


def apply_clahe_dehaze(frame, clip_limit=2.5, tile_grid=8):
    """Applies CIE LAB luminance-channel CLAHE contrast enhancement / dehazing."""
    if not OPENCV_AVAILABLE or frame is None or frame.size == 0:
        return frame
    lab = cv2.cvtColor(frame, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    clahe = cv2.createCLAHE(clipLimit=max(0.5, float(clip_limit)), tileGridSize=(int(tile_grid), int(tile_grid)))
    l_enh = clahe.apply(l_ch)
    merged = cv2.merge((l_enh, a_ch, b_ch))
    return cv2.cvtColor(merged, cv2.COLOR_LAB2BGR)


def detect_sar_color_anomalies(frame, z_threshold=3.0, min_area=60, max_detections=8, draw=True):
    """
    Detects high-contrast chrominance outliers in CIE LAB (A, B) color space to highlight
    clothing, life vests, or rescue gear against terrain/canopy during SAR sweeps.
    Returns (annotated_frame, detections_list).
    """
    if not OPENCV_AVAILABLE or frame is None or frame.size == 0:
        return frame, []

    fh, fw = frame.shape[:2]
    scale = 0.5 if max(fw, fh) >= 640 else 1.0
    small = cv2.resize(frame, (max(1, int(fw * scale)), max(1, int(fh * scale))), interpolation=cv2.INTER_AREA) if scale < 1.0 else frame
    lab = cv2.cvtColor(small, cv2.COLOR_BGR2LAB).astype(np.float32)
    a_ch = lab[:, :, 1]
    b_ch = lab[:, :, 2]

    mu_a, std_a = float(np.mean(a_ch)), max(4.0, float(np.std(a_ch)))
    mu_b, std_b = float(np.mean(b_ch)), max(4.0, float(np.std(b_ch)))

    z_map = np.sqrt(((a_ch - mu_a) / std_a) ** 2 + ((b_ch - mu_b) / std_b) ** 2)
    mask = (z_map > float(z_threshold)).astype(np.uint8) * 255

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)

    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_scaled_area = max(12.0, float(min_area) * (scale * scale))
    inv_s = 1.0 / scale

    detections = []
    for cnt in contours:
        area = cv2.contourArea(cnt)
        if area < min_scaled_area:
            continue
        x, y, w, h = cv2.boundingRect(cnt)
        patch_z = z_map[y:y + h, x:x + w]
        peak_z = float(np.max(patch_z)) if patch_z.size > 0 else float(z_threshold)
        bx = int(round(x * inv_s))
        by = int(round(y * inv_s))
        bw = int(round(w * inv_s))
        bh = int(round(h * inv_s))
        detections.append({
            "x": bx, "y": by, "w": bw, "h": bh,
            "areaPx": int(round(area * inv_s * inv_s)),
            "zScore": round(peak_z, 2)
        })

    detections.sort(key=lambda d: d["zScore"], reverse=True)
    detections = detections[:int(max_detections)]

    if draw and detections:
        for idx, d in enumerate(detections):
            x, y, w, h = d["x"], d["y"], d["w"], d["h"]
            # High-visibility amber/magenta SAR callout box
            cv2.rectangle(frame, (x, y), (x + w, y + h), (0, 165, 255), 2)
            label = f"SAR #{idx + 1} (Z={d['zScore']:.1f})"
            cv2.putText(frame, label, (x, max(18, y - 6)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (0, 215, 255), 1, cv2.LINE_AA)

    return frame, detections


class VideoWorker:
    def __init__(self):
        self.source = "test"
        self.quality = 75
        self.target_fps = 30
        self.width = 1280
        self.height = 720
        self.running = True
        self.cap = None
        self.writer = None
        self.recording = False
        self.record_path = None
        self.record_start_time = 0
        self.record_frame_count = 0
        self.lock = threading.Lock()
        self.synth_step = 0
        # Real-time OpenCV overlay controls (Issue #307)
        self.clahe_enabled = False
        self.clahe_clip_limit = 2.5
        self.sar_anomaly_enabled = False
        self.sar_z_threshold = 3.0
        self.last_anomaly_count = 0
        self.tracker = None
        self.tracker_active = False
        self.tracker_backend = "none"
        self.tracker_bbox = None
        self.pending_roi_norm = None

    def log(self, msg):
        sys.stderr.write(f"LOG: {msg}\n")
        sys.stderr.flush()

    def send_status(self, extra=None):
        payload = {
            "source": self.source,
            "width": self.width,
            "height": self.height,
            "fps": self.target_fps,
            "recording": self.recording,
            "recordPath": self.record_path,
            "recordDurationSec": round(time.time() - self.record_start_time, 1) if self.recording else 0,
            "recordFrames": self.record_frame_count if self.recording else 0,
            "cv": {
                "claheEnabled": self.clahe_enabled,
                "claheClipLimit": self.clahe_clip_limit,
                "sarAnomalyEnabled": self.sar_anomaly_enabled,
                "sarZThreshold": self.sar_z_threshold,
                "anomalyCount": self.last_anomaly_count,
                "trackerActive": self.tracker_active,
                "trackerBackend": self.tracker_backend,
                "trackerBbox": self.tracker_bbox
            }
        }
        if extra:
            payload.update(extra)
        sys.stderr.write(f"STATUS: {json.dumps(payload)}\n")
        sys.stderr.flush()

    def set_cv_config(self, cfg):
        with self.lock:
            if "claheEnabled" in cfg:
                self.clahe_enabled = bool(cfg["claheEnabled"])
            if "claheClipLimit" in cfg:
                try:
                    self.clahe_clip_limit = max(0.5, min(10.0, float(cfg["claheClipLimit"])))
                except (TypeError, ValueError):
                    pass
            if "sarAnomalyEnabled" in cfg:
                self.sar_anomaly_enabled = bool(cfg["sarAnomalyEnabled"])
            if "sarZThreshold" in cfg:
                try:
                    self.sar_z_threshold = max(1.5, min(8.0, float(cfg["sarZThreshold"])))
                except (TypeError, ValueError):
                    pass
        self.send_status({"event": "cv_updated"})

    def lock_poi(self, roi_norm):
        with self.lock:
            if isinstance(roi_norm, (list, tuple)) and len(roi_norm) == 4:
                self.pending_roi_norm = [float(v) for v in roi_norm]
                self.tracker = None
                self.tracker_active = False
        self.send_status({"event": "poi_lock_requested"})

    def clear_poi(self):
        with self.lock:
            self.pending_roi_norm = None
            self.tracker = None
            self.tracker_active = False
            self.tracker_bbox = None
            self.tracker_backend = "none"
        self.send_status({"event": "poi_cleared"})

    def process_cv_overlays(self, frame):
        """Applies optional CLAHE dehazing, SAR color anomaly detection, and CSRT POI tracking."""
        if not OPENCV_AVAILABLE or frame is None:
            return frame

        with self.lock:
            do_clahe = self.clahe_enabled
            clip_lim = self.clahe_clip_limit
            do_sar = self.sar_anomaly_enabled
            sar_z = self.sar_z_threshold
            pending_roi = self.pending_roi_norm
            if pending_roi is not None:
                self.pending_roi_norm = None

        if do_clahe:
            frame = apply_clahe_dehaze(frame, clip_limit=clip_lim)

        fh, fw = frame.shape[:2]

        # Initialize POI tracker if requested
        if pending_roi is not None:
            rx = max(0, min(fw - 16, int(round(pending_roi[0] * fw))))
            ry = max(0, min(fh - 16, int(round(pending_roi[1] * fh))))
            rw = max(16, min(fw - rx, int(round(pending_roi[2] * fw))))
            rh = max(16, min(fh - ry, int(round(pending_roi[3] * fh))))
            tracker, backend = create_poi_tracker()
            if tracker is not None:
                try:
                    ok = tracker.init(frame, (rx, ry, rw, rh))
                    with self.lock:
                        self.tracker = tracker
                        self.tracker_active = bool(ok is not False)
                        self.tracker_backend = backend
                        self.tracker_bbox = [round(rx / fw, 4), round(ry / fh, 4), round(rw / fw, 4), round(rh / fh, 4)]
                    self.send_status({"event": "poi_locked", "backend": backend})
                except Exception as e:
                    self.log(f"POI tracker init failed: {e}")

        # Update active POI tracker
        if self.tracker is not None and self.tracker_active:
            try:
                ok, bbox = self.tracker.update(frame)
                if ok:
                    tx, ty, tw, th = [int(round(v)) for v in bbox]
                    self.tracker_bbox = [round(tx / fw, 4), round(ty / fh, 4), round(tw / fw, 4), round(th / fh, 4)]
                    cv2.rectangle(frame, (tx, ty), (tx + tw, ty + th), (16, 185, 129), 2)
                    cx, cy = tx + tw // 2, ty + th // 2
                    cv2.drawMarker(frame, (cx, cy), (16, 185, 129), cv2.MARKER_CROSS, 14, 2)
                    cv2.putText(frame, f"POI LOCK [{self.tracker_backend.upper()}]", (tx, max(18, ty - 8)), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (16, 185, 129), 1, cv2.LINE_AA)
                else:
                    cv2.putText(frame, "POI LOST - RE-ACQUIRING", (30, 75), cv2.FONT_HERSHEY_SIMPLEX, 0.50, (0, 165, 255), 2, cv2.LINE_AA)
            except Exception:
                pass

        # SAR Color Anomaly Detection
        if do_sar:
            frame, detections = detect_sar_color_anomalies(frame, z_threshold=sar_z, draw=True)
            self.last_anomaly_count = len(detections)
        else:
            self.last_anomaly_count = 0

        # Compact CV status badge top-left
        badges = []
        if do_clahe:
            badges.append("CLAHE")
        if do_sar:
            badges.append(f"SAR:{self.last_anomaly_count}")
        if self.tracker_active:
            badges.append("POI:LOCK")
        if badges:
            cv2.putText(frame, " | ".join(badges), (30, 38), cv2.FONT_HERSHEY_SIMPLEX, 0.48, (56, 189, 248), 1, cv2.LINE_AA)

        return frame

    def set_source(self, new_source):
        with self.lock:
            self.source = str(new_source).strip()
            if self.cap is not None:
                try:
                    self.cap.release()
                except Exception:
                    pass
                self.cap = None
            self.log(f"Switched video source to: {self.source}")
            self.send_status()

    def open_capture(self):
        if not OPENCV_AVAILABLE or self.source == "test":
            return None

        # Check if source is integer (device index)
        try:
            dev_idx = int(self.source)
            cap = cv2.VideoCapture(dev_idx, cv2.CAP_DSHOW if os.name == 'nt' else cv2.CAP_ANY)
        except ValueError:
            src_str = str(self.source)
            if src_str.startswith(('rtmp://', 'rtsp://', 'http://', 'https://')):
                os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtmp_buffer=0|rtmp_live=live|timeout=5000000"
                cap = cv2.VideoCapture(self.source, cv2.CAP_FFMPEG)
            else:
                cap = cv2.VideoCapture(self.source)

        if cap and cap.isOpened():
            cap.set(cv2.CAP_PROP_FRAME_WIDTH, self.width)
            cap.set(cv2.CAP_PROP_FRAME_HEIGHT, self.height)
            actual_w = cap.get(cv2.CAP_PROP_FRAME_WIDTH)
            actual_h = cap.get(cv2.CAP_PROP_FRAME_HEIGHT)
            actual_fps = cap.get(cv2.CAP_PROP_FPS)
            self.log(f"Successfully opened capture device/feed: {self.source} ({actual_w:.0f}x{actual_h:.0f} @ {actual_fps:.0f}fps)")
            return cap
        else:
            self.log(f"Could not open feed: {self.source}, falling back to synthetic generator")
            if cap:
                cap.release()
            return None

    def start_recording(self, file_path):
        with self.lock:
            if self.recording:
                self.stop_recording()

            if not file_path:
                file_path = f"recording_{int(time.time())}.mp4"

            # Ensure parent directory exists
            pdir = os.path.dirname(os.path.abspath(file_path))
            if pdir and not os.path.exists(pdir):
                os.makedirs(pdir, exist_ok=True)

            if OPENCV_AVAILABLE:
                # Use mp4v or H264 fourcc
                fourcc = cv2.VideoWriter_fourcc(*'mp4v')
                self.writer = cv2.VideoWriter(file_path, fourcc, self.target_fps, (self.width, self.height))
                if not self.writer.isOpened():
                    # Fallback to MJPG or XVID if mp4v fails
                    self.writer = cv2.VideoWriter(file_path, cv2.VideoWriter_fourcc(*'MJPG'), self.target_fps, (self.width, self.height))

            self.recording = True
            self.record_path = file_path
            self.record_start_time = time.time()
            self.record_frame_count = 0
            self.log(f"Started local recording -> {file_path}")
            self.send_status({"event": "record_started", "file": file_path})

    def stop_recording(self):
        with self.lock:
            if not self.recording:
                return

            duration = round(time.time() - self.record_start_time, 2)
            frames = self.record_frame_count
            saved_file = self.record_path

            if self.writer is not None:
                try:
                    self.writer.release()
                except Exception:
                    pass
                self.writer = None

            file_size = 0
            if saved_file and os.path.exists(saved_file):
                file_size = os.path.getsize(saved_file)

            self.recording = False
            self.record_path = None
            self.record_start_time = 0
            self.record_frame_count = 0
            self.log(f"Stopped local recording: {saved_file} ({duration}s, {frames} frames, {file_size} bytes)")
            self.send_status({
                "event": "record_stopped",
                "file": saved_file,
                "durationSec": duration,
                "frames": frames,
                "bytes": file_size
            })

    def generate_synthetic_frame(self):
        """Generates a high-tech synthetic drone FPV camera HUD frame."""
        self.synth_step += 1
        t = self.synth_step * 0.05

        # Background: dark horizon gradient
        img = np.zeros((self.height, self.width, 3), dtype=np.uint8)
        img[:] = (18, 22, 28)

        # Ground vs Sky division with simulated gentle pitch/roll
        roll_angle = math.sin(t * 0.3) * 3.0  # degrees
        pitch_offset = int(math.sin(t * 0.2) * 30.0)  # pixels
        cy = self.height // 2 + pitch_offset
        cx = self.width // 2

        # Artificial horizon line
        cos_r = math.cos(math.radians(roll_angle))
        sin_r = math.sin(math.radians(roll_angle))
        h_len = 300
        x1 = int(cx - h_len * cos_r)
        y1 = int(cy - h_len * sin_r)
        x2 = int(cx + h_len * cos_r)
        y2 = int(cy + h_len * sin_r)
        cv2.line(img, (x1, y1), (x2, y2), (6, 182, 212), 2)  # Cyan horizon

        # Pitch ladder ticks
        for ladder_deg in [-10, -5, 5, 10]:
            ladder_y = cy - int(ladder_deg * 8)
            lx1 = int(cx - 35)
            lx2 = int(cx + 35)
            cv2.line(img, (lx1, ladder_y), (lx2, ladder_y), (148, 163, 184), 1)

        # Center crosshair reticle
        cv2.circle(img, (cx, cy), 18, (6, 182, 212), 1)
        cv2.circle(img, (cx, cy), 2, (6, 182, 212), -1)
        cv2.line(img, (cx - 28, cy), (cx - 10, cy), (6, 182, 212), 2)
        cv2.line(img, (cx + 10, cy), (cx + 28, cy), (6, 182, 212), 2)
        cv2.line(img, (cx, cy - 28), (cx, cy - 10), (6, 182, 212), 2)
        cv2.line(img, (cx, cy + 10), (cx, cy + 28), (6, 182, 212), 2)

        # Top Compass Heading Bar
        cv2.rectangle(img, (cx - 150, 20), (cx + 150, 50), (15, 23, 42), -1)
        cv2.rectangle(img, (cx - 150, 20), (cx + 150, 50), (56, 189, 248), 1)
        heading = int((t * 15) % 360)
        cv2.putText(img, f"HDG: {heading:03d} DEG", (cx - 65, 42), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1)

        # Bottom Left: Telemetry & Ingest Status
        cv2.rectangle(img, (30, self.height - 85), (280, self.height - 25), (15, 23, 42), -1)
        cv2.rectangle(img, (30, self.height - 85), (280, self.height - 25), (71, 85, 105), 1)
        cv2.putText(img, "AALAAPI SKY LIVE CAST", (40, self.height - 65), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (6, 182, 212), 1)
        cv2.putText(img, f"SRC: {self.source} | 30 FPS", (40, self.height - 45), cv2.FONT_HERSHEY_SIMPLEX, 0.40, (148, 163, 184), 1)
        cv2.putText(img, time.strftime("%Y-%m-%d %H:%M:%S"), (40, self.height - 30), cv2.FONT_HERSHEY_SIMPLEX, 0.35, (100, 116, 139), 1)

        # Top Right: Recording Indicator if armed
        if self.recording:
            dur = int(time.time() - self.record_start_time)
            mins = dur // 60
            secs = dur % 60
            # Pulsing red circle
            pulse = (math.sin(t * 6) + 1.0) / 2.0
            r_col = (0, 0, int(180 + 75 * pulse))
            cv2.circle(img, (self.width - 130, 35), 7, r_col, -1)
            cv2.putText(img, f"REC {mins:02d}:{secs:02d}", (self.width - 115, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.50, (239, 68, 68), 2)
        else:
            cv2.circle(img, (self.width - 120, 35), 6, (16, 185, 129), -1)
            cv2.putText(img, "LIVE", (self.width - 105, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.50, (16, 185, 129), 1)

        return img

    def run_stream_loop(self):
        target_interval = 1.0 / self.target_fps
        reconnect_time = 0

        while self.running:
            start_t = time.time()

            # Attempt capture from hardware/network if selected and not open
            if self.source != "test" and self.cap is None and OPENCV_AVAILABLE:
                if time.time() - reconnect_time >= 2.0:
                    reconnect_time = time.time()
                    self.cap = self.open_capture()

            frame = None
            if self.cap is not None and self.cap.isOpened():
                ret, frame = self.cap.read()
                if not ret or frame is None:
                    self.log("Stream dropped from source, auto-recovering in 2s...")
                    self.cap.release()
                    self.cap = None
                    reconnect_time = time.time()

            if frame is None:
                if OPENCV_AVAILABLE:
                    frame = self.generate_synthetic_frame()
                else:
                    # Pure fallback without opencv
                    time.sleep(target_interval)
                    continue

            # Apply real-time OpenCV overlays (CLAHE / SAR Anomaly / CSRT POI Tracker)
            if OPENCV_AVAILABLE:
                frame = self.process_cv_overlays(frame)

            # Concurrent recording write
            with self.lock:
                if self.recording and self.writer is not None:
                    try:
                        self.writer.write(frame)
                        self.record_frame_count += 1
                    except Exception as e:
                        self.log(f"Error writing frame to recorder: {e}")

            # JPEG Compression for WebSocket casting
            if OPENCV_AVAILABLE:
                ret, jpeg = cv2.imencode('.jpg', frame, [int(cv2.IMWRITE_JPEG_QUALITY), self.quality])
                if ret:
                    jpeg_bytes = jpeg.tobytes()
                    # 4-byte big-endian length prefix followed by raw JPEG bytes
                    payload_len = len(jpeg_bytes)
                    try:
                        sys.stdout.buffer.write(payload_len.to_bytes(4, byteorder='big'))
                        sys.stdout.buffer.write(jpeg_bytes)
                        sys.stdout.buffer.flush()
                    except (IOError, BrokenPipeError):
                        # Node process closed pipe
                        break

            # Frame rate pacing
            elapsed = time.time() - start_t
            sleep_t = target_interval - elapsed
            if sleep_t > 0:
                time.sleep(sleep_t)

        # Cleanup on exit
        if self.cap:
            try:
                self.cap.release()
            except Exception:
                pass
        if self.writer:
            try:
                self.writer.release()
            except Exception:
                pass

    def handle_stdin(self):
        while self.running:
            line = sys.stdin.readline()
            if not line:
                self.running = False
                break
            line = line.strip()
            if not line:
                continue

            try:
                cmd = json.loads(line)
                action = cmd.get("cmd")
                if action == "set_source":
                    self.set_source(cmd.get("source", "test"))
                elif action == "start_record":
                    self.start_recording(cmd.get("filePath"))
                elif action == "stop_record":
                    self.stop_recording()
                elif action == "set_cv_config":
                    self.set_cv_config(cmd)
                elif action == "lock_poi":
                    self.lock_poi(cmd.get("roi"))
                elif action == "clear_poi":
                    self.clear_poi()
                elif action == "status":
                    self.send_status()
                elif action == "quit":
                    self.running = False
                    break
            except Exception as e:
                self.log(f"Error processing command {line}: {e}")


def main():
    worker = VideoWorker()
    worker.send_status({"event": "ready", "opencv": OPENCV_AVAILABLE})

    # Start command reader thread
    stdin_thread = threading.Thread(target=worker.handle_stdin, daemon=True)
    stdin_thread.start()

    # Run stream loop on main thread
    try:
        worker.run_stream_loop()
    except KeyboardInterrupt:
        pass
    finally:
        worker.running = False
        if worker.recording:
            worker.stop_recording()


if __name__ == "__main__":
    main()
