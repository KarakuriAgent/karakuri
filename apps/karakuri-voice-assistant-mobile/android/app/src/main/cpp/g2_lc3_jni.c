#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include "lc3.h"

JNIEXPORT jlong JNICALL
Java_app_hermes_voiceassistant_eveng2_EvenG2Lc3Native_nativeCreateDecoder(
    JNIEnv *env,
    jclass clazz,
    jint dt_us,
    jint sr_hz
) {
    (void) env;
    (void) clazz;
    unsigned mem_size = lc3_decoder_size((int) dt_us, (int) sr_hz);
    if (mem_size == 0) {
        return 0L;
    }
    void *mem = malloc(mem_size);
    if (mem == NULL) {
        return 0L;
    }
    lc3_decoder_t dec = lc3_setup_decoder((int) dt_us, (int) sr_hz, 0, mem);
    if (dec == NULL) {
        free(mem);
        return 0L;
    }
    return (jlong) (uintptr_t) dec;
}

JNIEXPORT jint JNICALL
Java_app_hermes_voiceassistant_eveng2_EvenG2Lc3Native_nativeDecodeFrame(
    JNIEnv *env,
    jclass clazz,
    jlong handle,
    jbyteArray in_bytes,
    jint in_offset,
    jint in_length,
    jshortArray out_pcm,
    jint out_offset,
    jint frame_samples
) {
    (void) clazz;
    if (handle == 0L || out_pcm == NULL || frame_samples <= 0) {
        return -1;
    }
    jsize out_len = (*env)->GetArrayLength(env, out_pcm);
    if (out_offset < 0 || out_offset + frame_samples > out_len) {
        return -1;
    }

    lc3_decoder_t dec = (lc3_decoder_t) (uintptr_t) handle;
    jshort pcm_stack[960];
    if (frame_samples > 960) {
        return -1;
    }

    int rc;
    if (in_bytes == NULL || in_length <= 0) {
        // Packet Loss Concealment (PLC)
        rc = lc3_decode(dec, NULL, 0, LC3_PCM_FORMAT_S16, pcm_stack, 1);
    } else {
        jsize in_total = (*env)->GetArrayLength(env, in_bytes);
        if (in_offset < 0 || in_offset + in_length > in_total || in_length > 625) {
            return -1;
        }
        uint8_t frame_buf[625];
        (*env)->GetByteArrayRegion(env, in_bytes, in_offset, in_length, (jbyte *) frame_buf);
        rc = lc3_decode(dec, frame_buf, (int) in_length, LC3_PCM_FORMAT_S16, pcm_stack, 1);
    }

    if (rc < 0) {
        return rc;
    }
    (*env)->SetShortArrayRegion(env, out_pcm, out_offset, frame_samples, pcm_stack);
    return rc;
}

JNIEXPORT void JNICALL
Java_app_hermes_voiceassistant_eveng2_EvenG2Lc3Native_nativeDestroyDecoder(
    JNIEnv *env,
    jclass clazz,
    jlong handle
) {
    (void) env;
    (void) clazz;
    if (handle != 0L) {
        free((void *) (uintptr_t) handle);
    }
}
