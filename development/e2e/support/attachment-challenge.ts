import { deflateSync } from "node:zlib";

/** Small, complete PNG fixtures, generated without a browser, fonts or a new image dependency.
 * The eight cells encode a per-run answer only in pixels. Never include the answer in a filename
 * or prompt: echoing supplied text must not pass a real CLI attachment-comprehension journey.
 */
function pngChunk({ type, data }: { type: string; data: Buffer }, _optional = {}): Buffer {
  const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([size, payload, checksum]);
}

function gridPng({ imageCode }: { imageCode: string }, _optional = {}): Buffer {
  const header = Buffer.alloc(13), width = 256, height = 128, stride = width * 3 + 1;
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2; // 8-bit RGB, standard compression/filtering, no interlace.
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Black borders keep adjacent cells with the same color individually countable.
      if (x % 64 < 3 || y % 64 < 3 || x >= width - 3 || y >= height - 3) continue;
      const cell = Math.floor(y / 64) * 4 + Math.floor(x / 64);
      pixels[y * stride + 1 + x * 3 + (imageCode[cell] === "R" ? 0 : 2)] = 255;
    }
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk({ type: "IHDR", data: header }),
    pngChunk({ type: "IDAT", data: deflateSync(pixels) }), pngChunk({ type: "IEND", data: Buffer.alloc(0) })]);
}

export function createAttachmentChallenge({ imageCode, documentCode }: { imageCode: string; documentCode: string }, _optional = {}) {
  if (!/^[RB]{8}$/.test(imageCode)) throw new Error("Attachment image challenge needs exactly eight R or B cells.");
  if (!/^[a-f0-9]{32}$/.test(documentCode)) throw new Error("Attachment document challenge needs 32 lowercase hexadecimal characters.");
  return {
    files: [
      { name: "visual-grid.png", mimeType: "image/png", buffer: gridPng({ imageCode }) },
      { name: "brief.txt", mimeType: "text/plain", buffer: Buffer.from(`Verification code: ${documentCode}\n`, "utf8") },
    ],
    expected: { image_code: imageCode, document_code: documentCode },
    prompt: 'Read both attached files using your native image and file-reading capabilities. Inspect the PNG visually with your image viewer; do not derive colors by decoding pixels with scripts or code. The PNG has eight cells in two rows of four. Read left to right across the top row, then the bottom row. Encode each red cell as R and each blue cell as B. Read the verification code from brief.txt. Reply only with JSON: {"image_code":"the eight letters","document_code":"the code from the document"}. Do not use network, create files, mutate site content, or guess if either attachment is unavailable.',
  };
}
