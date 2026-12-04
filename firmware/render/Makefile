# Pictures of the puck's screens, drawn on this computer by the real main/ui.c and LVGL.
#   make        writes puck-screens.png (macOS: it uses sips to turn the BMP into a PNG)
# LVGL comes from ../managed_components, which `idf.py build` fetches.
LVGL := ../managed_components/lvgl__lvgl
OUT := build
CFLAGS := -O1 -w -std=gnu17 -I. -Istubs -I$(LVGL) -I../main -I../../core -DLV_CONF_INCLUDE_SIMPLE \
	-DCONFIG_PR_CHANNEL='"family"' -DCONFIG_PR_NAME='"Puck"'
LVGL_OBJS := $(patsubst $(LVGL)/%.c,$(OUT)/lvgl/%.o,$(shell find $(LVGL)/src -name '*.c'))

puck-screens.png: $(OUT)/render
	$(OUT)/render $(OUT)/puck-screens.bmp
	sips -s format png $(OUT)/puck-screens.bmp --out $@ >/dev/null

$(OUT)/render: render.c ../main/ui.c lv_conf.h $(shell find stubs -name "*.h") $(LVGL_OBJS)
	$(CC) $(CFLAGS) render.c ../main/ui.c $(LVGL_OBJS) -lm -o $@

$(OUT)/lvgl/%.o: $(LVGL)/%.c lv_conf.h
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) -c $< -o $@

clean:
	rm -rf $(OUT)
