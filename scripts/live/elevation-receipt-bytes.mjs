import { crc32, deflateSync } from "node:zlib";

/**
 * Accepts the 39-character dotted key that the live receipt control returned, restricted to ordinary filename
 * segments. Use only the value from the fresh read.
 */
export const dottedReceiptId = (s) => typeof s === "string" && s.length === 39 && /^(?:[a-z0-9_-]+\.)+[a-z0-9_-]+$/i.test(s);

/** A fixed 1x1 PNG. No local file paths, environment data or user content. */
export const receiptBytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
);

/**
 * On the first and only pixel all five PNG predictors are zero. Generates a finite set of lossless encodings of our
 * opaque black grayscale pixel and matches every byte of the IHDR, IDAT (including checksum) and IEND. Does not decode
 * arbitrary server content, or allow a prefix, metadata or extra chunks.
 */
export function recompressedReceipt(bytes) {
    if (bytes.length !== receiptBytes.length || !bytes.subarray(0, 41).equals(receiptBytes.subarray(0, 41)) ||
        !bytes.subarray(56).equals(receiptBytes.subarray(56))) return false;
    for (let filter = 0; filter <= 4; filter++) {
        for (const level of [1, 3, 6, 9]) {
            const payload = deflateSync(Buffer.of(filter, 0, 255), { level });
            if (payload.equals(bytes.subarray(41, 52)) && bytes.readUInt32BE(52) === crc32(bytes.subarray(37, 52))) return true;
        }
    }
    return false;
}
