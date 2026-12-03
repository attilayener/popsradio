# Host tests for the shared C core. The same .c files build inside ESP-IDF unchanged.
# Always rebuilds: macOS make compares times to the second, so quick edits can look up to date.
CC ?= cc
CFLAGS = -std=c11 -Wall -Wextra -Werror -pedantic -g -fsanitize=address,undefined
# Every test_*.c is its own test program, built with every other .c file here. A new module is
# a new pair of files, so two branches can each add one without editing this file.
SRCS = $(filter-out test_%.c,$(wildcard *.c))
TESTS = $(patsubst %.c,%,$(wildcard test_*.c))

test:
	@for t in $(TESTS); do echo "== $$t"; $(CC) $(CFLAGS) -o $$t $(SRCS) $$t.c -lm && ./$$t || exit 1; done

# Writes the five Radio sounds into out/ as WAV files, for listening to.
wavs:
	@mkdir -p out && $(CC) $(CFLAGS) -I. -o out/wavs $(SRCS) tools/wavs.c -lm && ./out/wavs out

clean:
	rm -rf $(TESTS) *.dSYM out

.PHONY: test wavs clean
