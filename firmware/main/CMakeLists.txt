idf_component_register(
    SRCS main.c session.c radio.c ui.c audio.c ../../core/frame.c ../../core/ptt.c ../../core/preroll.c
         ../../core/playout.c ../../core/sounds.c ../../core/sign.c ../../core/json.c ../../core/pairing.c
    INCLUDE_DIRS . ../../core
    REQUIRES esp_wifi esp_event esp_netif nvs_flash json esp_driver_gpio esp_timer esp_ringbuf mbedtls esp_driver_i2c esp_http_client)

# pr_version.h is rewritten on every build, so two builds never carry the same PR_VERSION. ESP-IDF's
# own app version is no use for this: it keeps the commit and the time of the last full rebuild.
if(NOT CMAKE_BUILD_EARLY_EXPANSION)
    add_custom_target(pr_version
        COMMAND ${CMAKE_COMMAND} -DOUT=${CMAKE_CURRENT_BINARY_DIR}/pr_version.h -P ${CMAKE_CURRENT_LIST_DIR}/version.cmake
        BYPRODUCTS ${CMAKE_CURRENT_BINARY_DIR}/pr_version.h)
    add_dependencies(${COMPONENT_LIB} pr_version)
    target_include_directories(${COMPONENT_LIB} PRIVATE ${CMAKE_CURRENT_BINARY_DIR})
endif()
