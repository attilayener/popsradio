# Pictures of the OLED's screens, drawn on this computer by the real main/oled_ui.c and LVGL.
#   make        writes oled-screens.png (macOS: it uses sips to turn the BMP into a PNG)
# LVGL comes from ../managed_components, which `idf.py build` fetches.
LVGL := ../managed_components/lvgl__lvgl
OUT := build
CFLAGS := -O1 -w -std=gnu17 -I. -I$(LVGL) -I../main -DLV_CONF_INCLUDE_SIMPLE
LVGL_OBJS := $(patsubst $(LVGL)/%.c,$(OUT)/lvgl/%.o,$(shell find $(LVGL)/src -name '*.c'))

oled-screens.png: $(OUT)/render
	$(OUT)/render $(OUT)/oled-screens.bmp
	sips -s format png $(OUT)/oled-screens.bmp --out $@ >/dev/null

$(OUT)/render: render.c ../main/oled_ui.c ../main/oled_ui.h lv_conf.h $(LVGL_OBJS)
	$(CC) $(CFLAGS) render.c ../main/oled_ui.c $(LVGL_OBJS) -lm -o $@

$(OUT)/lvgl/%.o: $(LVGL)/%.c lv_conf.h
	@mkdir -p $(@D)
	$(CC) $(CFLAGS) -c $< -o $@

clean:
	rm -rf $(OUT)
