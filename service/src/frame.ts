// Audio frame header, protocol v0.1 (docs/protocol.md, "Audio frames").
// 8 bytes, big-endian: version(1) codec(1) sender(2) spurt(2) seq(2), then audio.

export const VERSION = 1;
export const HEADER_BYTES = 8;
export const MAX_FRAME_BYTES = 1500;

export interface FrameHeader {
  version: number;
  codec: number;
  sender: number;
  spurt: number;
  seq: number;
}

/** Reads the header, or returns null if the service must drop the frame. */
export function readHeader(frame: ArrayBuffer): FrameHeader | null {
  if (frame.byteLength < HEADER_BYTES || frame.byteLength > MAX_FRAME_BYTES) return null;
  const v = new DataView(frame);
  if (v.getUint8(0) !== VERSION) return null;
  return {
    version: v.getUint8(0),
    codec: v.getUint8(1),
    sender: v.getUint16(2),
    spurt: v.getUint16(4),
    seq: v.getUint16(6),
  };
}

/** Builds a header, used by the test client. */
export function writeHeader(h: Omit<FrameHeader, "version">): Uint8Array {
  const out = new Uint8Array(HEADER_BYTES);
  const v = new DataView(out.buffer);
  v.setUint8(0, VERSION);
  v.setUint8(1, h.codec);
  v.setUint16(2, h.sender);
  v.setUint16(4, h.spurt & 0xffff);
  v.setUint16(6, h.seq & 0xffff);
  return out;
}
