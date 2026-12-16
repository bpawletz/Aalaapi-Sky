package com.aalaapi.sky

import android.util.Log

/**
 * JNI wrapper for Aalaapi Sky's shared native Rust RF library (`libaalaapi_rf.so`).
 * Safely falls back to `isAvailable == false` if the native `.so` is not bundled.
 */
object RustRfBridge {
    private const val TAG = "RustRfBridge"

    val isAvailable: Boolean = try {
        System.loadLibrary("aalaapi_rf")
        Log.i(TAG, "Loaded native Rust RF engine: ${nativeEngineVersion()}")
        true
    } catch (t: Throwable) {
        Log.w(TAG, "Native libaalaapi_rf.so unavailable; falling back to Kotlin/JS decoder (${t.message})")
        false
    }

    @JvmStatic
    external fun nativeEngineVersion(): String

    @JvmStatic
    external fun nativeDecodeRemoteId(payload: ByteArray, dataType: Int): String

    @JvmStatic
    external fun nativeIsPotentialRemoteId(payload: ByteArray, dataType: Int): Boolean

    fun decodeRemoteIdJson(payload: ByteArray, dataType: Int = -1): String? {
        if (!isAvailable) return null
        return try {
            nativeDecodeRemoteId(payload, dataType)
        } catch (t: Throwable) {
            Log.w(TAG, "nativeDecodeRemoteId error: ${t.message}")
            null
        }
    }

    fun isPotentialRemoteId(payload: ByteArray, dataType: Int = 0x16): Boolean {
        if (!isAvailable) return false
        return try {
            nativeIsPotentialRemoteId(payload, dataType)
        } catch (_: Throwable) {
            false
        }
    }
}
