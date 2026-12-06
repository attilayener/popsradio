# libopus, vendored

[libopus](https://opus-codec.org) 1.5.2 by Xiph.Org and others, under the BSD-3-Clause licence in [`COPYING`](COPYING). It's here for codec 1 (#303, RFC 0002).

This is a copy of the release tarball's portable C, and nothing in it has been changed:

- `celt/`, `silk/`, `silk/float/` and `src/`: the `.c` files that `celt_sources.mk`, `silk_sources.mk` and `opus_sources.mk` list for a floating-point build (`CELT_SOURCES`, `SILK_SOURCES`, `SILK_SOURCES_FLOAT`, `OPUS_SOURCES`, `OPUS_SOURCES_FLOAT`), with those folders' headers.
- `include/`: the public headers.

Some parts are left out: the x86, ARM and MIPS optimisations, the fixed-point build, and 1.5's optional neural network features (`dnn/`, which is deep PLC, DRED and OSCE). None of them is needed for 16 kHz mono speech. Leaving them out means the same sources build anywhere. `Package.swift` sets `OPUS_BUILD`, `VAR_ARRAYS`, `HAVE_LRINT`, `HAVE_LRINTF` and the version.

## Updating it

Check the new release's tarball against Xiph's `SHA256SUMS.txt`, and unpack it. Then, from `ios/PopsRadioKit`:

```sh
./vendor-libopus.sh /path/to/opus-1.x.y "$PWD/Sources/COpus"
```

After that, set `PACKAGE_VERSION` in `Package.swift`, and run `swift test`.

`opus-1.5.2.tar.gz` has SHA-256 `65c1d2f78b9f2fb20082c38cbe47c951ad5839345876e46941612ee87f9a7ce1`.
