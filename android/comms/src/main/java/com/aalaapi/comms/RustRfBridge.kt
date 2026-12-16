package com.aalaapi.comms

import android.util.Log

/**
 * JNI wrapper for Aalaapi Comms's shared native Rust RF library (`libaalaapi_rf.so`),
 * accelerating 1090 MHz 2.0 MSPS ADS-B IQ demodulation, CRC-24 1-bit repair,
 * CPR position solving, and ASTM F3411 Remote ID decoding.
 */
object RustRfBridge {
    private const val TAG = "RustRfBridge"

    val isAvailable: Boolean = try {
        System.loadLibrary("aalaapi_rf")
        Log.i(TAG, "Loaded native Rust RF engine: ${nativeEngineVersion()}")
        true
    } catch (t: Throwable) {
        Log.w(TAG, "Native libaalaapi_rf.so unavailable; falling back to Kotlin ADS-B demodulator (${t.message})")
        false
    }

    @JvmStatic
    external fun nativeEngineVersion(): String

    @JvmStatic
    external fun nativeDecodeRemoteId(payload: ByteArray, dataType: Int): String

    @JvmStatic
    external fun nativeCreateAdsbSession(refLat: Double, refLon: Double): Long

    @JvmStatic
    external fun nativeProcessAdsbIq(handle: Long, iqBytes: ByteArray, length: Int): Array<String>

    @JvmStatic
    external fun nativeDestroyAdsbSession(handle: Long)
}
