# Host tests for the shared C core. The same .c files build inside ESP-IDF unchanged.
# Always rebuilds: macOS make compares times to the second, so quick edits can look up to date.
CC ?= cc
CFLAGS = -std=c11 -Wall -Wextra -Werror -pedantic -g -fsanitize=address,undefined
SRCS = frame.c ptt.c preroll.c

test:
	$(CC) $(CFLAGS) -o test_core $(SRCS) test_core.c
	./test_core

clean:
	rm -rf test_core test_core.dSYM

.PHONY: test clean
