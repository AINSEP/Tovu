import assert from "node:assert/strict";
import test from "node:test";
import { inflateSync } from "node:zlib";
import { createAttachmentChallenge } from "../support/attachment-challenge.js";

const imageCode = "RBBRBRRB", documentCode = "f13918a64d83442ca8b44eff53c615c3";

test("attachment challenge hides both answers from prompts and filenames", () => {
  const challenge = createAttachmentChallenge({ imageCode, documentCode });
  assert.deepEqual(challenge.expected, { image_code: imageCode, document_code: documentCode });
  assert.equal(challenge.files.length, 2);
  for (const code of [imageCode, documentCode]) {
    assert.equal(challenge.prompt.includes(code), false);
    assert.equal(challenge.files.some(file => file.name.includes(code)), false);
  }
  const document = challenge.files.find(file => file.name === "brief.txt")!;
  assert.equal(document.mimeType, "text/plain");
  assert.equal(document.buffer.toString("utf8"), `Verification code: ${documentCode}\n`);
});

test("challenge image is a complete RGB PNG whose eight cells encode the independent answer", () => {
  const image = createAttachmentChallenge({ imageCode, documentCode }).files.find(file => file.name === "visual-grid.png")!;
  assert.equal(image.mimeType, "image/png");
  assert.deepEqual(image.buffer.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const chunks: Array<{ type: string; data: Buffer }> = [];
  for (let offset = 8; offset < image.buffer.length;) {
    const size = image.buffer.readUInt32BE(offset);
    chunks.push({ type: image.buffer.toString("ascii", offset + 4, offset + 8), data: image.buffer.subarray(offset + 8, offset + 8 + size) });
    offset += size + 12;
    assert.ok(offset <= image.buffer.length, "no truncated PNG chunk");
  }
  assert.deepEqual(chunks.map(chunk => chunk.type), ["IHDR", "IDAT", "IEND"]);
  assert.equal(chunks[0]!.data.readUInt32BE(0), 256);
  assert.equal(chunks[0]!.data.readUInt32BE(4), 128);
  assert.deepEqual([...chunks[0]!.data.subarray(8)], [8, 2, 0, 0, 0], "8-bit RGB, no interlace");
  assert.equal(image.buffer.subarray(-4).toString("hex"), "ae426082", "standard IEND CRC");
  const pixels = inflateSync(chunks[1]!.data), stride = 256 * 3 + 1;
  assert.equal(pixels.length, stride * 128);
  for (let row = 0; row < 128; row++) assert.equal(pixels[row * stride], 0, "unfiltered scanline");
  const observed = Array.from({ length: 8 }, (_, cell) => {
    const x = (cell % 4) * 64 + 32, y = Math.floor(cell / 4) * 64 + 32;
    const rgb = [...pixels.subarray(y * stride + 1 + x * 3, y * stride + 1 + x * 3 + 3)];
    assert.ok(rgb.join() === "255,0,0" || rgb.join() === "0,0,255", "cell is exactly red or blue");
    return rgb[0] === 255 ? "R" : "B";
  }).join("");
  assert.equal(observed, imageCode);
});

test("attachment challenge rejects ambiguous image grids and malformed document nonces", () => {
  for (const value of ["", "RBBR", "RBBRBRRX", "rbbrrbbr"]) {
    assert.throws(() => createAttachmentChallenge({ imageCode: value, documentCode }), /eight R or B cells/);
  }
  assert.throws(() => createAttachmentChallenge({ imageCode, documentCode: "nonce in the prompt" }), /32 lowercase hexadecimal characters/);
});
