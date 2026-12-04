/* One thread on the host, so the lock is nothing. */
#pragma once
typedef int SemaphoreHandle_t;
#define portMAX_DELAY 0
#define xSemaphoreCreateMutex() 1
#define xSemaphoreTake(lock, wait) ((void)(lock))
#define xSemaphoreGive(lock) ((void)(lock))
