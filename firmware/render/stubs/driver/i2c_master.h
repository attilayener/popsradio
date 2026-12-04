/* The host's power chip: nothing can be written to it, and render.c says what each register reads. */
#pragma once
#include <stddef.h>
#include <stdint.h>
typedef struct { uint16_t device_address; uint32_t scl_speed_hz; } i2c_device_config_t;
typedef void *i2c_master_dev_handle_t;
static inline int i2c_master_bus_add_device(void *bus, const i2c_device_config_t *c, i2c_master_dev_handle_t *d) { return *d = (void *)1, 0; }
static inline int i2c_master_bus_rm_device(i2c_master_dev_handle_t d) { return 0; }
static inline int i2c_master_transmit(i2c_master_dev_handle_t d, const uint8_t *b, size_t n, int ms) { return -1; }
uint8_t render_pmic_read(uint8_t reg);
static inline int i2c_master_transmit_receive(i2c_master_dev_handle_t d, const uint8_t *w, size_t wn, uint8_t *r, size_t rn, int ms) { return *r = render_pmic_read(*w), 0; }
