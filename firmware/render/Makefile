# Pictures of the puck's and the radio's screens, drawn on this computer by the real
# main/board/<board>/ui.c and LVGL.
#   make        checks the setup form, then writes puck-screens.png and radio-screens.png (sips turns each BMP into a PNG on
#               macOS, ImageMagick's magick elsewhere)
#   make live   opens the screen in a window to press and play with (needs SDL2: brew install sdl2)
# LVGL comes from ../managed_components, which `idf.py build` fetches.
LVGL := ../managed_components/lvgl__lvgl
OUT := build
COMMON := -O1 -w -std=gnu17 -I. -Istubs -I$(LVGL) -I../main -I../../core -DLV_CONF_INCLUDE_SIMPLE
CFLAGS := $(COMMON) -I../main/board/puck -DCONFIG_PR_CHANNEL='"family"' -DCONFIG_PR_NAME='"Puck"'
RADIO_CFLAGS := $(COMMON) -I../main/board/radio
LVGL_OBJS := $(patsubst $(LVGL)/%.c,$(OUT)/lvgl/%.o,$(shell find $(LVGL)/src -name '*.c'))
PNG = $(if $(shell command -v sips),sips -s format png $(1) --out $(2) >/dev/null,magick $(1) $(2))

all: puck-screens.png radio-screens.png

puck-screens.png: $(OUT)/render $(OUT)/form_test
	$(OUT)/form_test
	$(OUT)/render $(OUT)/puck-screens.bmp
	$(call PNG,$(OUT)/puck-screens.bmp,$@)

radio-screens.png: $(OUT)/radio
	$(OUT)/radio $(OUT)/radio-screens.bmp
	$(call PNG,$(OUT)/radio-screens.bmp,$@)

$(OUT)/radio: radio.c ../main/board/radio/ui.c ../../core/screen.c ../../core/screen.h ../main/board/radio/ui.h ../main/board/radio/lcd.h lv_conf.h $(shell find stubs -name "*.h") $(LVGL_OBJS)
	$(CC) $(RADIO_CFLAGS) radio.c ../main/board/radio/ui.c ../../core/screen.c $(LVGL_OBJS) -lm -o $@

$(OUT)/render: render.c ../main/board/puck/ui.c ../../core/screen.c ../../core/screen.h lv_conf.h $(shell find stubs -name "*.h") $(LVGL_OBJS)
	$(CC) $(CFLAGS) render.c ../main/board/puck/ui.c ../../core/screen.c $(LVGL_OBJS) -lm -o $@

# The setup page's form reading (main/form.c), which needs no LVGL.
$(OUT)/form_test: form_test.c ../main/form.c ../main/form.h
	@mkdir -p $(OUT)
	$(CC) -O1 -Wall -I../main form_test.c ../main/form.c -o $@

$(OUT)/lvgl/%.o: $(LVGL)/%.c lv_conf.h
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) -c $< -o $@

# The window builds its own LVGL, with the SDL driver turned on.
SDL_FLAGS := $(shell pkg-config --cflags sdl2) -DLV_USE_SDL=1 -DLV_USE_SNAPSHOT=1
LIVE_OBJS := $(patsubst $(OUT)/lvgl/%,$(OUT)/live-lvgl/%,$(LVGL_OBJS))

live: $(OUT)/live
	$(OUT)/live

$(OUT)/live: live.c ../main/board/puck/ui.c ../../core/screen.c ../../core/screen.h lv_conf.h $(shell find stubs -name "*.h") $(LIVE_OBJS)
	$(CC) $(CFLAGS) $(SDL_FLAGS) live.c ../main/board/puck/ui.c ../../core/screen.c $(LIVE_OBJS) $(shell pkg-config --libs sdl2) -lm -o $@

$(OUT)/live-lvgl/%.o: $(LVGL)/%.c lv_conf.h
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) $(SDL_FLAGS) -c $< -o $@

.PHONY: all live clean
clean:
	rm -rf $(OUT)
