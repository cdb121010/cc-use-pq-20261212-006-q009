/* A closed, synthetic dock controller. The only executable built by this lab. */
#include <stdint.h>
#include <stdio.h>
#include <unistd.h>
#include <string.h>

#define QUIET __attribute__((no_instrument_function))
#define STAGE __attribute__((noinline))
extern char __executable_start;
static uint32_t seq, tick, job, box, weight, scan, requested, blocked, jam, mode;
static uint8_t used[3], cap[3], owner[4097], lane, status;
enum { READY, LOADED, UNREADABLE, OVERSIZE, CLOSED, FULL, JAMMED, ABSENT, CLEARED };

static QUIET void put32(uint8_t *at, uint32_t n) {
    memcpy(at, &n, sizeof n);
}

static QUIET void emit(uint8_t kind, void *fn, void *caller) {
    uint8_t frame[48] = {'Q','Y',1,kind};
    uint64_t base = (uintptr_t)&__executable_start;
    uint64_t callee = (uintptr_t)fn - base;
    uint64_t site = (uintptr_t)caller - base;
    put32(frame+4, ++seq);
    put32(frame+8, tick);
    put32(frame+12, job);
    memcpy(frame+16, &callee, 8);
    memcpy(frame+24, &site, 8);
    frame[32] = lane;
    frame[33] = status;
    memcpy(frame+34, used, 3);
    frame[37] = mode;
    frame[38] = weight & 255;
    frame[39] = weight >> 8;
    put32(frame+40, box);
    uint32_t digest = 2166136261u;
    for (int i=0; i<44; ++i) digest = (digest ^ frame[i]) * 16777619u;
    put32(frame+44, digest);
    if (write(3, frame, sizeof frame) != sizeof frame) _exit(7);
}

QUIET void __cyg_profile_func_enter(void *fn, void *caller) {
    emit(1, fn, caller);
}

QUIET void __cyg_profile_func_exit(void *fn, void *caller) {
    emit(2, fn, caller);
}

STAGE static int light(unsigned pass) {
    tick += 2;
    if (scan == 2 || (scan == 1 && pass == 0)) {
        status = UNREADABLE;
        return 0;
    }
    status = READY;
    return 1;
}

STAGE static int identify(void) {
    if (!light(0) && !light(1)) return 0;
    ++tick;
    if (weight > 120) {
        status = OVERSIZE;
        return 0;
    }
    return 1;
}

STAGE static int reserve(void) {
    ++tick;
    if (blocked & (1u << lane)) {
        status = CLOSED;
        return 0;
    }
    if (used[lane] >= cap[lane]) {
        status = FULL;
        return 0;
    }
    ++used[lane];
    status = READY;
    return 1;
}

STAGE static int gate(void) {
    tick += 3 + weight / 40;
    if (jam & (1u << lane)) {
        status = JAMMED;
        return 0;
    }
    owner[box] = lane + 1;
    status = LOADED;
    return 1;
}

STAGE static void unwind(void) {
    ++tick;
    --used[lane];
}

STAGE static int divert(void) {
    for (int i=0; i<3; ++i) {
        lane = (requested + i) % 3;
        if (!reserve()) continue;
        if (gate()) return 1;
        unwind();
    }
    lane = 255;
    return 0;
}

STAGE static void collect(void) {
    tick += 2;
    if (!owner[box]) {
        status = ABSENT;
        return;
    }
    lane = owner[box] - 1;
    --used[lane];
    owner[box] = 0;
    status = CLEARED;
}

STAGE static void operate(void) {
    if (mode) collect();
    else if (identify()) divert();
    ++tick;
}

QUIET int main(void) {
    if (scanf("%hhu %hhu %hhu", &cap[0], &cap[1], &cap[2]) != 3) return 2;
    unsigned at;
    while (scanf("%u %u %u %u %u %u %u %u", &at, &box, &mode, &requested,
                 &weight, &scan, &blocked, &jam) == 8) {
        if (box < 1 || box > 4096 || requested > 2 || weight > 65535 || mode > 1) return 3;
        if (tick < at) tick = at;
        lane = 255;
        status = READY;
        ++job;
        operate();
        printf("%u %u %u %u %u\n", job, box, status, lane, tick);
    }
    return ferror(stdin) || fflush(stdout) ? 5 : 0;
}
