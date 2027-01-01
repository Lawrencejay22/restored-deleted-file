// Client-side SD Card Recovery Engine:
// 1. Magic-byte identification for .CHK / extensionless / fragment files
// 2. Streaming chunked binary file carving for raw SD card images (.img, .dd, .raw, .bin) and .thumbdata files
// 3. FAT32 deleted directory entry parser (with Long File Name reconstruction)
// 4. Zero-dependency ZIP archive builder for batch exporting recovered files

export const MEDIA_CATEGORIES = {
  PHOTO: 'photo',
  VIDEO: 'video',
  AUDIO: 'audio',
  DOCUMENT: 'document',
  ARCHIVE: 'archive',
  OTHER: 'other'
};

export const TRASH_OR_RECOVERY_FOLDERS = new Set([
  '$recycle.bin',
  '.trashes',
  'lost.dir',
  '.thumbnails',
  'recycler',
  'recycled'
]);

export function isRecoveryFolderName(name) {
  const lower = (name || '').toLowerCase();
  if (TRASH_OR_RECOVERY_FOLDERS.has(lower)) return true;
  if (lower.startsWith('.trash')) return true;
  if (/^found\.\d{3}$/.test(lower)) return true;
  return false;
}

export function isCarvableContainerFile(name) {
  const lower = (name || '').toLowerCase();
  return (
    lower.endsWith('.chk') ||
    lower.includes('.thumbdata') ||
    lower.endsWith('.img') ||
    lower.endsWith('.dd') ||
    lower.endsWith('.raw') ||
    lower.endsWith('.bin') ||
    lower.endsWith('.tmp')
  );
}

export function getMediaCategory(mimeType, name = '') {
  const mime = (mimeType || '').toLowerCase();
  const ext = name.split('.').pop().toLowerCase();

  if (
    mime.startsWith('image/') ||
    ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tiff', 'tif', 'heic', 'heif', 'cr2', 'nef', 'arw', 'dng', 'raw', 'svg'].includes(ext)
  ) {
    return MEDIA_CATEGORIES.PHOTO;
  }
  if (
    mime.startsWith('video/') ||
    ['mp4', 'mov', 'avi', 'mkv', 'm4v', '3gp', 'webm', 'wmv', 'mts', 'm2ts'].includes(ext)
  ) {
    return MEDIA_CATEGORIES.VIDEO;
  }
  if (
    mime.startsWith('audio/') ||
    ['mp3', 'wav', 'aac', 'm4a', 'flac', 'ogg', 'wma', 'amr'].includes(ext)
  ) {
    return MEDIA_CATEGORIES.AUDIO;
  }
  if (
    mime.includes('zip') ||
    mime.includes('rar') ||
    mime.includes('7z') ||
    mime.includes('tar') ||
    mime.includes('gzip') ||
    ['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)
  ) {
    return MEDIA_CATEGORIES.ARCHIVE;
  }
  if (
    mime.includes('pdf') ||
    mime.includes('document') ||
    mime.includes('spreadsheet') ||
    mime.includes('presentation') ||
    mime.includes('text/') ||
    ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'rtf', 'md', 'json'].includes(ext)
  ) {
    return MEDIA_CATEGORIES.DOCUMENT;
  }
  return MEDIA_CATEGORIES.OTHER;
}

export function getMimeFromFilename(name = '') {
  const ext = name.split('.').pop().toLowerCase();
  const map = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
    cr2: 'image/x-canon-cr2',
    nef: 'image/x-nikon-nef',
    arw: 'image/x-sony-arw',
    dng: 'image/x-adobe-dng',
    svg: 'image/svg+xml',
    mp4: 'video/mp4',
    mov: 'video/quicktime',
    m4v: 'video/x-m4v',
    '3gp': 'video/3gpp',
    avi: 'video/x-msvideo',
    mkv: 'video/x-matroska',
    webm: 'video/webm',
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    pdf: 'application/pdf',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    doc: 'application/msword',
    xls: 'application/vnd.ms-excel',
    ppt: 'application/vnd.ms-powerpoint',
    txt: 'text/plain',
    csv: 'text/csv',
    zip: 'application/zip',
    rar: 'application/vnd.rar',
    '7z': 'application/x-7z-compressed'
  };
  return map[ext] || 'application/octet-stream';
}

/**
 * Identify file type from leading magic bytes (great for .CHK or extensionless files).
 */
export function identifyMimeFromBytes(bytes) {
  if (!bytes || bytes.length < 12) return null;

  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // PNG
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // GIF
  if (
    bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    return { mimeType: 'image/gif', ext: 'gif' };
  }
  // RIFF (WEBP / AVI / WAV)
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    const tag = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]);
    if (tag === 'WEBP') return { mimeType: 'image/webp', ext: 'webp' };
    if (tag === 'AVI ') return { mimeType: 'video/x-msvideo', ext: 'avi' };
    if (tag === 'WAVE') return { mimeType: 'audio/wav', ext: 'wav' };
  }
  // BMP
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes[6] === 0x00 && bytes[7] === 0x00) {
    return { mimeType: 'image/bmp', ext: 'bmp' };
  }
  // Canon CR2 / TIFF
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00) ||
    (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a)
  ) {
    if (bytes[8] === 0x43 && bytes[9] === 0x52) {
      return { mimeType: 'image/x-canon-cr2', ext: 'cr2' };
    }
    return { mimeType: 'image/tiff', ext: 'tif' };
  }
  // ISO BMFF (MP4 / MOV / M4A / 3GP / HEIC)
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).trim();
    if (brand === 'qt') return { mimeType: 'video/quicktime', ext: 'mov' };
    if (brand === 'M4A') return { mimeType: 'audio/mp4', ext: 'm4a' };
    if (brand === 'heic' || brand === 'heix' || brand === 'mif1') {
      return { mimeType: 'image/heic', ext: 'heic' };
    }
    if (brand.startsWith('3g')) return { mimeType: 'video/3gpp', ext: '3gp' };
    return { mimeType: 'video/mp4', ext: 'mp4' };
  }
  // MP3 (ID3)
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    return { mimeType: 'audio/mpeg', ext: 'mp3' };
  }
  // PDF
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return { mimeType: 'application/pdf', ext: 'pdf' };
  }
  // ZIP / Office
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    return { mimeType: 'application/zip', ext: 'zip' };
  }
  return null;
}

// --- Helper Binary Readers ---

function readUint32BE(buf, offset) {
  return (
    ((buf[offset] << 24) >>> 0) +
    (buf[offset + 1] << 16) +
    (buf[offset + 2] << 8) +
    buf[offset + 3]
  );
}

function readUint32LE(buf, offset) {
  return (
    buf[offset] +
    (buf[offset + 1] << 8) +
    (buf[offset + 2] << 16) +
    ((buf[offset + 3] << 24) >>> 0)
  );
}

function readUint16BE(buf, offset) {
  return (buf[offset] << 8) | buf[offset + 1];
}

function readUint16LE(buf, offset) {
  return buf[offset] | (buf[offset + 1] << 8);
}

// --- Signature End-Offset Parsers (operate on a buffered window starting at match offset) ---

/**
 * Marker-aware JPEG carver that skips APPn/EXIF segments (so embedded thumbnails don't cause early truncation)
 * and stops cleanly at the main image EOI (FF D9).
 */
function findJpegEnd(buf, maxLen) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return -1;
  // Valid 3rd byte marker check (APP0..APP15, DQT, SOF, DHT, COM, etc.)
  const third = buf[3];
  const isValidFirstMarker =
    (third >= 0xe0 && third <= 0xef) ||
    third === 0xdb ||
    third === 0xc0 ||
    third === 0xc2 ||
    third === 0xc4 ||
    third === 0xfe ||
    third === 0xdd;
  if (!isValidFirstMarker) return -1;

  let pos = 2;
  const limit = Math.min(buf.length, maxLen);

  while (pos + 3 < limit) {
    if (buf[pos] !== 0xff) {
      // Unexpected non-marker during header walk
      return -1;
    }
    // Skip fill FF bytes
    while (pos < limit && buf[pos] === 0xff) {
      pos++;
    }
    if (pos >= limit) break;
    const marker = buf[pos++];

    if (marker === 0x00) continue;
    // Standalone markers without length
    if (marker === 0xd9) {
      return pos;
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      continue;
    }

    // Segment with 2-byte big-endian length
    if (pos + 2 > limit) break;
    const segLen = readUint16BE(buf, pos);
    if (segLen < 2 || pos + segLen > limit) {
      return -1;
    }
    pos += segLen;

    // Start of Scan (DA): entropy-coded data follows until unescaped FF D9
    if (marker === 0xda) {
      while (pos + 1 < limit) {
        if (buf[pos] === 0xff) {
          const next = buf[pos + 1];
          if (next === 0xd9) {
            return pos + 2;
          }
          if (next === 0x00 || (next >= 0xd0 && next <= 0xd7) || next === 0xff) {
            pos += 2;
            continue;
          }
          // Another marker (e.g. progressive JPEG DQT/DHT/SOS or trailing EOI)
          if (next === 0xda || next === 0xc4 || next === 0xdb || (next >= 0xe0 && next <= 0xef) || next === 0xfe) {
            break;
          }
        }
        pos++;
      }
      if (pos + 1 >= limit) {
        // Reached window limit without EOI
        return -1;
      }
    }
  }
  return -1;
}

function findPngEnd(buf, maxLen) {
  if (buf.length < 16) return -1;
  let pos = 8;
  const limit = Math.min(buf.length, maxLen);
  while (pos + 12 <= limit) {
    const chunkLen = readUint32BE(buf, pos);
    if (chunkLen > 32 * 1024 * 1024) return -1;
    const t0 = buf[pos + 4];
    const t1 = buf[pos + 5];
    const t2 = buf[pos + 6];
    const t3 = buf[pos + 7];
    // Chunk type must be ASCII letters
    const isAscii = [t0, t1, t2, t3].every(b => (b >= 65 && b <= 90) || (b >= 97 && b <= 122));
    if (!isAscii) return -1;

    const nextPos = pos + 12 + chunkLen;
    if (nextPos > limit) return -1;

    // IEND
    if (t0 === 0x49 && t1 === 0x45 && t2 === 0x4e && t3 === 0x44) {
      return nextPos;
    }
    pos = nextPos;
  }
  return -1;
}

function findRiffEnd(buf, maxLen) {
  if (buf.length < 12) return -1;
  const riffSize = readUint32LE(buf, 4);
  const totalSize = riffSize + 8;
  if (totalSize < 24 || totalSize > maxLen || totalSize > buf.length) return -1;
  return totalSize;
}

function findBmpEnd(buf, maxLen) {
  if (buf.length < 26) return -1;
  if (buf[6] !== 0 || buf[7] !== 0 || buf[8] !== 0 || buf[9] !== 0) return -1;
  const totalSize = readUint32LE(buf, 2);
  const pixelOffset = readUint32LE(buf, 10);
  const dibSize = readUint32LE(buf, 14);
  if (![12, 40, 52, 56, 108, 124].includes(dibSize)) return -1;
  if (totalSize < 64 || pixelOffset >= totalSize || totalSize > maxLen || totalSize > buf.length) return -1;
  return totalSize;
}

function findGifEnd(buf, maxLen) {
  if (buf.length < 14) return -1;
  let pos = 10;
  const packed = buf[pos];
  pos += 3; // packed + bgColor + aspect
  if (packed & 0x80) {
    const gctSize = 3 * (1 << ((packed & 0x07) + 1));
    pos += gctSize;
  }
  const limit = Math.min(buf.length, maxLen);
  while (pos < limit) {
    const sep = buf[pos++];
    if (sep === 0x3b) {
      return pos;
    }
    if (sep === 0x2c) {
      // Image descriptor
      if (pos + 9 > limit) return -1;
      const imgPacked = buf[pos + 8];
      pos += 9;
      if (imgPacked & 0x80) {
        pos += 3 * (1 << ((imgPacked & 0x07) + 1));
      }
      if (pos >= limit) return -1;
      pos++; // LZW min code size
      while (pos < limit) {
        const subLen = buf[pos++];
        if (subLen === 0) break;
        pos += subLen;
      }
    } else if (sep === 0x21) {
      // Extension block
      if (pos >= limit) return -1;
      pos++; // label
      while (pos < limit) {
        const subLen = buf[pos++];
        if (subLen === 0) break;
        pos += subLen;
      }
    } else {
      return -1;
    }
  }
  return -1;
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
    let boxSize = readUint32BE(buf, pos);
    const boxType = String.fromCharCode(buf[pos + 4], buf[pos + 5], buf[pos + 6], buf[pos + 7]);

    if (!KNOWN_BMFF_BOXES.has(boxType)) {
      break;
    }
    if (boxSize === 1) {
      // 64-bit extended size
      if (pos + 16 > limit) break;
      const hi = readUint32BE(buf, pos + 8);
      const lo = readUint32BE(buf, pos + 12);
      if (hi > 0) break; // > 4GB not handled in single window
      boxSize = lo;
    } else if (boxSize === 0) {
      break;
    }
    if (boxSize < 8 || pos + boxSize > limit) {
      break;
    }
    if (boxType === 'moov' || boxType === 'mdat') {
      sawMoovOrMdat = true;
    }
    pos += boxSize;
    boxCount++;
  }

  return boxCount >= 2 && sawMoovOrMdat && pos >= 1024 ? pos : -1;
}

function findPdfEnd(buf, maxLen) {
  // Check %PDF-1. or %PDF-2.
  if (buf.length < 16) return -1;
  if (buf[5] !== 0x31 && buf[5] !== 0x32) return -1;

  const limit = Math.min(buf.length, maxLen);
  let lastEof = -1;
  for (let i = 16; i + 5 <= limit; i++) {
    // Stop if a new %PDF- header begins
    if (buf[i] === 0x25 && buf[i + 1] === 0x50 && buf[i + 2] === 0x44 && buf[i + 3] === 0x46 && buf[i + 4] === 0x2d) {
      break;
    }
    // %%EOF
    if (buf[i] === 0x25 && buf[i + 1] === 0x25 && buf[i + 2] === 0x45 && buf[i + 3] === 0x4f && buf[i + 4] === 0x46) {
      let end = i + 5;
      if (end < limit && buf[end] === 0x0d) end++;
      if (end < limit && buf[end] === 0x0a) end++;
      lastEof = end;
      // Often PDFs have incremental updates; continue briefly unless file ends with trailing zeros
      if (end + 16 < limit && buf[end] === 0 && buf[end + 1] === 0 && buf[end + 2] === 0) {
        break;
      }
    }
  }
  return lastEof >= 100 ? lastEof : -1;
}

function findZipEnd(buf, maxLen) {
  if (buf.length < 30) return null;
  const limit = Math.min(buf.length, maxLen);
  let detectedType = { mimeType: 'application/zip', ext: 'zip' };

  // Inspect initial bytes for Office OpenXML paths
  const headerSlice = buf.subarray(0, Math.min(4096, limit));
  const decoder = new TextDecoder('latin1');
  const headerText = decoder.decode(headerSlice);
  if (headerText.includes('word/')) {
    detectedType = {
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      ext: 'docx'
    };
  } else if (headerText.includes('xl/')) {
    detectedType = {
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ext: 'xlsx'
    };
  } else if (headerText.includes('ppt/')) {
    detectedType = {
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ext: 'pptx'
    };
  }

  for (let i = 30; i + 22 <= limit; i++) {
    // End of central directory: 50 4B 05 06
    if (buf[i] === 0x50 && buf[i + 1] === 0x4b && buf[i + 2] === 0x05 && buf[i + 3] === 0x06) {
      const commentLen = readUint16LE(buf, i + 20);
      const end = i + 22 + commentLen;
      if (end <= limit) {
        return { end, ...detectedType };
      }
    }
  }
  return null;
}

/**
 * Canon CR2 parser: walks TIFF IFD0..IFD3 to obtain the exact CR2 file length
 * and the embedded IFD0 JPEG preview offset/length.
 */
function findCr2Info(buf, maxLen) {
  if (buf.length < 16) return null;
  if (
    buf[0] !== 0x49 || buf[1] !== 0x49 || buf[2] !== 0x2a || buf[3] !== 0x00 ||
    buf[8] !== 0x43 || buf[9] !== 0x52
  ) {
    return null;
  }

  let ifdOff = readUint32LE(buf, 4);
  const limit = Math.min(buf.length, maxLen);
  let maxEnd = 0;
  let previewOffset = 0;
  let previewLength = 0;
  let ifdIndex = 0;

  while (ifdOff >= 16 && ifdOff + 2 < limit && ifdIndex < 8) {
    const numEntries = readUint16LE(buf, ifdOff);
    const tableEnd = ifdOff + 2 + numEntries * 12 + 4;
    if (numEntries === 0 || numEntries > 256 || tableEnd > limit) break;

    let stripOff = 0;
    let stripLen = 0;
    for (let i = 0; i < numEntries; i++) {
      const eOff = ifdOff + 2 + i * 12;
      const tag = readUint16LE(buf, eOff);
      const count = readUint32LE(buf, eOff + 4);
      const val = readUint32LE(buf, eOff + 8);
      if (tag === 0x0111 && count === 1) stripOff = val;
      if (tag === 0x0117 && count === 1) stripLen = val;
    }

    if (ifdIndex === 0 && stripOff > 0 && stripLen > 1024 && stripOff + stripLen <= limit) {
      previewOffset = stripOff;
      previewLength = stripLen;
    }
    if (stripOff > 0 && stripLen > 0 && stripOff + stripLen <= maxLen) {
      maxEnd = Math.max(maxEnd, stripOff + stripLen);
    }

    ifdOff = readUint32LE(buf, ifdOff + 2 + numEntries * 12);
    ifdIndex++;
  }

  if (maxEnd < 1024 || maxEnd > buf.length) return null;
  return { end: maxEnd, previewOffset, previewLength };
}

/**
 * Carve recoverable files (photos, videos, audio, PDFs, Office/ZIPs) from any Blob
 * using streaming chunked reads so large SD card images don't exhaust memory.
 */
export async function carveFromBlob(blob, options = {}) {
  const {
    sourceName = 'SD Card Image',
    sourceType = 'carved',
    cardId = 'default_card',
    maxSingleFileSize = 64 * 1024 * 1024, // 64MB per carved file
    scanChunkSize = 4 * 1024 * 1024, // 4MB read chunks
    minImageBytes = 2048,
    existingOffsets = new Set(),
    onProgress = null,
    onFileFound = null,
    signal = null
  } = options;

  const totalSize = blob.size;
  const recovered = [];
  let offset = 0;
  let counter = 1;

  // Read window helper starting at absolute offset
  const readWindow = async (absStart, length) => {
    const end = Math.min(totalSize, absStart + length);
    const slice = blob.slice(absStart, end);
    const ab = await slice.arrayBuffer();
    return new Uint8Array(ab);
  };

  while (offset < totalSize) {
    if (signal?.aborted) {
      throw new DOMException('Scan cancelled', 'AbortError');
    }

    const chunkEnd = Math.min(totalSize, offset + scanChunkSize);
    const chunkBuf = new Uint8Array(await blob.slice(offset, chunkEnd).arrayBuffer());
    const len = chunkBuf.length;

    let i = 0;
    let jumpedPastChunk = false;
    while (i + 12 <= len) {
      if (signal?.aborted) {
        throw new DOMException('Scan cancelled', 'AbortError');
      }

      const absPos = offset + i;
      if (existingOffsets.has(absPos)) {
        i += 512;
        continue;
      }

      let candidate = null;

      // JPEG: FF D8 FF
      if (chunkBuf[i] === 0xff && chunkBuf[i + 1] === 0xd8 && chunkBuf[i + 2] === 0xff) {
        candidate = { kind: 'jpg', mimeType: 'image/jpeg', ext: 'jpg', maxProbe: 25 * 1024 * 1024, minSize: minImageBytes };
      }
      // PNG: 89 50 4E 47 0D 0A 1A 0A
      else if (
        chunkBuf[i] === 0x89 && chunkBuf[i + 1] === 0x50 && chunkBuf[i + 2] === 0x4e && chunkBuf[i + 3] === 0x47 &&
        chunkBuf[i + 4] === 0x0d && chunkBuf[i + 5] === 0x0a && chunkBuf[i + 6] === 0x1a && chunkBuf[i + 7] === 0x0a
      ) {
        candidate = { kind: 'png', mimeType: 'image/png', ext: 'png', maxProbe: 25 * 1024 * 1024, minSize: 512 };
      }
      // GIF87a / GIF89a
      else if (
        chunkBuf[i] === 0x47 && chunkBuf[i + 1] === 0x49 && chunkBuf[i + 2] === 0x46 &&
        chunkBuf[i + 3] === 0x38 && (chunkBuf[i + 4] === 0x37 || chunkBuf[i + 4] === 0x39) && chunkBuf[i + 5] === 0x61
      ) {
        candidate = { kind: 'gif', mimeType: 'image/gif', ext: 'gif', maxProbe: 15 * 1024 * 1024, minSize: 256 };
      }
      // RIFF (WEBP / AVI / WAV)
      else if (chunkBuf[i] === 0x52 && chunkBuf[i + 1] === 0x49 && chunkBuf[i + 2] === 0x46 && chunkBuf[i + 3] === 0x46) {
        const tag = String.fromCharCode(chunkBuf[i + 8], chunkBuf[i + 9], chunkBuf[i + 10], chunkBuf[i + 11]);
        if (tag === 'WEBP') {
          candidate = { kind: 'riff', mimeType: 'image/webp', ext: 'webp', maxProbe: 25 * 1024 * 1024, minSize: 256 };
        } else if (tag === 'AVI ') {
          candidate = { kind: 'riff', mimeType: 'video/x-msvideo', ext: 'avi', maxProbe: maxSingleFileSize, minSize: 4096 };
        } else if (tag === 'WAVE') {
          candidate = { kind: 'riff', mimeType: 'audio/wav', ext: 'wav', maxProbe: maxSingleFileSize, minSize: 1024 };
        }
      }
      // Canon CR2 RAW (49 49 2A 00 .. .. .. .. 43 52)
      else if (
        chunkBuf[i] === 0x49 && chunkBuf[i + 1] === 0x49 && chunkBuf[i + 2] === 0x2a && chunkBuf[i + 3] === 0x00 &&
        chunkBuf[i + 8] === 0x43 && chunkBuf[i + 9] === 0x52
      ) {
        candidate = { kind: 'cr2', mimeType: 'image/x-canon-cr2', ext: 'cr2', maxProbe: 45 * 1024 * 1024, minSize: 65536 };
      }
      // BMP
      else if (chunkBuf[i] === 0x42 && chunkBuf[i + 1] === 0x4d && chunkBuf[i + 6] === 0x00 && chunkBuf[i + 7] === 0x00) {
        candidate = { kind: 'bmp', mimeType: 'image/bmp', ext: 'bmp', maxProbe: 20 * 1024 * 1024, minSize: 256 };
      }
      // ISO BMFF (ftyp at +4)
      else if (chunkBuf[i + 4] === 0x66 && chunkBuf[i + 5] === 0x74 && chunkBuf[i + 6] === 0x79 && chunkBuf[i + 7] === 0x70) {
        const ftypSize = readUint32BE(chunkBuf, i);
        if (ftypSize >= 16 && ftypSize <= 64) {
          const brand = String.fromCharCode(chunkBuf[i + 8], chunkBuf[i + 9], chunkBuf[i + 10], chunkBuf[i + 11]).trim();
          if (/^[a-zA-Z0-9]{2,4}$/.test(brand)) {
            let mimeType = 'video/mp4';
            let ext = 'mp4';
            if (brand === 'qt') { mimeType = 'video/quicktime'; ext = 'mov'; }
            else if (brand === 'M4A') { mimeType = 'audio/mp4'; ext = 'm4a'; }
            else if (brand === 'heic' || brand === 'heix' || brand === 'mif1') { mimeType = 'image/heic'; ext = 'heic'; }
            else if (brand.startsWith('3g')) { mimeType = 'video/3gpp'; ext = '3gp'; }
            candidate = { kind: 'bmff', mimeType, ext, maxProbe: maxSingleFileSize, minSize: 1024 };
          }
        }
      }
      // PDF (%PDF-)
      else if (chunkBuf[i] === 0x25 && chunkBuf[i + 1] === 0x50 && chunkBuf[i + 2] === 0x44 && chunkBuf[i + 3] === 0x46 && chunkBuf[i + 4] === 0x2d) {
        candidate = { kind: 'pdf', mimeType: 'application/pdf', ext: 'pdf', maxProbe: 30 * 1024 * 1024, minSize: 256 };
      }
      // ZIP / Office
      else if (chunkBuf[i] === 0x50 && chunkBuf[i + 1] === 0x4b && chunkBuf[i + 2] === 0x03 && chunkBuf[i + 3] === 0x04) {
        candidate = { kind: 'zip', mimeType: 'application/zip', ext: 'zip', maxProbe: 40 * 1024 * 1024, minSize: 128 };
      }

      if (!candidate) {
        i++;
        continue;
      }

      // Probe the candidate file length (using current chunk if enough, otherwise reading a dedicated window)
      const neededProbe = candidate.maxProbe;
      const probeBuf =
        i + neededProbe <= len || chunkEnd === totalSize
          ? chunkBuf.subarray(i)
          : await readWindow(absPos, neededProbe);

      let endRel = -1;
      let finalMime = candidate.mimeType;
      let finalExt = candidate.ext;
      let previewRange = null;

      if (candidate.kind === 'jpg') endRel = findJpegEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'png') endRel = findPngEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'gif') endRel = findGifEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'riff') endRel = findRiffEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'cr2') {
        const cr2Info = findCr2Info(probeBuf, neededProbe);
        if (cr2Info) {
          endRel = cr2Info.end;
          if (cr2Info.previewOffset > 0 && cr2Info.previewLength > 0) {
            previewRange = { offset: cr2Info.previewOffset, length: cr2Info.previewLength };
          }
        }
      }
      else if (candidate.kind === 'bmp') endRel = findBmpEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'bmff') endRel = findIsoBmffEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'pdf') endRel = findPdfEnd(probeBuf, neededProbe);
      else if (candidate.kind === 'zip') {
        const zipInfo = findZipEnd(probeBuf, neededProbe);
        if (zipInfo) {
          endRel = zipInfo.end;
          finalMime = zipInfo.mimeType;
          finalExt = zipInfo.ext;
        }
      }

      if (endRel >= candidate.minSize) {
        const carvedBlob = blob.slice(absPos, absPos + endRel, finalMime);
        const previewBlob = previewRange
          ? blob.slice(absPos + previewRange.offset, absPos + previewRange.offset + previewRange.length, 'image/jpeg')
          : null;
        const paddedIndex = String(counter++).padStart(4, '0');
        const category = getMediaCategory(finalMime, `.${finalExt}`);
        const prefix =
          category === MEDIA_CATEGORIES.PHOTO
            ? 'IMG'
            : category === MEDIA_CATEGORIES.VIDEO
              ? 'VID'
              : category === MEDIA_CATEGORIES.AUDIO
                ? 'AUD'
                : 'DOC';

        const fileRecord = {
          id: `sd_carve_${absPos}_${endRel}_${Date.now()}_${counter}`,
          cardId,
          name: `Recovered_${prefix}_${paddedIndex}.${finalExt}`,
          mimeType: finalMime,
          size: endRel,
          modifiedTime: new Date().toISOString(),
          source: sourceType,
          sourcePath: `${sourceName} @ 0x${absPos.toString(16).toUpperCase()}`,
          offset: absPos,
          category,
          status: 'recovered_carved',
          backedUp: true,
          blob: carvedBlob,
          previewBlob
        };

        recovered.push(fileRecord);
        existingOffsets.add(absPos);
        if (onFileFound) {
          onFileFound(fileRecord);
        }

        // Advance past the carved file
        const nextAbs = absPos + endRel;
        if (nextAbs >= chunkEnd) {
          offset = nextAbs;
          jumpedPastChunk = true;
          break;
        } else {
          i = nextAbs - offset;
          continue;
        }
      } else {
        i++;
      }
    }

    if (!jumpedPastChunk) {
      if (chunkEnd === totalSize) {
        offset = totalSize;
      } else {
        // Overlap 64 bytes across chunks so signatures straddling 4MB boundaries aren't missed
        offset = Math.max(offset + 1, chunkEnd - 64);
      }
    }

    if (onProgress) {
      onProgress({
        scannedBytes: Math.min(offset, totalSize),
        totalBytes: totalSize,
        foundCount: recovered.length
      });
    }

    // Yield to UI thread so progress updates stay responsive
    await new Promise(r => setTimeout(r, 0));
  }

  return recovered;
}

// --- FAT32 Deleted Directory Entry Parser ---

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
    const code = readUint16LE(entry, off);
    if (code === 0x0000 || code === 0xffff) break;
    chars += String.fromCharCode(code);
  }
  return chars;
}

function parseShortName(entry) {
  const base = String.fromCharCode(...entry.subarray(0, 8)).replace(/\s+$/, '');
  const ext = String.fromCharCode(...entry.subarray(8, 11)).replace(/\s+$/, '');
  // First char of deleted entry is 0xE5; replace with '_'
  const cleanBase = base.replace(/^\xE5/, '_');
  return ext ? `${cleanBase}.${ext}` : cleanBase;
}

/**
 * Inspects a raw SD card Blob for a FAT32 filesystem and recovers deleted (0xE5) directory entries
 * along with their original filenames and timestamps when starting clusters remain intact.
 */
export async function parseFat32DeletedFromBlob(blob, options = {}) {
  const { cardId = 'default_card', sourceName = 'SD Card Image', maxFiles = 500, signal = null } = options;
  if (blob.size < 65536) return { files: [], offsets: new Set() };

  const headerBuf = new Uint8Array(await blob.slice(0, 512).arrayBuffer());
  if (headerBuf[510] !== 0x55 || headerBuf[511] !== 0xaa) {
    return { files: [], offsets: new Set() };
  }

  // Check if sector 0 is an MBR partition table or directly a FAT32 VBR
  let partOffset = 0;
  const fsTypeBoot = String.fromCharCode(...headerBuf.subarray(82, 90));
  if (!fsTypeBoot.startsWith('FAT32')) {
    // Check MBR partition entries at 446
    for (let p = 0; p < 4; p++) {
      const pOff = 446 + p * 16;
      const pType = headerBuf[pOff + 4];
      const lbaStart = readUint32LE(headerBuf, pOff + 8);
      if ([0x0b, 0x0c].includes(pType) && lbaStart > 0) {
        partOffset = lbaStart * 512;
        break;
      }
    }
  }

  if (partOffset + 512 > blob.size) return { files: [], offsets: new Set() };

  const vbr = new Uint8Array(await blob.slice(partOffset, partOffset + 512).arrayBuffer());
  const bytesPerSector = readUint16LE(vbr, 11);
  const sectorsPerCluster = vbr[13];
  const reservedSectors = readUint16LE(vbr, 14);
  const numFats = vbr[16];
  const fatSizeSectors = readUint32LE(vbr, 36);
  const rootCluster = readUint32LE(vbr, 44);
  const vbrType = String.fromCharCode(...vbr.subarray(82, 87));

  if (
    vbrType !== 'FAT32' ||
    bytesPerSector < 512 ||
    sectorsPerCluster === 0 ||
    fatSizeSectors === 0 ||
    rootCluster < 2
  ) {
    return { files: [], offsets: new Set() };
  }

  const clusterSize = bytesPerSector * sectorsPerCluster;
  const dataStartOffset = partOffset + (reservedSectors + numFats * fatSizeSectors) * bytesPerSector;

  const clusterToOffset = (cluster) => dataStartOffset + (cluster - 2) * clusterSize;

  // Read FAT table (bounded to first 16MB to stay fast)
  const fatOffset = partOffset + reservedSectors * bytesPerSector;
  const fatReadLen = Math.min(fatSizeSectors * bytesPerSector, 16 * 1024 * 1024);
  const fatBuf = new Uint8Array(await blob.slice(fatOffset, fatOffset + fatReadLen).arrayBuffer());

  const getNextCluster = (cluster) => {
    const idx = cluster * 4;
    if (idx + 4 > fatBuf.length) return 0x0fffffff;
    return readUint32LE(fatBuf, idx) & 0x0fffffff;
  };

  const recoveredFiles = [];
  const recoveredOffsets = new Set();
  const visitedDirs = new Set();
  const dirQueue = [{ cluster: rootCluster, path: '' }];

  while (dirQueue.length > 0 && recoveredFiles.length < maxFiles) {
    if (signal?.aborted) break;
    const { cluster: startCluster, path: dirPath } = dirQueue.shift();
    if (visitedDirs.has(startCluster) || startCluster < 2) continue;
    visitedDirs.add(startCluster);

    // Follow cluster chain for directory (cap 64 clusters per dir)
    let curCluster = startCluster;
    let chainCount = 0;
    let lfnParts = [];

    while (curCluster >= 2 && curCluster < 0x0ffffff8 && chainCount < 64) {
      const dirOff = clusterToOffset(curCluster);
      if (dirOff + clusterSize > blob.size) break;
      const dirBuf = new Uint8Array(await blob.slice(dirOff, dirOff + clusterSize).arrayBuffer());

      for (let eOff = 0; eOff + 32 <= dirBuf.length; eOff += 32) {
        const entry = dirBuf.subarray(eOff, eOff + 32);
        const firstByte = entry[0];
        if (firstByte === 0x00) {
          curCluster = 0x0fffffff;
          break;
        }
        const attr = entry[11];

        // LFN entry (active or deleted 0xE5!)
        if (attr === 0x0f) {
          lfnParts.push(parseLfnPart(entry));
          continue;
        }

        // Volume label
        if (attr & 0x08) {
          lfnParts = [];
          continue;
        }

        const isDeleted = firstByte === 0xe5;
        const isDir = (attr & 0x10) !== 0;
        const highCluster = readUint16LE(entry, 20);
        const lowCluster = readUint16LE(entry, 26);
        const fileCluster = (highCluster << 16) | lowCluster;
        const fileSize = readUint32LE(entry, 28);
        const modTime = decodeFatDateTime(readUint16LE(entry, 24), readUint16LE(entry, 22));

        let name = '';
        if (lfnParts.length > 0) {
          // LFN entries are stored in reverse order
          name = lfnParts.reverse().join('').trim();
        }
        lfnParts = [];

        if (!name) {
          name = parseShortName(entry);
        }

        if (isDir) {
          if (fileCluster >= 2 && name !== '.' && name !== '..') {
            dirQueue.push({
              cluster: fileCluster,
              path: dirPath ? `${dirPath}/${name}` : name
            });
          }
          continue;
        }

        if (isDeleted && fileCluster >= 2 && fileSize > 0 && fileSize <= 64 * 1024 * 1024) {
          const dataOff = clusterToOffset(fileCluster);
          if (dataOff >= dataStartOffset && dataOff + fileSize <= blob.size) {
            const head = new Uint8Array(await blob.slice(dataOff, dataOff + Math.min(32, fileSize)).arrayBuffer());
            const detected = identifyMimeFromBytes(head);
            const mimeType = detected ? detected.mimeType : getMimeFromFilename(name);
            // Fix extension if deleted LFN wasn't intact and short name starts with '_'
            if (name.startsWith('_') && detected && !name.toLowerCase().endsWith(`.${detected.ext}`)) {
              name = `${name}.${detected.ext}`;
            }

            const fileBlob = blob.slice(dataOff, dataOff + fileSize, mimeType);
            recoveredOffsets.add(dataOff);
            recoveredFiles.push({
              id: `sd_fat32_${dataOff}_${fileSize}_${recoveredFiles.length}`,
              cardId,
              name,
              mimeType,
              size: fileSize,
              modifiedTime: modTime,
              source: 'fat32_deleted',
              sourcePath: `${sourceName}${dirPath ? '/' + dirPath : ''}`,
              offset: dataOff,
              category: getMediaCategory(mimeType, name),
              status: 'recovered_fat32',
              backedUp: true,
              blob: fileBlob
            });
          }
        }
      }

      curCluster = getNextCluster(curCluster);
      chainCount++;
    }
  }

  return { files: recoveredFiles, offsets: recoveredOffsets };
}

// --- Zero-Dependency ZIP Builder (CRC32 + Store) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export async function buildZipBlob(items) {
  const encoder = new TextEncoder();
  const parts = [];
  const centralDir = [];
  let offset = 0;
  const usedNames = new Set();

  for (const item of items) {
    if (!item.blob) continue;
    let fileName = item.name || `recovered_${item.id}`;
    if (usedNames.has(fileName)) {
      const dot = fileName.lastIndexOf('.');
      const base = dot > 0 ? fileName.slice(0, dot) : fileName;
      const ext = dot > 0 ? fileName.slice(dot) : '';
      let n = 2;
      while (usedNames.has(`${base}_${n}${ext}`)) n++;
      fileName = `${base}_${n}${ext}`;
    }
    usedNames.add(fileName);

    const nameBytes = encoder.encode(fileName);
    const dataBytes = new Uint8Array(await item.blob.arrayBuffer());
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    // Local file header (30 + nameBytes.length)
    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    parts.push(lfh, dataBytes);

    // Central directory header (46 + nameBytes.length)
    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);

    centralDir.push(cdh);
    offset += lfh.length + dataBytes.length;
  }

  let cdSize = 0;
  for (const cd of centralDir) {
    parts.push(cd);
    cdSize += cd.length;
  }

  // End of central directory (22 bytes)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, centralDir.length, true);
  ev.setUint16(10, centralDir.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  parts.push(eocd);

  return new Blob(parts, { type: 'application/zip' });
}
