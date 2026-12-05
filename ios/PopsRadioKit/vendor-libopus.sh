#!/bin/bash
# Copies libopus's portable C (the floating-point build, no SIMD, no DNN) from an unpacked
# release into Sources/COpus (#303). See Sources/COpus/README.md.
#
#   ./vendor-libopus.sh /path/to/opus-1.x.y "$PWD/Sources/COpus"
set -euo pipefail
src=$1; dst=$2
cd "$src"
files() { # the .c files in make variable $2 of $1
  awk -v v="$2" '$1==v && $2=="=" {on=1; next} on && NF==0 {on=0} on {gsub(/\\/,""); if ($1!="") print $1}' "$1"
}
rm -rf "$dst/celt" "$dst/silk" "$dst/src" "$dst/include"
mkdir -p "$dst/include"
{ files celt_sources.mk CELT_SOURCES; files silk_sources.mk SILK_SOURCES; files silk_sources.mk SILK_SOURCES_FLOAT
  files opus_sources.mk OPUS_SOURCES; files opus_sources.mk OPUS_SOURCES_FLOAT; } |
while read -r f; do mkdir -p "$dst/$(dirname "$f")"; cp "$f" "$dst/$f"; done
for d in celt silk silk/float src; do cp $d/*.h "$dst/$d/"; done
cp include/*.h "$dst/include/"
cp COPYING "$dst/COPYING"
