# Noise and short-speech Turns (#169)

Turns as the service receives them on `POST /transcribe`: 16 kHz mono 16-bit WAVs. They were made on 4 December 2026 to measure what Workers AI Whisper (`@cf/openai/whisper-large-v3-turbo`) says about noise, for #164. Beside each `<name>.wav` is `<name>.whisper.json`, the model's full answer asked four ways (see `test/whisper-probe.mjs`): `plain` as the service asks today, `vad` with `vad_filter: true`, `en` with `language: "en"`, and `vad_en` with both.

No person spoke any of these. Where each one came from:

| Files | Source |
|---|---|
| `r1b-room-*.wav` (7) | **Real R1 room noise.** R1 B's side button held from adb (`tools/r1/hold-talk.sh`) for 0.1 to 2 s on Channel `test`, recorded by `test/recorder.mjs` on the live service. Only the quiet ones are here (RMS -48 to -68 dBFS). Louder room Turns from the same run were measured but left out, since people may be heard in them. The name is the Turn's length |
| `r1b-speaker-*.wav` (6) | **TTS through a real R1 mic.** The `tts-*` phrases below played from the laptop's speakers while B's button was held, recorded the same way. Real R1 capture of a short word, but a synthetic voice |
| `tts-*.wav` (6) | **TTS straight to file.** Workers AI `@cf/deepgram/aura-2-en`, resampled to 16 kHz mono by ffmpeg, with 0.3 s of faint synthetic hiss either side (`node test/turn-fixtures.mjs --tts`) |
| `synth-*.wav` (7) | **Synthetic noise made in code**: silence, hiss, mains hum, a click, a finger tap, a breath-like burst, pink noise (`node test/turn-fixtures.mjs`). The same samples every run |

Each R1 Turn has about 0.3 s of digital zero about 0.1 s in. B's app sends that, so these files keep it.

To measure again, or to see the table from the saved answers without calling the model:

```
node test/whisper-probe.mjs            # asks the model again and rewrites the .whisper.json files
node test/whisper-probe.mjs --table    # only the table
```
