import express from 'express';
import cors from 'cors';
import { google } from 'googleapis';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFile } from 'child_process';
import { promisify } from 'util';
import {
  startDriveScanJob,
  readAligned,
  extractCr2PreviewRangeFromFile
} from './sdRawScanner.js';

const execFileAsync = promisify(execFile);

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3000;

// Setup directories and database
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKUPS_DIR = path.join(__dirname, 'backups');
const DB_FILE = path.join(__dirname, 'database.json');

if (!fs.existsSync(BACKUPS_DIR)) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

function readDB() {
  if (!fs.existsSync(DB_FILE)) {
    return { users: {} };
  }
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch (err) {
    return { users: {} };
  }
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2), 'utf8');
}

// Set up the OAuth2 client
const oauth2Client = new google.auth.OAuth2(
  process.env.CLIENT_ID,
  process.env.CLIENT_SECRET,
  process.env.REDIRECT_URI
);

// Warn if client secret is placeholder
if (!process.env.CLIENT_SECRET || process.env.CLIENT_SECRET === 'YOUR_CLIENT_SECRET_HERE') {
  console.warn('WARNING: CLIENT_SECRET is not configured in server/.env. Google OAuth authorization will fail.');
}

// 1. Generate Auth URL
app.get('/api/auth/url', (req, res) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline', // Gives us a refresh token
    scope: [
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/userinfo.email'
    ],
    prompt: 'consent' // Force to get refresh token
  });
  res.json({ url });
});

// 2. Exchange Code for Token
app.post('/api/auth/token', async (req, res) => {
  const { code } = req.body;
  try {
    const { tokens } = await oauth2Client.getToken(code);
    res.json(tokens);
  } catch (error) {
    console.error('Error retrieving access token', error);
    res.status(500).json({ error: 'Failed to retrieve access token' });
  }
});

// Helper to get Google User ID
async function getUserId(client) {
  const oauth2 = google.oauth2({ version: 'v2', auth: client });
  const userInfo = await oauth2.userinfo.get();
  return userInfo.data.id;
}

// Sync user's files and download backups
async function syncUserFiles(drive, userId) {
  const db = readDB();
  if (!db.users[userId]) {
    db.users[userId] = { files: {} };
  }
  const userFiles = db.users[userId].files;

  // 1. Fetch all files from Google Drive (active and trashed)
  let googleFiles = [];
  let pageToken = null;
  try {
    do {
      const res = await drive.files.list({
        // We only back up files. Folders can be metadata-tracked and auto-recreated.
        q: "mimeType != 'application/vnd.google-apps.folder'",
        fields: "nextPageToken, files(id, name, mimeType, modifiedTime, size, parents, trashed)",
        spaces: 'drive',
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        pageToken: pageToken,
        pageSize: 100
      });
      if (res.data.files) {
        googleFiles.push(...res.data.files);
      }
      pageToken = res.data.nextPageToken;
    } while (pageToken);
  } catch (error) {
    console.error('Error listing files from Google Drive:', error);
    throw error;
  }

  const googleFileIds = new Set(googleFiles.map(f => f.id));

  // 2. Identify permanently deleted files:
  // Any file in our database that is NOT in the active/trashed list from Google Drive
  // is considered permanently deleted.
  for (const fileId in userFiles) {
    if (!googleFileIds.has(fileId)) {
      if (userFiles[fileId].status !== 'permanently_deleted') {
        userFiles[fileId].status = 'permanently_deleted';
      }
    }
  }

  // 3. Sync and download/back up files that are in Google Drive
  for (const file of googleFiles) {
    const existingFile = userFiles[file.id];
    const status = file.trashed ? 'trashed' : 'active';
    const isFolder = file.mimeType === 'application/vnd.google-apps.folder';

    // If it's a new file, or file is modified, or status changed
    if (!existingFile || existingFile.modifiedTime !== file.modifiedTime || existingFile.status !== status) {
      const userBackupDir = path.join(BACKUPS_DIR, userId);
      if (!fs.existsSync(userBackupDir)) {
        fs.mkdirSync(userBackupDir, { recursive: true });
      }

      const localPath = path.join(userBackupDir, file.id);
      let backedUp = false;
      let localExtension = '';

      // Backup files up to 50MB
      const sizeLimit = 50 * 1024 * 1024;
      const fileSize = parseInt(file.size || '0');

      if (!isFolder && fileSize <= sizeLimit) {
        try {
          console.log(`[Backup] Backing up: ${file.name} (${file.id})`);
          if (file.mimeType.startsWith('application/vnd.google-apps.')) {
            // Google Workspace document - export to Microsoft Office or PDF
            let exportMimeType = 'application/pdf';
            localExtension = '.pdf';
            if (file.mimeType === 'application/vnd.google-apps.document') {
              exportMimeType = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
              localExtension = '.docx';
            } else if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
              exportMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
              localExtension = '.xlsx';
            } else if (file.mimeType === 'application/vnd.google-apps.presentation') {
              exportMimeType = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
              localExtension = '.pptx';
            }

            const exportResponse = await drive.files.export({
              fileId: file.id,
              mimeType: exportMimeType
            }, { responseType: 'stream' });

            const dest = fs.createWriteStream(localPath + localExtension);
            await new Promise((resolve, reject) => {
              exportResponse.data
                .pipe(dest)
                .on('finish', resolve)
                .on('error', reject);
            });
            backedUp = true;
          } else {
            // Binary file - download directly
            const downloadResponse = await drive.files.get({
              fileId: file.id,
              alt: 'media'
            }, { responseType: 'stream' });

            const dest = fs.createWriteStream(localPath);
            await new Promise((resolve, reject) => {
              downloadResponse.data
                .pipe(dest)
                .on('finish', resolve)
                .on('error', reject);
            });
            backedUp = true;
          }
        } catch (downloadError) {
          console.error(`[Backup] Failed to back up file ${file.name}:`, downloadError.message);
        }
      }

      userFiles[file.id] = {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        modifiedTime: file.modifiedTime,
        parents: file.parents || [],
        localPath: backedUp ? localPath + localExtension : null,
        status: status,
        backedUp: backedUp
      };
    }
  }

  writeDB(db);
}

// Restore a file from trash or from backend backup
async function restoreFile(drive, userId, fileId) {
  const db = readDB();
  const userFiles = db.users[userId]?.files;
  if (!userFiles || !userFiles[fileId]) {
    throw new Error('File not found in database');
  }

  const fileMeta = userFiles[fileId];

  // Case 1: File is in Google Drive Trash -> Restore it directly using API
  if (fileMeta.status === 'trashed') {
    await drive.files.update({
      fileId: fileId,
      requestBody: { trashed: false }
    });
    fileMeta.status = 'active';
    writeDB(db);
    return { success: true, method: 'untrash' };
  }

  // Case 2: File is permanently deleted -> Re-upload from backup
  if (fileMeta.status === 'permanently_deleted') {
    if (!fileMeta.backedUp || !fileMeta.localPath || !fs.existsSync(fileMeta.localPath)) {
      throw new Error('No local backup file available for recovery');
    }

    // Try to find a valid parent folder
    let parents = [];
    if (fileMeta.parents && fileMeta.parents.length > 0) {
      for (const parentId of fileMeta.parents) {
        try {
          const parentCheck = await drive.files.get({ fileId: parentId, fields: 'id, trashed' });
          if (!parentCheck.data.trashed) {
            parents.push(parentId);
          }
        } catch (err) {
          // Parent folder deleted/inaccessible
        }
      }
    }

    // Upload restored file back to Drive
    const media = {
      mimeType: fileMeta.mimeType.startsWith('application/vnd.google-apps.')
        ? (fileMeta.localPath.endsWith('.docx')
          ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
          : fileMeta.localPath.endsWith('.xlsx')
            ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
            : 'application/pdf')
        : fileMeta.mimeType,
      body: fs.createReadStream(fileMeta.localPath)
    };

    const requestBody = {
      name: fileMeta.name,
      mimeType: fileMeta.mimeType.startsWith('application/vnd.google-apps.')
        ? (fileMeta.localPath.endsWith('.docx')
          ? 'application/vnd.google-apps.document'
          : fileMeta.localPath.endsWith('.xlsx')
            ? 'application/vnd.google-apps.spreadsheet'
            : 'application/vnd.google-apps.document')
        : fileMeta.mimeType
    };

    if (parents.length > 0) {
      requestBody.parents = parents;
    }

    const uploadResponse = await drive.files.create({
      requestBody,
      media: media,
      fields: 'id'
    });

    const newFileId = uploadResponse.data.id;

    // Fetch new file details to insert into database
    const newFileMeta = await drive.files.get({
      fileId: newFileId,
      fields: 'id, name, mimeType, modifiedTime, size, parents'
    });

    // Move/rename backup file to match new file ID
    const newLocalPath = path.join(BACKUPS_DIR, userId, newFileId);
    fs.copyFileSync(fileMeta.localPath, newLocalPath);

    userFiles[newFileId] = {
      id: newFileId,
      name: newFileMeta.data.name,
      mimeType: newFileMeta.data.mimeType,
      size: newFileMeta.data.size,
      modifiedTime: newFileMeta.data.modifiedTime,
      parents: newFileMeta.data.parents || [],
      localPath: newLocalPath,
      status: 'active',
      backedUp: true
    };

    // Delete old database entry and file backup
    delete userFiles[fileId];
    try {
      fs.unlinkSync(fileMeta.localPath);
    } catch (e) { }

    writeDB(db);
    return { success: true, method: 'upload', newFileId };
  }

  return { success: false, reason: 'File is already active' };
}

// 3. Fetch Trashed & Backup Files
app.post('/api/drive/trash', async (req, res) => {
  const { tokens } = req.body;

  const client = new google.auth.OAuth2(process.env.CLIENT_ID, process.env.CLIENT_SECRET);
  client.setCredentials(tokens);
  const drive = google.drive({ version: 'v3', auth: client });

  try {
    const userId = await getUserId(client);

    // Sync Google Drive files to create backups and identify permanently deleted files
    await syncUserFiles(drive, userId);

    // Read synced files from database and filter for trashed/permanently deleted
    const db = readDB();
    const userFiles = db.users[userId]?.files || {};

    const displayFiles = Object.values(userFiles).filter(file =>
      file.status === 'trashed' || file.status === 'permanently_deleted'
    );

    res.json({ files: displayFiles });
  } catch (error) {
    console.error('Error listing/syncing trashed files:', error);
    res.status(500).json({ error: 'Failed to fetch trashed and deleted files' });
  }
});

// 4. Restore File (from trash or backup)
app.post('/api/drive/restore', async (req, res) => {
  const { tokens, fileId } = req.body;

  const client = new google.auth.OAuth2(process.env.CLIENT_ID, process.env.CLIENT_SECRET);
  client.setCredentials(tokens);
  const drive = google.drive({ version: 'v3', auth: client });

  try {
    const userId = await getUserId(client);
    const result = await restoreFile(drive, userId, fileId);
    res.json(result);
  } catch (error) {
    console.error('Error restoring file:', error);
    res.status(500).json({ error: error.message || 'Failed to restore file' });
  }
});

// 5. Download File (from Drive or local backup)
app.post('/api/drive/download', async (req, res) => {
  const { tokens, fileId } = req.body;

  const client = new google.auth.OAuth2(process.env.CLIENT_ID, process.env.CLIENT_SECRET);
  client.setCredentials(tokens);
  const drive = google.drive({ version: 'v3', auth: client });

  try {
    const userId = await getUserId(client);
    const db = readDB();
    const fileMeta = db.users[userId]?.files[fileId];

    if (fileMeta && fileMeta.status === 'permanently_deleted') {
      if (fileMeta.backedUp && fileMeta.localPath && fs.existsSync(fileMeta.localPath)) {
        res.setHeader('Content-Type', fileMeta.mimeType);
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(fileMeta.name)}"`);
        fs.createReadStream(fileMeta.localPath).pipe(res);
        return;
      } else {
        return res.status(404).json({ error: 'Local backup file not found' });
      }
    }

    // Otherwise, download directly from Google Drive
    const response = await drive.files.get({
      fileId: fileId,
      alt: 'media'
    }, { responseType: 'stream' });

    res.setHeader('Content-Type', response.headers['content-type']);
    res.setHeader('Content-Disposition', `attachment`);
    response.data.pipe(res);
  } catch (error) {
    console.error('Error downloading file:', error);
    res.status(500).json({ error: 'Failed to download file' });
  }
});

// 6. Get User Profile
app.post('/api/auth/profile', async (req, res) => {
  const { tokens } = req.body;

  const client = new google.auth.OAuth2(process.env.CLIENT_ID, process.env.CLIENT_SECRET);
  client.setCredentials(tokens);
  const oauth2 = google.oauth2({ version: 'v2', auth: client });

  try {
    const userInfo = await oauth2.userinfo.get();
    res.json(userInfo.data);
  } catch (error) {
    console.error('Error fetching user profile', error);
    res.status(500).json({ error: 'Failed to fetch profile' });
  }
});

// --- Optional Local Physical SD Card Recovery Endpoints ---

const sdScanCache = new Map();

async function listRemovableDrives() {
  if (process.platform === 'win32') {
    const psScript = "Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=2' | Select-Object DeviceID, VolumeName, FileSystem, Size, FreeSpace | ConvertTo-Json -Compress";
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 5000 });
    const raw = (stdout || '').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map((d) => ({
      mount: `${d.DeviceID}\\`,
      deviceId: d.DeviceID,
      label: d.VolumeName || 'Removable SD',
      fileSystem: d.FileSystem || '',
      size: Number(d.Size || 0),
      freeSpace: Number(d.FreeSpace || 0)
    }));
  }

  if (process.platform === 'linux') {
    const { stdout } = await execFileAsync('lsblk', ['-J', '-b', '-o', 'NAME,MOUNTPOINT,LABEL,FSTYPE,SIZE,RM'], { timeout: 5000 });
    const data = JSON.parse(stdout || '{}');
    const drives = [];
    const visit = (dev) => {
      if (dev.rm && dev.mountpoint) {
        drives.push({
          mount: dev.mountpoint,
          deviceId: `/dev/${dev.name}`,
          label: dev.label || 'Removable SD',
          fileSystem: dev.fstype || '',
          size: Number(dev.size || 0),
          freeSpace: 0
        });
      }
      if (Array.isArray(dev.children)) dev.children.forEach(visit);
    };
    (data.blockdevices || []).forEach(visit);
    return drives;
  }

  return [];
}

app.get('/api/sdcard/drives', async (req, res) => {
  try {
    const drives = await listRemovableDrives();
    res.json({ drives });
  } catch (err) {
    console.error('Error listing removable drives:', err.message);
    res.status(500).json({ error: 'Failed to list removable drives', drives: [] });
  }
});

app.post('/api/sdcard/scan', async (req, res) => {
  const { mount } = req.body || {};
  if (!mount) {
    return res.status(400).json({ error: 'Missing drive mount path' });
  }

  try {
    const drives = await listRemovableDrives();
    const matchedDrive = drives.find((d) => path.resolve(d.mount) === path.resolve(mount));
    if (!matchedDrive) {
      return res.status(403).json({ error: 'Mount path is not a recognized removable drive' });
    }

    // Cancel any older active scan jobs
    for (const oldScan of sdScanCache.values()) {
      if (oldScan.status === 'scanning') {
        oldScan.cancelled = true;
      }
    }

    const scanId = `scan_${Date.now()}`;
    const scanState = {
      scanId,
      status: 'scanning',
      phase: 'Starting SD card scan...',
      scannedBytes: 0,
      totalBytes: matchedDrive.size || 0,
      cancelled: false,
      files: [],
      fileMap: new Map()
    };

    sdScanCache.set(scanId, scanState);
    if (sdScanCache.size > 3) {
      const oldestKey = sdScanCache.keys().next().value;
      const oldest = sdScanCache.get(oldestKey);
      if (oldest) oldest.cancelled = true;
      sdScanCache.delete(oldestKey);
    }

    console.log(`[SD Scan] Starting scan ${scanId} on ${matchedDrive.mount} (${matchedDrive.label})`);

    startDriveScanJob({
      drive: matchedDrive,
      scanState,
      onItem: ({ meta, diskFile, rawSlice }) => {
        scanState.files.push(meta);
        scanState.fileMap.set(meta.id, { diskFile, rawSlice, meta });
      }
    });

    res.json({
      scanId,
      status: scanState.status,
      phase: scanState.phase,
      scannedBytes: scanState.scannedBytes,
      totalBytes: scanState.totalBytes,
      files: scanState.files
    });
  } catch (err) {
    console.error('Error scanning SD drive:', err);
    res.status(500).json({ error: err.message || 'Failed to scan SD card drive' });
  }
});

app.get('/api/sdcard/scan/:scanId', (req, res) => {
  const scanState = sdScanCache.get(req.params.scanId);
  if (!scanState) {
    return res.status(404).json({ error: 'Scan session not found' });
  }
  res.json({
    scanId: scanState.scanId,
    status: scanState.status,
    phase: scanState.phase,
    scannedBytes: scanState.scannedBytes,
    totalBytes: scanState.totalBytes,
    files: scanState.files
  });
});

app.post('/api/sdcard/scan/:scanId/cancel', (req, res) => {
  const scanState = sdScanCache.get(req.params.scanId);
  if (!scanState) {
    return res.status(404).json({ error: 'Scan session not found' });
  }
  scanState.cancelled = true;
  res.json({ ok: true });
});

app.get('/api/sdcard/file/:scanId/:fileId', (req, res) => {
  const { scanId, fileId } = req.params;
  const wantPreview = req.query.preview === '1';
  const scanState = sdScanCache.get(scanId);
  const entry = scanState?.fileMap?.get(fileId);
  if (!entry) {
    return res.status(404).json({ error: 'Recovered file not found' });
  }

  // Case 1: Active/trash file on mounted filesystem
  if (entry.diskFile) {
    const { fullPath, mimeType, name } = entry.diskFile;
    if (!fs.existsSync(fullPath)) {
      return res.status(404).json({ error: 'File no longer exists on drive' });
    }

    if (wantPreview && mimeType === 'image/x-canon-cr2') {
      try {
        const cr2Info = extractCr2PreviewRangeFromFile(fullPath);
        if (cr2Info && cr2Info.previewLength > 0) {
          const fd = fs.openSync(fullPath, 'r');
          const previewBuf = Buffer.allocUnsafe(cr2Info.previewLength);
          fs.readSync(fd, previewBuf, 0, cr2Info.previewLength, cr2Info.previewOffset);
          fs.closeSync(fd);
          res.setHeader('Content-Type', 'image/jpeg');
          res.setHeader('Cache-Control', 'public, max-age=300');
          return res.send(previewBuf);
        }
      } catch {
        return res.status(404).json({ error: 'Preview unavailable' });
      }
    }

    res.setHeader('Content-Type', mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}"`);
    return fs.createReadStream(fullPath).pipe(res);
  }

  // Case 2: Raw volume carved or FAT32 deleted slice
  if (entry.rawSlice) {
    const { rawPath, offset, size, mimeType, name, previewRange } = entry.rawSlice;
    let fd;
    try {
      fd = fs.openSync(rawPath, 'r');
      let targetOffset = offset;
      let targetSize = size;
      let outMime = mimeType || 'application/octet-stream';

      if (wantPreview && previewRange && previewRange.length > 0) {
        targetOffset = offset + previewRange.offset;
        targetSize = previewRange.length;
        outMime = 'image/jpeg';
      }

      res.setHeader('Content-Type', outMime);
      res.setHeader('Content-Length', targetSize);
      res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(name)}"`);
      if (wantPreview) {
        res.setHeader('Cache-Control', 'public, max-age=300');
      }

      const STREAM_CHUNK = 256 * 1024;
      let sent = 0;
      while (sent < targetSize) {
        const toRead = Math.min(STREAM_CHUNK, targetSize - sent);
        const sliceBuf = readAligned(fd, targetOffset + sent, toRead);
        if (sliceBuf.length === 0) break;
        res.write(sliceBuf);
        sent += sliceBuf.length;
      }
      res.end();
    } catch (err) {
      console.error('Error streaming raw slice:', err.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to read raw SD card slice' });
      } else {
        res.end();
      }
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { }
      }
    }
    return;
  }

  res.status(404).json({ error: 'Recovered file source unavailable' });
});

app.listen(PORT, () => {
  console.log(`Backend server running on http://localhost:${PORT}`);
});
