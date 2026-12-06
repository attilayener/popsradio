// The pairing screen's QR code, made in the page (talk-qr.js). The expected modules are
// libqrencode 4's output (`qrencode -l M -8 -m 0 -t ASCII <text>`), an independent encoder,
// with its chosen mask. Run: node --test talk/talk-qr.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { qrModules, qrSvg } from "./talk-qr.js";

const rows = (grid) => grid.map((r) => r.map((d) => (d ? "1" : "0")).join(""));

// The Portal's add URL with a code, as RFC 0003's example gives it: version 4, mask 2.
const ADD_URL = [
  "111111100010000000111101001111111",
  "100000100111000111100000101000001",
  "101110101101101010110111101011101",
  "101110101110000100001010101011101",
  "101110101010011111010101001011101",
  "100000101000111000100100001000001",
  "111111101010101010101010101111111",
  "000000001101100010000111000000000",
  "101111100001011011001011001111100",
  "010010000100010011011001001101111",
  "001011101001111110100010011010110",
  "100001001101110010100111100011111",
  "000010101110001010011010000111011",
  "100011010101000100101101101000111",
  "101011101100010111101110111000110",
  "101111001101010100011100011101100",
  "011100110000101101000010010110001",
  "000000011000101011111101011101101",
  "011100111110000100001110111110100",
  "111101000101111110010100111111101",
  "001000111010001000101010110111001",
  "100101011101110110110001001001001",
  "100000100011010001101100100101010",
  "100010011100001010110110000001111",
  "101011111101110001010010111111010",
  "000000001011011011111101100010111",
  "111111100100111101000111101010110",
  "100000101001011001111111100011101",
  "101110101111001110010000111111011",
  "101110101010101100101011010010111",
  "101110101101101110101011001100000",
  "100000100101000100001110000011100",
  "111111101011100111010001110101010",
];

// "HELLO": version 1, mask 3.
const HELLO = [
  "111111101001001111111",
  "100000101111001000001",
  "101110100010101011101",
  "101110101010101011101",
  "101110100001001011101",
  "100000100001101000001",
  "111111101010101111111",
  "000000001001100000000",
  "101101110101101001011",
  "011011010111111001100",
  "100010100101000000011",
  "101100010001001111010",
  "010111111000100100101",
  "000000001111001000101",
  "111111101001100100000",
  "100000101010000111110",
  "101110100000111111011",
  "101110101011001011110",
  "101110101100101100100",
  "100000100010010110001",
  "111111101010010100000",
];

test("the Portal's add URL encodes module for module as libqrencode does", () => {
  assert.deepEqual(rows(qrModules("https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM", { mask: 2 })), ADD_URL);
  // and it picks the same mask, by the standard's penalty
  assert.deepEqual(rows(qrModules("https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM")), ADD_URL);
});

test("a short text is version 1, module for module", () => {
  assert.deepEqual(rows(qrModules("HELLO", { mask: 3 })), HELLO);
});

test("with the mask it chooses, the finders and timing are where they belong", () => {
  // Finders and timing don't depend on the mask.
  const g = rows(qrModules("https://popsradio.chrisbarlow.nz/portal/add?code=K7P2XM"));
  assert.equal(g.length, 33);
  assert.equal(g[0].slice(0, 7), "1111111");
  assert.equal(g[6].slice(8, 25), "10101010101010101");
});

test("a longer text takes a larger version, and too long is refused", () => {
  assert.equal(qrModules("x".repeat(150)).length, 49); // version 8, as libqrencode chooses
  assert.throws(() => qrModules("x".repeat(300)));
});

test("the SVG has a quiet zone of 4 modules", () => {
  assert.match(qrSvg("HELLO"), /viewBox="0 0 29 29"/);
});
