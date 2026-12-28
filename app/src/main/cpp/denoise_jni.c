#include <jni.h>
#include <stdint.h>
#include <math.h>
#include "rnnoise.h"

JNIEXPORT jlong JNICALL Java_app_minidiscord_Denoiser_create(JNIEnv *env, jobject self) {
    return (jlong)(intptr_t)rnnoise_create(NULL);
}

JNIEXPORT jfloat JNICALL Java_app_minidiscord_Denoiser_run(JNIEnv *env, jobject self, jlong handle, jobject buffer, jint offset) {
    int16_t *samples = (int16_t *)(*env)->GetDirectBufferAddress(env, buffer) + offset;
    float frame[480];
    float energy = 0;
    for (int i = 0; i < 480; i++) frame[i] = samples[i];
    rnnoise_process_frame((DenoiseState *)(intptr_t)handle, frame, frame);
    for (int i = 0; i < 480; i++) {
        float value = fmaxf(-32768.0f, fminf(32767.0f, frame[i]));
        samples[i] = (int16_t)value;
        energy += (value / 32768.0f) * (value / 32768.0f);
    }
    return sqrtf(energy / 480);
}

JNIEXPORT void JNICALL Java_app_minidiscord_Denoiser_destroy(JNIEnv *env, jobject self, jlong handle) {
    rnnoise_destroy((DenoiseState *)(intptr_t)handle);
}
