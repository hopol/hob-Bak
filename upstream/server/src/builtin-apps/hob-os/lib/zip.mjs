import { readSync, openSync, closeSync, fstatSync } from "node:fs";
import { deflateRawSync } from "node:zlib";

// Precompute CRC32 table
const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function dosDateTime(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  const year = Math.max(1980, d.getFullYear());
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hours = d.getHours();
  const minutes = d.getMinutes();
  const seconds = Math.floor(d.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | (month << 5) | day;
  const dosTime = (hours << 11) | (minutes << 5) | seconds;
  return { dosDate, dosTime };
}

/**
 * Pure Node.js ZIP builder (UTF-8 filenames, deflate or store).
 * entries: [{ name: string, data?: Buffer, isDir?: boolean, mtime?: Date }]
 */
export function buildZipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    let cleanName = String(entry.name || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanName) continue;
    const isDir = Boolean(entry.isDir);
    if (isDir && !cleanName.endsWith("/")) cleanName += "/";
    const nameBuf = Buffer.from(cleanName, "utf8");
    const rawData = isDir ? Buffer.alloc(0) : (entry.data || Buffer.alloc(0));
    const crc = isDir ? 0 : crc32(rawData);
    const { dosDate, dosTime } = dosDateTime(entry.mtime);

    let method = 0;
    let payload = rawData;
    if (!isDir && rawData.length > 64) {
      const compressed = deflateRawSync(rawData, { level: 6 });
      if (compressed.length < rawData.length) {
        method = 8;
        payload = compressed;
      }
    }

    const flags = 0x0800; // UTF-8 filename flag
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(flags, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(flags, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(rawData.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(isDir ? 0x10 : 0x20, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  const count = centralParts.length / 2;
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Math.min(count, 0xffff), 8);
  eocd.writeUInt16LE(Math.min(count, 0xffff), 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
}

function decodeDosDate(dosDate, dosTime) {
  const year = ((dosDate >> 9) & 0x7f) + 1980;
  const month = (dosDate >> 5) & 0x0f;
  const day = dosDate & 0x1f;
  const hours = (dosTime >> 11) & 0x1f;
  const minutes = (dosTime >> 5) & 0x3f;
  const seconds = (dosTime & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(year, month - 1, day, hours, minutes, seconds);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Safely reads ONLY the Central Directory of a ZIP file (never extracts/decompresses).
 * Immune to zip bombs. Caps returned entries.
 */
export function listZipEntries(filePath, maxEntries = 1000) {
  const fd = openSync(filePath, "r");
  try {
    const size = fstatSync(fd).size;
    if (size < 22) throw new Error("File is too small to be a valid ZIP archive");

    const tailSize = Math.min(size, 65557);
    const tail = Buffer.alloc(tailSize);
    readSync(fd, tail, 0, tailSize, size - tailSize);

    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50) {
        const commentLen = tail.readUInt16LE(i + 20);
        if (i + 22 + commentLen === tail.length) {
          eocdPos = i;
          break;
        }
      }
    }
    if (eocdPos === -1) throw new Error("ZIP End of Central Directory record not found");

    const totalEntries = tail.readUInt16LE(eocdPos + 10);
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);

    if (cdOffset === 0xffffffff || cdSize === 0xffffffff || totalEntries === 0xffff) {
      return { entries: [], totalEntries, truncated: true, note: "ZIP64 archive listing is not supported in built-in viewer" };
    }
    if (cdOffset + cdSize > size || cdSize > 32 * 1024 * 1024) {
      throw new Error("ZIP Central Directory is invalid or exceeds safety limit");
    }

    const cdBuf = Buffer.alloc(cdSize);
    readSync(fd, cdBuf, 0, cdSize, cdOffset);

    const entries = [];
    let pos = 0;
    let totalUncompressed = 0;
    let totalCompressed = 0;
    let truncated = false;

    while (pos + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== 0x02014b50) break;
      const flags = cdBuf.readUInt16LE(pos + 8);
      const method = cdBuf.readUInt16LE(pos + 10);
      const dosTime = cdBuf.readUInt16LE(pos + 12);
      const dosDate = cdBuf.readUInt16LE(pos + 14);
      const compSize = cdBuf.readUInt32LE(pos + 20);
      const uncompSize = cdBuf.readUInt32LE(pos + 24);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);

      if (pos + 46 + nameLen > cdBuf.length) break;
      const nameBuf = cdBuf.subarray(pos + 46, pos + 46 + nameLen);
      const name = nameBuf.toString((flags & 0x0800) ? "utf8" : "latin1");
      const isDir = name.endsWith("/");

      totalUncompressed += uncompSize;
      totalCompressed += compSize;

      if (entries.length < maxEntries) {
        entries.push({
          name,
          isDir,
          method: method === 0 ? "store" : method === 8 ? "deflate" : `method-${method}`,
          compressedSize: compSize,
          size: uncompSize,
          mtime: decodeDosDate(dosDate, dosTime),
        });
      } else {
        truncated = true;
      }

      pos += 46 + nameLen + extraLen + commentLen;
    }

    return {
      entries,
      totalEntries,
      totalUncompressed,
      totalCompressed,
      truncated,
      zipBombWarning: totalCompressed > 0 && totalUncompressed / Math.max(totalCompressed, 1) > 100 && totalUncompressed > 10 * 1024 * 1024,
    };
  } finally {
    closeSync(fd);
  }
}
