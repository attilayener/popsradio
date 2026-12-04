// Measures a Turn's WAV: its length, its level, and roughly how much of it is
// speech (#169). The service's own code, src/turn-level.ts, which /transcribe uses
// too (#170), handed on to the laptop tools and tests here.
export { WINDOW_MS, ABOVE_FLOOR_DB, MIN_SPEECH_DB, FLOOR_CAP_DB, readWav, measure } from "../src/turn-level.ts";
