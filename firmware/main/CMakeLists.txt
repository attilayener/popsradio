idf_component_register(
    SRCS main.c session.c ui.c ../../core/frame.c ../../core/ptt.c ../../core/preroll.c
         ../../core/playout.c ../../core/sounds.c
    INCLUDE_DIRS . ../../core
    REQUIRES esp_wifi esp_event esp_netif nvs_flash json esp_driver_gpio esp_timer esp_ringbuf mbedtls esp_driver_i2c)
