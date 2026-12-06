/* Host stand-in: ui.c's DMA buffers are plain memory here. */
#pragma once
#include <stdlib.h>
#define MALLOC_CAP_DMA 0
#define MALLOC_CAP_INTERNAL 0
#define heap_caps_malloc(size, caps) malloc(size)
