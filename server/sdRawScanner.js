import fs from 'fs';
import path from 'path';

export const SD_MIME_MAP = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  heic: 'image/heic', heif: 'image/heif',
  cr2: 'image/x-canon-cr2', nef: 'image/x-nikon-nef', arw: 'image/x-sony-arw',
  dng: 'image/x-adobe-dng', mp4: 'video/mp4', mov: 'video/quicktime',
  m4v: 'video/x-m4v', '3gp': 'video/3gpp', avi: 'video/x-msvideo',
  mkv: 'video/x-matroska', mp3: 'audio/mpeg', wav: 'audio/wav',
  m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip', txt: 'text/plain', csv: 'text/csv'
};

export function isSdRecoveryFolder(name) {
  const lower = (name || '').toLowerCase();
  return (
    lower === '$recycle.bin' ||
    lower === '.trashes' ||
    lower.startsWith('.trash') ||
    lower === 'lost.dir' ||
    lower === '.thumbnails' ||
    /^found\.\d{3}$/.test(lower)
  );
}

export function isIgnoredSystemFolder(name) {
  const lower = (name || '').toLowerCase();
  return lower === 'system volume information' || lower === '.spotlight-v100' || lower === '.fseventsd';
}

/**
 * Sector-aligned read from a raw Windows/Linux block/volume file descriptor (capped in 1MB I/O steps).
 */
export function readAligned(fd, offset, length) {
  const alignedOff = Math.floor(offset / 512) * 512;
  const delta = offset - alignedOff;
  const alignedLen = Math.ceil((delta + length) / 512) * 512;
  const buf = Buffer.allocUnsafe(alignedLen);
  const STEP = 1024 * 1024;
  let totalRead = 0;
  while (totalRead < alignedLen) {
    const toRead = Math.min(STEP, alignedLen - totalRead);
    const n = fs.readSync(fd, buf, totalRead, toRead, alignedOff + totalRead);
    totalRead += n;
    if (n < toRead) break;
  }
  if (totalRead <= delta) return Buffer.alloc(0);
  const available = Math.min(length, totalRead - delta);
  return buf.subarray(delta, delta + available);
}

async function readAlignedAsync(fh, offset, length) {
  const alignedOff = Math.floor(offset / 512) * 512;
  const delta = offset - alignedOff;
  const alignedLen = Math.ceil((delta + length) / 512) * 512;
  const buf = Buffer.allocUnsafe(alignedLen);
  const STEP = 1024 * 1024;
  let totalRead = 0;
  while (totalRead < alignedLen) {
    const toRead = Math.min(STEP, alignedLen - totalRead);
    const { bytesRead } = await fh.read(buf, totalRead, toRead, alignedOff + totalRead);
    totalRead += bytesRead;
    if (bytesRead < toRead) break;
  }
  if (totalRead <= delta) return Buffer.alloc(0);
  const available = Math.min(length, totalRead - delta);
  return buf.subarray(delta, delta + available);
}

export function detectMagicMime(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mimeType: 'image/jpeg', ext: 'jpg' };
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return { mimeType: 'image/png', ext: 'png' };
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return { mimeType: 'image/gif', ext: 'gif' };
  if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) {
    const tag = buf.subarray(8, 12).toString('ascii');
    if (tag === 'WEBP') return { mimeType: 'image/webp', ext: 'webp' };
    if (tag === 'AVI ') return { mimeType: 'video/x-msvideo', ext: 'avi' };
    if (tag === 'WAVE') return { mimeType: 'audio/wav', ext: 'wav' };
  }
  if (buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0x00 && buf[8] === 0x43 && buf[9] === 0x52) {
    return { mimeType: 'image/x-canon-cr2', ext: 'cr2' };
  }
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii').trim();
    if (brand === 'qt') return { mimeType: 'video/quicktime', ext: 'mov' };
    if (brand === 'M4A') return { mimeType: 'audio/mp4', ext: 'm4a' };
    return { mimeType: 'video/mp4', ext: 'mp4' };
  }
  if (buf.subarray(0, 5).toString('ascii') === '%PDF-') return { mimeType: 'application/pdf', ext: 'pdf' };
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) return { mimeType: 'application/zip', ext: 'zip' };
  return null;
}

export function extractCr2PreviewRangeFromFd(fd, fileOffset = 0, maxBytes = 512 * 1024) {
  const buf = readAligned(fd, fileOffset, maxBytes);
  return findCr2Info(buf, buf.length);
}

export function extractCr2PreviewRangeFromFile(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const readLen = Math.min(stat.size, 512 * 1024);
    const buf = Buffer.allocUnsafe(readLen);
    fs.readSync(fd, buf, 0, readLen, 0);
    return findCr2Info(buf, stat.size);
  } finally {
    fs.closeSync(fd);
  }
}

// --- End-offset parsers ---

function findCr2Info(buf, maxLen) {
  if (buf.length < 16) return null;
  if (
    buf[0] !== 0x49 || buf[1] !== 0x49 || buf[2] !== 0x2a || buf[3] !== 0x00 ||
    buf[8] !== 0x43 || buf[9] !== 0x52
  ) {
    return null;
  }

  let ifdOff = buf.readUInt32LE(4);
  const bufLimit = buf.length;
  let maxEnd = 0;
  let previewOffset = 0;
  let previewLength = 0;
  let thumbOffset = 0;
  let dateTaken = null;
  let ifdIndex = 0;

  while (ifdOff >= 16 && ifdOff + 2 < bufLimit && ifdIndex < 8) {
    const numEntries = buf.readUInt16LE(ifdOff);
    const tableEnd = ifdOff + 2 + numEntries * 12 + 4;
    if (numEntries === 0 || numEntries > 256 || tableEnd > bufLimit) break;

    let stripOff = 0;
    let stripLen = 0;
    let jifOff = 0;
    for (let i = 0; i < numEntries; i++) {
      const eOff = ifdOff + 2 + i * 12;
      const tag = buf.readUInt16LE(eOff);
      const count = buf.readUInt32LE(eOff + 4);
      const val = buf.readUInt32LE(eOff + 8);
      if (tag === 0x0111 && count === 1) stripOff = val;
      if (tag === 0x0117 && count === 1) stripLen = val;
      if (tag === 0x0201 && count === 1) jifOff = val;
      // ModifyDate (0x0132): 20-byte ASCII "YYYY:MM:DD HH:MM:SS\0"
      if (tag === 0x0132 && count === 20 && val > 16 && val + 19 <= bufLimit && !dateTaken) {
        const s = buf.subarray(val, val + 19).toString('ascii');
        const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
        if (m) {
          const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}`);
          if (!isNaN(d.getTime())) {
            dateTaken = d.toISOString();
          }
        }
      }
    }

    if (ifdIndex === 0 && stripOff > 0 && stripLen > 1024 && stripOff + stripLen <= maxLen) {
      previewOffset = stripOff;
      previewLength = stripLen;
    }
    if (ifdIndex === 1 && jifOff > 0) {
      thumbOffset = jifOff;
    }
    if (stripOff > 0 && stripLen > 0 && stripOff + stripLen <= maxLen) {
      maxEnd = Math.max(maxEnd, stripOff + stripLen);
    }

    ifdOff = buf.readUInt32LE(ifdOff + 2 + numEntries * 12);
    ifdIndex++;
  }

  if (maxEnd < 1024) return null;
  return { end: maxEnd, previewOffset, previewLength, thumbOffset, dateTaken };
}

function findJpegEnd(buf, maxLen) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return -1;
  const third = buf[3];
  const valid =
    (third >= 0xe0 && third <= 0xef) ||
    third === 0xdb || third === 0xc0 || third === 0xc2 || third === 0xc4 || third === 0xfe || third === 0xdd;
  if (!valid) return -1;

  let pos = 2;
  const limit = Math.min(buf.length, maxLen);

  while (pos + 3 < limit) {
    if (buf[pos] !== 0xff) return -1;
    while (pos < limit && buf[pos] === 0xff) pos++;
    if (pos >= limit) break;
    const marker = buf[pos++];
    if (marker === 0x00) continue;
    if (marker === 0xd9) return pos;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;

    if (pos + 2 > limit) break;
    const segLen = buf.readUInt16BE(pos);
    if (segLen < 2 || pos + segLen > limit) return -1;
    pos += segLen;

    if (marker === 0xda) {
      while (pos + 1 < limit) {
        if (buf[pos] === 0xff) {
          const next = buf[pos + 1];
          if (next === 0xd9) return pos + 2;
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            pos += 2;
            continue;
          }
          if (next === 0xda || next === 0xc4 || next === 0xdb || (next >= 0xe0 && next <= 0xef) || next === 0xfe) {
            break;
          }
        }
        pos++;
      }
      if (pos + 1 >= limit) return -1;
    }
  }
  return -1;
}

function findPngEnd(buf, maxLen) {
  if (buf.length < 16) return -1;
  let pos = 8;
  const limit = Math.min(buf.length, maxLen);
  while (pos + 12 <= limit) {
    const chunkLen = buf.readUInt32BE(pos);
    if (chunkLen > 32 * 1024 * 1024) return -1;
    const t0 = buf[pos + 4], t1 = buf[pos + 5], t2 = buf[pos + 6], t3 = buf[pos + 7];
    if (![t0, t1, t2, t3].every((b) => (b >= 65 && b <= 90) || (b >= 97 && b <= 122))) return -1;
    const nextPos = pos + 12 + chunkLen;
    if (nextPos > limit) return -1;
    if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) return nextPos;
    pos = nextPos;
  }
  return -1;
}

function findRiffEnd(buf, maxLen) {
  if (buf.length < 12) return -1;
  const totalSize = buf.readUInt32LE(4) + 8;
  if (totalSize < 24 || totalSize > maxLen || totalSize > buf.length) return -1;
  return totalSize;
}

function findBmpEnd(buf, maxLen) {
  if (buf.length < 26) return -1;
  if (buf[6] !== 0 || buf[7] !== 0 || buf[8] !== 0 || buf[9] !== 0) return -1;
  const totalSize = buf.readUInt32LE(2);
  const pixelOffset = buf.readUInt32LE(10);
  const dibSize = buf.readUInt32LE(14);
  if (![12, 40, 52, 56, 108, 124].includes(dibSize)) return -1;
  if (totalSize < 64 || pixelOffset >= totalSize || totalSize > maxLen || totalSize > buf.length) return -1;
  return totalSize;
}

const KNOWN_BMFF_BOXES = new Set([
  'ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'meta', 'udta', 'uuid', 'pnot', 'moof', 'sidx', 'mfra', 'pdin', 'junk'
]);

function findIsoBmffEnd(buf, maxLen) {
  if (buf.length < 16) return -1;
  let pos = 0;
  const limit = Math.min(buf.length, maxLen);
  let sawMoovOrMdat = false;
  let boxCount = 0;

  while (pos + 8 <= limit) {
    let boxSize = buf.readUInt32BE(pos);
    const boxType = buf.subarray(pos + 4, pos + 8).toString('ascii');
    if (!KNOWN_BMFF_BOXES.has(boxType)) break;
    if (boxSize === 1) {
      if (pos + 16 > limit) break;
      const hi = buf.readUInt32BE(pos + 8);
      const lo = buf.readUInt32BE(pos + 12);
      if (hi > 0) break;
      boxSize = lo;
    } else if (boxSize === 0) {
      break;
    }
    if (boxSize < 8 || pos + boxSize > limit) break;
    if (boxType === 'moov' || boxType === 'mdat') sawMoovOrMdat = true;
    pos += boxSize;
    boxCount++;
  }
  return boxCount >= 2 && sawMoovOrMdat && pos >= 1024 ? pos : -1;
}

function findPdfEnd(buf, maxLen) {
  if (buf.length < 16) return -1;
  if (buf[5] !== 0x31 && buf[5] !== 0x32) return -1;
  const limit = Math.min(buf.length, maxLen);
  let lastEof = -1;
  for (let i = 16; i + 5 <= limit; i++) {
    if (buf[i] === 0x25 && buf[i + 1] === 0x50 && buf[i + 2] === 0x44 && buf[i + 3] === 0x46 && buf[i + 4] === 0x2d) break;
    if (buf[i] === 0x25 && buf[i + 1] === 0x25 && buf[i + 2] === 0x45 && buf[i + 3] === 0x4f && buf[i + 4] === 0x46) {
      let end = i + 5;
      if (end < limit && buf[end] === 0x0d) end++;
      if (end < limit && buf[end] === 0x0a) end++;
      lastEof = end;
      if (end + 16 < limit && buf[end] === 0 && buf[end + 1] === 0 && buf[end + 2] === 0) break;
    }
  }
  return lastEof >= 100 ? lastEof : -1;
}

function findZipEnd(buf, maxLen) {
  if (buf.length < 30) return null;
  const limit = Math.min(buf.length, maxLen);
  let detectedType = { mimeType: 'application/zip', ext: 'zip' };
  const headText = buf.subarray(0, Math.min(4096, limit)).toString('latin1');
  if (headText.includes('word/')) {
    detectedType = { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx' };
  } else if (headText.includes('xl/')) {
    detectedType = { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ext: 'xlsx' };
  } else if (headText.includes('ppt/')) {
    detectedType = { mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx' };
  }

  for (let i = 30; i + 22 <= limit; i++) {
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      const commentLen = buf.readUInt16LE(i + 20);
      const end = i + 22 + commentLen;
      if (end <= limit) return { end, ...detectedType };
    }
  }
  return null;
}

// --- FAT32 Helpers ---

function decodeFatDateTime(dateWord, timeWord) {
  if (!dateWord) return new Date().toISOString();
  const year = ((dateWord >> 9) & 0x7f) + 1980;
  const month = Math.max(1, Math.min(12, (dateWord >> 5) & 0x0f)) - 1;
  const day = Math.max(1, Math.min(31, dateWord & 0x1f));
  const hours = Math.min(23, (timeWord >> 11) & 0x1f);
  const minutes = Math.min(59, (timeWord >> 5) & 0x3f);
  const seconds = Math.min(59, (timeWord & 0x1f) * 2);
  return new Date(year, month, day, hours, minutes, seconds).toISOString();
}

function parseLfnPart(entry) {
  const offsets = [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30];
  let chars = '';
  for (const off of offsets) {
    const code = entry.readUInt16LE(off);
    if (code === 0x0000 || code === 0xffff) break;
    chars += String.fromCharCode(code);
  }
  return chars;
}

function parseShortName(entry) {
  const base = entry.subarray(0, 8).toString('ascii').replace(/\s+$/, '');
  const ext = entry.subarray(8, 11).toString('ascii').replace(/\s+$/, '');
  const cleanBase = base.replace(/^\xE5/, '_');
  return ext ? `${cleanBase}.${ext}` : cleanBase;
}

export function getRawVolumePath(drive) {
  if (process.platform === 'win32') {
    const id = (drive.deviceId || drive.mount || '').replace(/[\\/]+$/, '');
    return `\\\\.\\${id}`;
  }
  return drive.deviceId || null;
}

function parseFat32Context(fd, totalDriveSize) {
  const boot = readAligned(fd, 0, 512);
  if (boot.length < 512 || boot[510] !== 0x55 || boot[511] !== 0xaa) return null;

  let partOffset = 0;
  let vbr = boot;
  const fsBoot = boot.subarray(82, 87).toString('ascii');
  if (fsBoot !== 'FAT32') {
    for (let p = 0; p < 4; p++) {
      const pOff = 446 + p * 16;
      const pType = boot[pOff + 4];
      const lbaStart = boot.readUInt32LE(pOff + 8);
      if ([0x0b, 0x0c].includes(pType) && lbaStart > 0) {
        partOffset = lbaStart * 512;
        vbr = readAligned(fd, partOffset, 512);
        break;
      }
    }
  }

  if (vbr.length < 512 || vbr.subarray(82, 87).toString('ascii') !== 'FAT32') return null;

  const bytesPerSector = vbr.readUInt16LE(11);
  const sectorsPerCluster = vbr[13];
  const reservedSectors = vbr.readUInt16LE(14);
  const numFats = vbr[16];
  const fatSizeSectors = vbr.readUInt32LE(36);
  const rootCluster = vbr.readUInt32LE(44);
  const totalSectors = vbr.readUInt32LE(32);

  if (bytesPerSector < 512 || sectorsPerCluster === 0 || fatSizeSectors === 0 || rootCluster < 2) {
    return null;
  }

  const clusterSize = bytesPerSector * sectorsPerCluster;
  const dataStartOffset = partOffset + (reservedSectors + numFats * fatSizeSectors) * bytesPerSector;
  const volumeBytes = Math.min(totalDriveSize || Number.MAX_SAFE_INTEGER, partOffset + totalSectors * bytesPerSector);

  // Read FAT1 into memory (up to 32 MB — covers up to ~32 GB FAT32 cards!)
  const fatOffset = partOffset + reservedSectors * bytesPerSector;
  const fatLen = Math.min(fatSizeSectors * bytesPerSector, 32 * 1024 * 1024);
  const fatBuf = readAligned(fd, fatOffset, fatLen);

  return {
    partOffset,
    bytesPerSector,
    sectorsPerCluster,
    clusterSize,
    rootCluster,
    dataStartOffset,
    volumeBytes,
    fatBuf,
    clusterToOffset: (cl) => dataStartOffset + (cl - 2) * clusterSize,
    offsetToCluster: (off) => Math.floor((off - dataStartOffset) / clusterSize) + 2,
    getFatEntry: (cl) => {
      const idx = cl * 4;
      if (idx + 4 > fatBuf.length) return 0x0fffffff;
      return fatBuf.readUInt32LE(idx) & 0x0fffffff;
    }
  };
}

function scanFat32DeletedEntries(fd, fatCtx, seenOffsets, mountLabel) {
  const recovered = [];
  const visitedDirs = new Set();
  const dirQueue = [{ cluster: fatCtx.rootCluster, path: '', inDeletedDir: false }];

  while (dirQueue.length > 0 && recovered.length < 2000) {
    const { cluster: startCluster, path: dirPath, inDeletedDir } = dirQueue.shift();
    if (visitedDirs.has(startCluster) || startCluster < 2) continue;
    visitedDirs.add(startCluster);

    let curCluster = startCluster;
    let chainCount = 0;
    let lfnParts = [];

    while (curCluster >= 2 && curCluster < 0x0ffffff8 && chainCount < 64) {
      const dirOff = fatCtx.clusterToOffset(curCluster);
      if (dirOff + fatCtx.clusterSize > fatCtx.volumeBytes) break;
      const dirBuf = readAligned(fd, dirOff, fatCtx.clusterSize);

      for (let eOff = 0; eOff + 32 <= dirBuf.length; eOff += 32) {
        const entry = dirBuf.subarray(eOff, eOff + 32);
        const firstByte = entry[0];
        if (firstByte === 0x00) {
          curCluster = 0x0fffffff;
          break;
        }
        const attr = entry[11];
        if (attr === 0x0f) {
          lfnParts.push(parseLfnPart(entry));
          continue;
        }
        if (attr & 0x08) {
          lfnParts = [];
          continue;
        }

        const isDeleted = firstByte === 0xe5 || inDeletedDir;
        const isDir = (attr & 0x10) !== 0;
        const highCluster = entry.readUInt16LE(20);
        const lowCluster = entry.readUInt16LE(26);
        const fileCluster = (highCluster << 16) | lowCluster;
        const fileSize = entry.readUInt32LE(28);
        const modTime = decodeFatDateTime(entry.readUInt16LE(24), entry.readUInt16LE(22));

        let name = lfnParts.length > 0 ? lfnParts.reverse().join('').trim() : '';
        lfnParts = [];
        if (!name) name = parseShortName(entry);

        if (isDir) {
          if (fileCluster >= 2 && name !== '.' && name !== '..' && !isIgnoredSystemFolder(name)) {
            dirQueue.push({
              cluster: fileCluster,
              path: dirPath ? `${dirPath}/${name}` : name,
              inDeletedDir: isDeleted
            });
          }
          continue;
        }

        if (isDeleted && fileCluster >= 2 && fileSize > 0 && fileSize <= 128 * 1024 * 1024) {
          const dataOff = fatCtx.clusterToOffset(fileCluster);
          if (dataOff >= fatCtx.dataStartOffset && dataOff + fileSize <= fatCtx.volumeBytes) {
            if (seenOffsets.has(dataOff)) continue;
            const head = readAligned(fd, dataOff, Math.min(512, fileSize));
            const magic = detectMagicMime(head);
            const ext = path.extname(name).slice(1).toLowerCase();
            const mimeType = magic ? magic.mimeType : (SD_MIME_MAP[ext] || 'application/octet-stream');
            if (!magic && !SD_MIME_MAP[ext]) continue;
            if (name.startsWith('_') && magic && !name.toLowerCase().endsWith(`.${magic.ext}`)) {
              name = `${name}.${magic.ext}`;
            }

            let previewRange = null;
            if (mimeType === 'image/x-canon-cr2') {
              const probe = readAligned(fd, dataOff, 512 * 1024);
              const info = findCr2Info(probe, fileSize);
              if (info && info.previewOffset > 0 && info.previewLength > 0 && info.previewOffset + 3 <= probe.length) {
                if (probe[info.previewOffset] === 0xff && probe[info.previewOffset + 1] === 0xd8 && probe[info.previewOffset + 2] === 0xff) {
                  previewRange = { offset: info.previewOffset, length: info.previewLength };
                }
              }
              if (!previewRange) continue;
            }

            seenOffsets.add(dataOff);
            recovered.push({
              meta: {
                id: `fat32_${dataOff}_${fileSize}`,
                name,
                mimeType,
                size: fileSize,
                modifiedTime: modTime,
                sourcePath: `${mountLabel}${dirPath ? '/' + dirPath : ''}`,
                status: 'recovered_fat32',
                backedUp: true,
                hasPreview: mimeType.startsWith('image/') && (mimeType !== 'image/x-canon-cr2' || !!previewRange)
              },
              rawSlice: { offset: dataOff, size: fileSize, previewRange }
            });
          }
        }
      }

      // If this directory itself was deleted, FAT entry is 0, so only step 1 cluster
      const nextCl = fatCtx.getFatEntry(curCluster);
      if (nextCl === 0) break;
      curCluster = nextCl;
      chainCount++;
    }
  }
  return recovered;
}

function isOrphanedFat32DirStart(buf, off) {
  if (off + 64 > buf.length) return false;
  // Entry 0: ".          " (0x2E followed by 10 spaces), attr has directory bit 0x10
  if (buf[off] !== 0x2e || buf[off + 1] !== 0x20 || (buf[off + 11] & 0x10) === 0) return false;
  for (let k = 2; k < 11; k++) {
    if (buf[off + k] !== 0x20) return false;
  }
  // Entry 1: "..         " (0x2E 0x2E followed by 9 spaces), attr has directory bit 0x10
  if (buf[off + 32] !== 0x2e || buf[off + 33] !== 0x2e || buf[off + 34] !== 0x20 || (buf[off + 43] & 0x10) === 0) {
    return false;
  }
  return true;
}

function scanOrphanedDirAt(fd, fatCtx, startCluster, seenOffsets, rawPath) {
  const results = [];
  const startOff = fatCtx.clusterToOffset(startCluster);
  // Read up to 16 clusters (64 KB) to capture large LostDir folders (like 300+ files)
  const dirBuf = readAligned(fd, startOff, 16 * fatCtx.clusterSize);
  let lfnParts = [];

  for (let eOff = 64; eOff + 32 <= dirBuf.length; eOff += 32) {
    const entry = dirBuf.subarray(eOff, eOff + 32);
    const firstByte = entry[0];
    if (firstByte === 0x00) break;

    const attr = entry[11];
    if (attr === 0x0f) {
      lfnParts.push(parseLfnPart(entry));
      continue;
    }
    if (attr & 0x08) {
      lfnParts = [];
      continue;
    }
    // Sanity check: valid FAT attribute bits (0x01..0x3F)
    if ((attr & 0xc0) !== 0) {
      lfnParts = [];
      break;
    }

    const isDir = (attr & 0x10) !== 0;
    const highCluster = entry.readUInt16LE(20);
    const lowCluster = entry.readUInt16LE(26);
    const fileCluster = (highCluster << 16) | lowCluster;
    const fileSize = entry.readUInt32LE(28);
    const modTime = decodeFatDateTime(entry.readUInt16LE(24), entry.readUInt16LE(22));

    let name = lfnParts.length > 0 ? lfnParts.reverse().join('').trim() : '';
    lfnParts = [];
    if (!name) name = parseShortName(entry);

    if (isDir || fileCluster < 2 || fileSize <= 0 || fileSize > 128 * 1024 * 1024) {
      continue;
    }

    const dataOff = fatCtx.clusterToOffset(fileCluster);
    if (dataOff < fatCtx.dataStartOffset || dataOff + fileSize > fatCtx.volumeBytes) continue;
    if (seenOffsets.has(dataOff)) continue;

    // Skip if cluster is currently allocated to an active file
    if (fatCtx.getFatEntry(fileCluster) !== 0) continue;

    const head = readAligned(fd, dataOff, Math.min(512, fileSize));
    const magic = detectMagicMime(head);
    const ext = path.extname(name).slice(1).toLowerCase();
    const mimeType = magic ? magic.mimeType : (SD_MIME_MAP[ext] || 'application/octet-stream');

    // Only emit if magic matches or extension is a recognized file type
    if (!magic && !SD_MIME_MAP[ext]) continue;

    if (name.startsWith('_') && magic && !name.toLowerCase().endsWith(`.${magic.ext}`)) {
      name = `${name}.${magic.ext}`;
    }

    let previewRange = null;
    if (mimeType === 'image/x-canon-cr2') {
      const probe = readAligned(fd, dataOff, 512 * 1024);
      const info = findCr2Info(probe, fileSize);
      if (info && info.previewOffset > 0 && info.previewLength > 0 && info.previewOffset + 3 <= probe.length) {
        if (probe[info.previewOffset] === 0xff && probe[info.previewOffset + 1] === 0xd8 && probe[info.previewOffset + 2] === 0xff) {
          previewRange = { offset: info.previewOffset, length: info.previewLength };
        }
      }
      if (!previewRange) continue;
    }

    seenOffsets.add(dataOff);
    results.push({
      meta: {
        id: `lostdir_${startCluster}_${dataOff}_${fileSize}`,
        name,
        mimeType,
        size: fileSize,
        modifiedTime: modTime,
        sourcePath: `LostDir ${startCluster}`,
        status: 'recovered_fat32',
        backedUp: true,
        hasPreview: mimeType.startsWith('image/') && (mimeType !== 'image/x-canon-cr2' || !!previewRange)
      },
      rawSlice: {
        rawPath,
        offset: dataOff,
        size: fileSize,
        mimeType,
        name,
        previewRange
      }
    });
  }

  return results;
}

/**
 * Starts a non-blocking raw SD card + filesystem scan job on the server.
 * Calls `onItem` for every discovered file and updates `scanState` live.
 */
export function startDriveScanJob({ drive, scanState, onItem }) {
  const seenOffsets = new Set();
  const mountRoot = drive.mount;
  let itemCounter = 1;

  // Phase 1: Walk mounted filesystem (skipping Spotlight/System Volume Info)
  const walkFs = (dirPath, inRecovery = false) => {
    if (scanState.cancelled || scanState.files.length >= 10000) return;
    let entries;
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (scanState.cancelled || scanState.files.length >= 10000) break;
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        if (isIgnoredSystemFolder(entry.name)) continue;
        walkFs(fullPath, inRecovery || isSdRecoveryFolder(entry.name));
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          if (stat.size === 0) continue;
          const ext = path.extname(entry.name).slice(1).toLowerCase();
          let mimeType = SD_MIME_MAP[ext] || 'application/octet-stream';
          let outName = entry.name;

          if (ext === 'chk' || mimeType === 'application/octet-stream') {
            const fd = fs.openSync(fullPath, 'r');
            const head = Buffer.alloc(32);
            fs.readSync(fd, head, 0, 32, 0);
            fs.closeSync(fd);
            const magic = detectMagicMime(head);
            if (magic) {
              mimeType = magic.mimeType;
              if (ext === 'chk' || !ext) {
                outName = `${path.basename(entry.name, path.extname(entry.name))}.${magic.ext}`;
              }
            }
          }

          const id = `fs_${itemCounter++}`;
          const status = inRecovery || ext === 'chk' ? 'trash_fragment' : 'active';
          onItem({
            meta: {
              id,
              name: outName,
              mimeType,
              size: stat.size,
              modifiedTime: stat.mtime.toISOString(),
              sourcePath: path.relative(mountRoot, fullPath) || entry.name,
              status,
              backedUp: true,
              hasPreview: mimeType === 'image/x-canon-cr2'
            },
            diskFile: { fullPath, mimeType, name: outName }
          });
        } catch {
          // Ignore unreadable file
        }
      }
    }
  };

  scanState.phase = 'Scanning SD card folders & trash...';
  walkFs(mountRoot, false);

  // Phase 2 & 3: Raw volume memory scan (FAT32 deleted entries + sector carving)
  const rawPath = getRawVolumePath(drive);
  if (!rawPath) {
    scanState.status = 'done';
    scanState.phase = 'Folder scan complete.';
    return;
  }

  let rawFd = null;
  try {
    rawFd = fs.openSync(rawPath, 'r');
  } catch (err) {
    // Raw device not accessible (e.g., permissions on Linux/macOS) -> finish cleanly with Phase 1 results
    scanState.status = 'done';
    scanState.phase = `Folder scan complete (raw memory access unavailable: ${err.code || err.message}).`;
    return;
  }

  const fatCtx = parseFat32Context(rawFd, drive.size);
  const scanStart = fatCtx ? fatCtx.dataStartOffset : 0;
  const totalBytes = fatCtx ? fatCtx.volumeBytes : (drive.size || 0);

  scanState.rawFd = rawFd;
  scanState.rawPath = rawPath;
  scanState.totalBytes = totalBytes;
  scanState.scannedBytes = scanStart;

  if (fatCtx) {
    scanState.phase = 'Checking FAT32 deleted directory entries...';
    const fatDeleted = scanFat32DeletedEntries(rawFd, fatCtx, seenOffsets, mountRoot);
    for (const item of fatDeleted) {
      onItem({
        meta: { ...item.meta, id: `fat_${itemCounter++}_${item.meta.id}` },
        rawSlice: { ...item.rawSlice, rawPath, mimeType: item.meta.mimeType, name: item.meta.name }
      });
    }
  }

  if (totalBytes <= scanStart) {
    try { fs.closeSync(rawFd); } catch { }
    scanState.rawFd = null;
    scanState.status = 'done';
    scanState.phase = 'Scan complete.';
    return;
  }

  // Asynchronous non-blocking raw sector carver (4 MB chunks via fs.promises so HTTP polling never stalls)
  const CHUNK_SIZE = 4 * 1024 * 1024;
  let cursor = Math.floor(scanStart / 512) * 512;
  let carvedSeq = 1;

  scanState.phase = `Deep scanning raw SD card memory (${rawPath})...`;

  const runAsyncCarver = async () => {
    let fh = null;
    try {
      // Close the sync fd used for FAT32 setup and open an async FileHandle for non-blocking I/O
      try { fs.closeSync(rawFd); } catch { }
      scanState.rawFd = null;
      fh = await fs.promises.open(rawPath, 'r');

      while (!scanState.cancelled && cursor < totalBytes) {
        let chunkBuf;
        let len = 0;
        try {
          const toRead = Math.min(CHUNK_SIZE, totalBytes - cursor);
          const alignedRead = Math.ceil(toRead / 512) * 512;
          chunkBuf = Buffer.allocUnsafe(alignedRead);
          const res = await fh.read(chunkBuf, 0, alignedRead, cursor);
          if (res.bytesRead <= 0) {
            cursor = totalBytes;
            break;
          }
          len = Math.min(res.bytesRead, toRead);
        } catch (readErr) {
          // Skip unreadable flash block and continue scanning the rest of the SD card
          console.warn(`[SD Scan] Skipping unreadable block at ${cursor}:`, readErr.message);
          cursor += 65536;
          scanState.scannedBytes = Math.min(cursor, totalBytes);
          continue;
        }

        let i = 0;
        let jumpedCursor = false;

        while (i + 512 <= len) {
          if (scanState.cancelled) break;
          const absPos = cursor + i;

          if (seenOffsets.has(absPos)) {
            i += 512;
            continue;
          }

          // In FAT32, if this cluster is currently allocated to an active file, skip carving it as deleted!
          if (fatCtx && absPos >= fatCtx.dataStartOffset) {
            const cl = fatCtx.offsetToCluster(absPos);
            if (cl >= 2 && fatCtx.getFatEntry(cl) !== 0) {
              i += fatCtx.clusterSize;
              continue;
            }
            // Check if this free cluster is an orphaned FAT32 subdirectory (LostDir)
            if ((absPos - fatCtx.dataStartOffset) % fatCtx.clusterSize === 0 && isOrphanedFat32DirStart(chunkBuf, i)) {
              const syncFd = fh.fd;
              const lostItems = scanOrphanedDirAt(syncFd, fatCtx, cl, seenOffsets, rawPath);
              for (const item of lostItems) {
                onItem({
                  meta: { ...item.meta, id: `lost_${itemCounter++}_${item.meta.id}` },
                  rawSlice: item.rawSlice
                });
              }
              i += fatCtx.clusterSize;
              continue;
            }
          }

          const b0 = chunkBuf[i], b1 = chunkBuf[i + 1], b2 = chunkBuf[i + 2], b3 = chunkBuf[i + 3];
          let candidate = null;

          // Canon CR2 RAW
          if (b0 === 0x49 && b1 === 0x49 && b2 === 0x2a && b3 === 0x00 && chunkBuf[i + 8] === 0x43 && chunkBuf[i + 9] === 0x52) {
            candidate = { kind: 'cr2', mimeType: 'image/x-canon-cr2', ext: 'cr2', maxProbe: 40 * 1024 * 1024, minSize: 65536 };
          }
          // JPEG (only valid first markers: APP0..APP15, DQT, SOF, DHT, COM, DRI)
          else if (
            b0 === 0xff && b1 === 0xd8 && b2 === 0xff &&
            ((b3 >= 0xe0 && b3 <= 0xef) || b3 === 0xdb || b3 === 0xc0 || b3 === 0xc2 || b3 === 0xc4 || b3 === 0xfe || b3 === 0xdd)
          ) {
            candidate = { kind: 'jpg', mimeType: 'image/jpeg', ext: 'jpg', maxProbe: 16 * 1024 * 1024, minSize: 4096 };
          }
          // PNG
          else if (
            b0 === 0x89 && b1 === 0x50 && b2 === 0x4e && b3 === 0x47 &&
            chunkBuf[i + 4] === 0x0d && chunkBuf[i + 5] === 0x0a && chunkBuf[i + 6] === 0x1a && chunkBuf[i + 7] === 0x0a
          ) {
            candidate = { kind: 'png', mimeType: 'image/png', ext: 'png', maxProbe: 16 * 1024 * 1024, minSize: 1024 };
          }
          // RIFF (WEBP / AVI / WAV)
          else if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46) {
            const tag = chunkBuf.subarray(i + 8, i + 12).toString('ascii');
            if (tag === 'WEBP') candidate = { kind: 'riff', mimeType: 'image/webp', ext: 'webp', maxProbe: 16 * 1024 * 1024, minSize: 512 };
            else if (tag === 'AVI ') candidate = { kind: 'riff', mimeType: 'video/x-msvideo', ext: 'avi', maxProbe: 32 * 1024 * 1024, minSize: 4096 };
            else if (tag === 'WAVE') candidate = { kind: 'riff', mimeType: 'audio/wav', ext: 'wav', maxProbe: 32 * 1024 * 1024, minSize: 1024 };
          }
          // BMP
          else if (b0 === 0x42 && b1 === 0x4d && chunkBuf[i + 6] === 0 && chunkBuf[i + 7] === 0) {
            candidate = { kind: 'bmp', mimeType: 'image/bmp', ext: 'bmp', maxProbe: 12 * 1024 * 1024, minSize: 512 };
          }
          // ISO BMFF (MP4 / MOV / M4A)
          else if (chunkBuf[i + 4] === 0x66 && chunkBuf[i + 5] === 0x74 && chunkBuf[i + 6] === 0x79 && chunkBuf[i + 7] === 0x70) {
            const ftypSize = chunkBuf.readUInt32BE(i);
            if (ftypSize >= 16 && ftypSize <= 64) {
              const brand = chunkBuf.subarray(i + 8, i + 12).toString('ascii').trim();
              if (/^[a-zA-Z0-9]{2,4}$/.test(brand)) {
                let mimeType = 'video/mp4';
                let ext = 'mp4';
                if (brand === 'qt') { mimeType = 'video/quicktime'; ext = 'mov'; }
                else if (brand === 'M4A') { mimeType = 'audio/mp4'; ext = 'm4a'; }
                candidate = { kind: 'bmff', mimeType, ext, maxProbe: 32 * 1024 * 1024, minSize: 2048 };
              }
            }
          }
          // PDF
          else if (b0 === 0x25 && b1 === 0x50 && b2 === 0x44 && b3 === 0x46 && chunkBuf[i + 4] === 0x2d) {
            candidate = { kind: 'pdf', mimeType: 'application/pdf', ext: 'pdf', maxProbe: 16 * 1024 * 1024, minSize: 512 };
          }
          // ZIP / Office
          else if (b0 === 0x50 && b1 === 0x4b && b2 === 0x03 && b3 === 0x04) {
            candidate = { kind: 'zip', mimeType: 'application/zip', ext: 'zip', maxProbe: 16 * 1024 * 1024, minSize: 256 };
          }

          if (!candidate) {
            i += 512;
            continue;
          }

          let probeBuf;
          try {
            if (candidate.kind === 'cr2') {
              probeBuf = i + 512 * 1024 <= len
                ? chunkBuf.subarray(i, i + 512 * 1024)
                : await readAlignedAsync(fh, absPos, 512 * 1024);
            } else {
              probeBuf = i + candidate.maxProbe <= len
                ? chunkBuf.subarray(i, i + candidate.maxProbe)
                : await readAlignedAsync(fh, absPos, Math.min(candidate.maxProbe, totalBytes - absPos));
            }
          } catch {
            i += 512;
            continue;
          }

          let endRel = -1;
          let finalMime = candidate.mimeType;
          let finalExt = candidate.ext;
          let previewRange = null;
          let cr2DateTaken = null;
          const internalOffsets = [];

          if (candidate.kind === 'cr2') {
            const info = findCr2Info(probeBuf, Math.min(candidate.maxProbe, totalBytes - absPos));
            if (info) {
              if (info.previewOffset > 0 && info.previewLength > 0 && info.previewOffset + 3 <= probeBuf.length) {
                const hasValidJpegPreview =
                  probeBuf[info.previewOffset] === 0xff &&
                  probeBuf[info.previewOffset + 1] === 0xd8 &&
                  probeBuf[info.previewOffset + 2] === 0xff;
                if (!hasValidJpegPreview) {
                  i += 512;
                  continue;
                }
                previewRange = { offset: info.previewOffset, length: info.previewLength };
                internalOffsets.push(absPos + info.previewOffset);
              }
              if (info.thumbOffset > 0) {
                internalOffsets.push(absPos + info.thumbOffset);
              }
              cr2DateTaken = info.dateTaken;
              endRel = info.end;
            }
          } else if (candidate.kind === 'jpg') endRel = findJpegEnd(probeBuf, candidate.maxProbe);
          else if (candidate.kind === 'png') endRel = findPngEnd(probeBuf, candidate.maxProbe);
          else if (candidate.kind === 'riff') endRel = findRiffEnd(probeBuf, candidate.maxProbe);
          else if (candidate.kind === 'bmp') endRel = findBmpEnd(probeBuf, candidate.maxProbe);
          else if (candidate.kind === 'bmff') endRel = findIsoBmffEnd(probeBuf, candidate.maxProbe);
          else if (candidate.kind === 'pdf') endRel = findPdfEnd(probeBuf, candidate.maxProbe);
          else if (candidate.kind === 'zip') {
            const z = findZipEnd(probeBuf, candidate.maxProbe);
            if (z) {
              endRel = z.end;
              finalMime = z.mimeType;
              finalExt = z.ext;
            }
          }

          if (endRel >= candidate.minSize && absPos + endRel <= totalBytes) {
            seenOffsets.add(absPos);
            for (const intOff of internalOffsets) {
              seenOffsets.add(intOff);
            }
            const seq = String(carvedSeq++).padStart(4, '0');
            const prefix =
              finalMime.startsWith('image/') ? 'IMG' :
              finalMime.startsWith('video/') ? 'VID' :
              finalMime.startsWith('audio/') ? 'AUD' : 'DOC';
            const outName = `Recovered_${prefix}_${seq}.${finalExt}`;
            const id = `raw_${itemCounter++}_${absPos}`;

            onItem({
              meta: {
                id,
                name: outName,
                mimeType: finalMime,
                size: endRel,
                modifiedTime: cr2DateTaken || new Date().toISOString(),
                sourcePath: `${rawPath} @ 0x${absPos.toString(16).toUpperCase()}`,
                status: 'recovered_carved',
                backedUp: true,
                hasPreview: finalMime.startsWith('image/') && (finalMime !== 'image/x-canon-cr2' || !!previewRange)
              },
              rawSlice: {
                rawPath,
                offset: absPos,
                size: endRel,
                mimeType: finalMime,
                name: outName,
                previewRange
              }
            });

            if (candidate.kind === 'cr2') {
              i += 512;
              continue;
            }

            const nextAbs = Math.ceil((absPos + endRel) / 512) * 512;
            if (nextAbs >= cursor + len) {
              cursor = nextAbs;
              jumpedCursor = true;
              break;
            } else {
              i = nextAbs - cursor;
              continue;
            }
          }

          i += 512;
        }

        if (!jumpedCursor) {
          cursor += len;
        }
        scanState.scannedBytes = Math.min(cursor, totalBytes);
        await new Promise((r) => setImmediate(r));
      }

      scanState.scannedBytes = Math.min(cursor, totalBytes);
      if (scanState.cancelled) {
        scanState.status = 'cancelled';
        scanState.phase = 'Raw memory scan cancelled.';
      } else {
        scanState.status = 'done';
        scanState.phase = 'Deep raw memory scan complete!';
      }
    } catch (err) {
      scanState.status = 'error';
      scanState.phase = `Scan error: ${err.message}`;
    } finally {
      if (fh) {
        try { await fh.close(); } catch { }
      }
    }
  };

  setImmediate(runAsyncCarver);
}
