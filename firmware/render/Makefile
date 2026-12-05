# Pictures of the puck's screens, drawn on this computer by the real main/board/puck/ui.c and LVGL.
#   make        checks the setup form, then writes puck-screens.png (macOS: it uses sips to turn the BMP into a PNG)
#   make live   opens the screen in a window to press and play with (needs SDL2: brew install sdl2)
# LVGL comes from ../managed_components, which `idf.py build` fetches.
LVGL := ../managed_components/lvgl__lvgl
OUT := build
CFLAGS := -O1 -w -std=gnu17 -I. -Istubs -I$(LVGL) -I../main -I../main/board/puck -I../../core -DLV_CONF_INCLUDE_SIMPLE \
	-DCONFIG_PR_CHANNEL='"family"' -DCONFIG_PR_NAME='"Puck"'
LVGL_OBJS := $(patsubst $(LVGL)/%.c,$(OUT)/lvgl/%.o,$(shell find $(LVGL)/src -name '*.c'))

puck-screens.png: $(OUT)/render $(OUT)/form_test
	$(OUT)/form_test
	$(OUT)/render $(OUT)/puck-screens.bmp
	sips -s format png $(OUT)/puck-screens.bmp --out $@ >/dev/null

$(OUT)/render: render.c ../main/board/puck/ui.c lv_conf.h $(shell find stubs -name "*.h") $(LVGL_OBJS)
	$(CC) $(CFLAGS) render.c ../main/board/puck/ui.c $(LVGL_OBJS) -lm -o $@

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

$(OUT)/live: live.c ../main/board/puck/ui.c lv_conf.h $(shell find stubs -name "*.h") $(LIVE_OBJS)
	$(CC) $(CFLAGS) $(SDL_FLAGS) live.c ../main/board/puck/ui.c $(LIVE_OBJS) $(shell pkg-config --libs sdl2) -lm -o $@

$(OUT)/live-lvgl/%.o: $(LVGL)/%.c lv_conf.h
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) $(SDL_FLAGS) -c $< -o $@

.PHONY: live clean
clean:
	rm -rf $(OUT)
