#ifndef JOTKIT_H
#define JOTKIT_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define JOTKIT_ABI 1
uint32_t jot_abi(void);
uint32_t jot_open(void); // Zero on failure. Each handle owns one model and its buffers.
void jot_close(uint32_t handle);

// Serialize calls for a given handle, including the two copies. Different handles are independent.
// 1. Copy exactly length bytes of UTF-8 JSON into this buffer. Null rejects the request.
uint8_t *jot_prepare(uint32_t handle, uint32_t length);
// 2. Send once. Copy jot_size bytes from the result before preparing again or closing.
// No trailing NUL. Never free either buffer. Null indicates a transport error.
const uint8_t *jot_send(uint32_t handle);
uint32_t jot_size(uint32_t handle);

#ifdef __cplusplus
}
#endif

#endif
