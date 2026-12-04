# Writes OUT, a header that names this build: the commit it was built from and when.
# Runs on every build (see CMakeLists.txt). A tag named firmware-v<number> shows up here by itself.
execute_process(COMMAND git describe --always --dirty --match "firmware-v*"
                WORKING_DIRECTORY ${CMAKE_CURRENT_LIST_DIR}
                OUTPUT_VARIABLE rev OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
if(NOT rev)
    set(rev "unknown")
endif()
string(TIMESTAMP built "%Y-%m-%d %H:%M")
file(WRITE ${OUT} "#define PR_VERSION \"${rev} ${built}\"\n")
