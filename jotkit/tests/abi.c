/* Link this C11 host against the counter example's generated static library. */
#include "jotkit.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void expect(uint32_t handle, const char *request, const char *expected) {
    size_t bytes = strlen(request);
    assert(bytes <= UINT32_MAX);
    uint8_t *input = jot_prepare(handle, (uint32_t)bytes);
    assert(input != NULL);
    memcpy(input, request, bytes);

    const uint8_t *output = jot_send(handle);
    size_t length = jot_size(handle);
    assert(output != NULL && length > 0 && length < SIZE_MAX);
    char *copy = malloc(length + 1);
    assert(copy != NULL);
    memcpy(copy, output, length);
    copy[length] = '\0';
    assert(strstr(copy, expected) != NULL);
    free(copy);
}

int main(void) {
    assert(jot_abi() == JOTKIT_ABI);
    uint32_t first = jot_open();
    uint32_t second = jot_open();
    assert(first != 0 && second != 0 && first != second);
    assert(jot_prepare(first, 0) == NULL);
    assert(jot_prepare(first, UINT32_MAX) == NULL);
    assert(jot_send(first) == NULL);
    expect(first, "{", "\"bad-json\"");
    expect(first, "{\"op\":\"view\"}", "\"content\":[\"0\"]");
    expect(first, "{\"op\":\"press\",\"revision\":0,\"event\":1}", "\"content\":[\"2\"]");
    expect(second, "{\"op\":\"view\"}", "\"content\":[\"0\"]");
    expect(first, "{\"op\":\"press\",\"revision\":0,\"event\":1}", "\"ok\":false");
    expect(first, "{\"op\":\"view\"}", "\"content\":[\"2\"]");
    assert(jot_send(first) == NULL);
    assert(jot_size(first) == 0);
    jot_close(first);
    jot_close(first);
    assert(jot_prepare(first, 1) == NULL);
    assert(jot_send(first) == NULL);
    expect(second, "{\"op\":\"view\"}", "\"content\":[\"0\"]");
    jot_close(second);
    puts("PASS C11 static host, independent sessions, invalid messages and closed handles");
    return 0;
}
