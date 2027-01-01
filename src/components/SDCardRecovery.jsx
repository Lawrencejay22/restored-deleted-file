import { useState, useEffect, useRef, useCallback, Fragment } from 'react';
import {
  HardDrive,
  FolderSearch,
  FileSearch,
  Download,
  FolderOutput,
  Archive,
  ShieldCheck,
  Trash2,
  Image,
  FileVideo,
  FileAudio,
  FileText,
  Layers,
  LayoutGrid,
  List,
  RefreshCw,
  X,
  CheckSquare,
  Square,
  UploadCloud,
  Server,
  ChevronDown,
  ChevronUp,
  ChevronRight,
  AlertCircle
} from 'lucide-react';
import SDFileItem from './SDFileItem';
import {
  MEDIA_CATEGORIES,
  getMediaCategory,
  getMimeFromFilename,
  isRecoveryFolderName,
  isCarvableContainerFile,
  identifyMimeFromBytes,
  carveFromBlob,
  parseFat32DeletedFromBlob,
  buildZipBlob
} from '../services/sdCarver';
import {
  getAllSDFiles,
  saveMultipleSDFileBackups,
  clearSDFiles
} from '../services/db';

const SERVER_URL = 'http://localhost:3000';

function formatBytes(bytes) {
  if (!bytes && bytes !== 0) return '0 B';
  const num = Number(bytes);
  if (isNaN(num) || num === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(num) / Math.log(1024));
  return `${(num / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

function SDCardRecovery({ accessToken = null }) {
  const [files, setFiles] = useState([]);
  const [selectedIds, setSelectedIds] = useState(new Set());
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState('');
  const [scanProgress, setScanProgress] = useState({ scannedBytes: 0, totalBytes: 0, foundCount: 0 });
  const [error, setError] = useState(null);

  // Filters & view state
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('recoverable'); // 'recoverable' | 'all' | 'active'
  const [searchQuery, setSearchQuery] = useState('');
  const [layoutView, setLayoutView] = useState('grid');
  const [sortBy, setSortBy] = useState('modifiedTime');
  const [sortOrder, setSortOrder] = useState('desc');
  const [groupBy, setGroupBy] = useState('none');
  const [expandedGroups, setExpandedGroups] = useState({});

  // Preview modal
  const [previewFile, setPreviewFile] = useState(null);
  const [previewUrl, setPreviewUrl] = useState(null);

  // Local server SD drives (optional)
  const [serverAvailable, setServerAvailable] = useState(false);
  const [localDrives, setLocalDrives] = useState([]);
  const [loadingDrives, setLoadingDrives] = useState(false);

  const abortControllerRef = useRef(null);
  const activeServerScanIdRef = useRef(null);
  const pollTimerRef = useRef(null);
  const imageInputRef = useRef(null);
  const folderInputRef = useRef(null);

  // Load saved SD card snapshots/recoveries from IndexedDB on mount
  useEffect(() => {
    let active = true;
    getAllSDFiles()
      .then((cached) => {
        if (active && cached.length > 0) {
          setFiles(cached);
        }
      })
      .catch((err) => console.error('Failed to load SD cache:', err));
    return () => {
      active = false;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
      }
    };
  }, []);

  // Check optional local backend for attached physical SD cards
  const fetchLocalDrives = useCallback(async () => {
    setLoadingDrives(true);
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1500);
      const res = await fetch(`${SERVER_URL}/api/sdcard/drives`, { signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) {
        const data = await res.json();
        setServerAvailable(true);
        setLocalDrives(data.drives || []);
      } else {
        setServerAvailable(false);
      }
    } catch {
      setServerAvailable(false);
      setLocalDrives([]);
    } finally {
      setLoadingDrives(false);
    }
  }, []);

  useEffect(() => {
    fetchLocalDrives();
  }, [fetchLocalDrives]);

  // Preview URL lifecycle
  useEffect(() => {
    if (!previewFile) {
      setPreviewUrl(null);
      return;
    }
    if (previewFile.previewUrl) {
      setPreviewUrl(previewFile.previewUrl);
      return;
    }
    if (previewFile.serverUrl) {
      setPreviewUrl(previewFile.serverUrl);
      return;
    }
    const blobToUse = previewFile.previewBlob || previewFile.blob;
    if (!blobToUse) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(blobToUse);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [previewFile]);

  // Close preview on Escape
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') setPreviewFile(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const cancelScan = async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    if (activeServerScanIdRef.current) {
      const id = activeServerScanIdRef.current;
      activeServerScanIdRef.current = null;
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      try {
        await fetch(`${SERVER_URL}/api/sdcard/scan/${encodeURIComponent(id)}/cancel`, { method: 'POST' });
      } catch {
        // Ignore cancel failure
      }
      setScanning(false);
      setScanStatus('Raw SD card memory scan cancelled. Partial results kept below.');
    }
  };

  // Helper to get a usable Blob for any file (local Blob or fetched from local server)
  const resolveFileBlob = async (file) => {
    if (file.blob) return file.blob;
    if (file.serverUrl) {
      const res = await fetch(file.serverUrl);
      if (!res.ok) throw new Error('Failed to fetch recovered file from local server');
      return await res.blob();
    }
    throw new Error('File data is unavailable');
  };

  // --- 1. Folder / Mounted SD Card Scanner ---
  const processScannedEntries = async (entries, cardName, signal) => {
    const cardId = `folder_${cardName}`;
    const discovered = [];
    const activeRelPaths = new Set();
    let processedCount = 0;

    setScanStatus(`Inspecting ${entries.length} entries on "${cardName}"...`);

    for (const entry of entries) {
      if (signal.aborted) throw new DOMException('Scan cancelled', 'AbortError');
      processedCount++;

      const { file, relPath, inRecoveryFolder } = entry;
      if (!file || file.size === 0) continue;

      if (processedCount % 15 === 0) {
        setScanStatus(`Scanning (${processedCount}/${entries.length}): ${file.name}`);
      }

      // Check if file is a carvable fragment/container (.CHK, .thumbdata*, .bin, .tmp)
      if (isCarvableContainerFile(file.name) && file.size <= 512 * 1024 * 1024) {
        // First check if the .CHK file itself starts with a clean media signature
        if (file.name.toLowerCase().endsWith('.chk') && file.size <= 50 * 1024 * 1024) {
          const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
          const detected = identifyMimeFromBytes(head);
          if (detected) {
            const base = file.name.replace(/\.chk$/i, '');
            const fixedName = `${base}.${detected.ext}`;
            const typedBlob = file.slice(0, file.size, detected.mimeType);
            discovered.push({
              id: `sd_chk_${cardId}_${relPath}_${file.size}`,
              cardId,
              name: fixedName,
              mimeType: detected.mimeType,
              size: file.size,
              modifiedTime: new Date(file.lastModified || Date.now()).toISOString(),
              source: 'trash_fragment',
              sourcePath: relPath,
              category: getMediaCategory(detected.mimeType, fixedName),
              status: 'trash_fragment',
              backedUp: true,
              blob: typedBlob
            });
            continue;
          }
        }

        // Deep-carve embedded photos/videos/docs out of .thumbdata* / .chk / .bin
        if (file.size >= 2048) {
          const carved = await carveFromBlob(file, {
            sourceName: file.name,
            sourceType: 'trash_fragment',
            cardId,
            signal,
            onFileFound: (item) => {
              item.status = 'trash_fragment';
              item.sourcePath = `${relPath} @ 0x${item.offset.toString(16).toUpperCase()}`;
            }
          });
          discovered.push(...carved);
        }
        continue;
      }

      // Normal or hidden/trashed file on SD card
      let mimeType = file.type || getMimeFromFilename(file.name);
      let finalName = file.name;

      // If unknown extension, peek magic bytes
      if (mimeType === 'application/octet-stream' && file.size >= 16) {
        const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
        const detected = identifyMimeFromBytes(head);
        if (detected) {
          mimeType = detected.mimeType;
          if (!finalName.includes('.')) {
            finalName = `${finalName}.${detected.ext}`;
          }
        }
      }

      const category = getMediaCategory(mimeType, finalName);
      const status = inRecoveryFolder ? 'trash_fragment' : 'active';
      if (!inRecoveryFolder) {
        activeRelPaths.add(relPath);
      }

      // Store reference (File IS a Blob, so previews/downloads work immediately without copying!)
      discovered.push({
        id: `sd_fs_${cardId}_${relPath}`,
        cardId,
        relPath,
        name: finalName,
        mimeType,
        size: file.size,
        modifiedTime: new Date(file.lastModified || Date.now()).toISOString(),
        source: inRecoveryFolder ? 'trash_fragment' : 'sd_folder',
        sourcePath: relPath,
        category,
        status,
        backedUp: file.size <= 25 * 1024 * 1024,
        blob: file
      });
    }

    // Compare against existing IndexedDB snapshots for this card to detect newly deleted files!
    const existingSnapshots = await getAllSDFiles(cardId);
    const snapshotMissing = [];
    for (const snap of existingSnapshots) {
      if (
        (snap.status === 'active' || snap.status === 'snapshot_deleted') &&
        snap.relPath &&
        !activeRelPaths.has(snap.relPath) &&
        snap.blob
      ) {
        snapshotMissing.push({
          ...snap,
          status: 'snapshot_deleted'
        });
      }
    }

    // Save missing snapshot status updates
    if (snapshotMissing.length > 0) {
      await saveMultipleSDFileBackups(snapshotMissing);
    }

    // Combine: recovered/trash + snapshot-deleted + active
    const mergedMap = new Map();
    for (const item of [...snapshotMissing, ...discovered]) {
      mergedMap.set(item.id, item);
    }
    const mergedList = Array.from(mergedMap.values());

    setFiles((prev) => {
      const otherCards = prev.filter((f) => f.cardId !== cardId);
      return [...mergedList, ...otherCards];
    });

    const recoveredCount = mergedList.filter((f) => f.status !== 'active').length;
    setScanStatus(
      `Scan complete! Found ${recoveredCount} recoverable/trashed items and ${mergedList.length - recoveredCount} active files on "${cardName}".`
    );
  };

  const handleScanDirectory = async () => {
    setError(null);
    if (!window.showDirectoryPicker) {
      // Fallback to webkitdirectory input
      folderInputRef.current?.click();
      return;
    }

    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setScanning(true);
      setScanProgress({ scannedBytes: 0, totalBytes: 0, foundCount: 0 });
      setScanStatus(`Reading folders from "${dirHandle.name}"...`);

      const entries = [];
      const walk = async (handle, prefix = '', parentInRecovery = false) => {
        if (controller.signal.aborted) throw new DOMException('Scan cancelled', 'AbortError');
        for await (const [name, child] of handle.entries()) {
          const relPath = prefix ? `${prefix}/${name}` : name;
          if (child.kind === 'directory') {
            const isRecDir = parentInRecovery || isRecoveryFolderName(name);
            await walk(child, relPath, isRecDir);
          } else if (child.kind === 'file') {
            try {
              const file = await child.getFile();
              entries.push({ file, relPath, inRecoveryFolder: parentInRecovery });
            } catch (e) {
              console.warn(`Skipped unreadable file ${relPath}:`, e);
            }
          }
        }
      };

      await walk(dirHandle);
      await processScannedEntries(entries, dirHandle.name, controller.signal);
    } catch (err) {
      if (err.name === 'AbortError' && err.message !== 'Scan cancelled') {
        // User cancelled native folder picker
        setScanStatus('');
        return;
      }
      if (err.message === 'Scan cancelled') {
        setScanStatus('Scan cancelled.');
      } else {
        console.error('Folder scan error:', err);
        setError(`Failed to scan folder: ${err.message}`);
      }
    } finally {
      setScanning(false);
    }
  };

  const handleFallbackFolderInput = async (e) => {
    const fileList = Array.from(e.target.files || []);
    e.target.value = '';
    if (fileList.length === 0) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setScanning(true);
    setError(null);

    try {
      const rootName = fileList[0].webkitRelativePath?.split('/')[0] || 'SD_Card';
      const entries = fileList.map((file) => {
        const relPath = file.webkitRelativePath || file.name;
        const segments = relPath.split('/');
        const inRecoveryFolder = segments.some((seg) => isRecoveryFolderName(seg));
        return { file, relPath, inRecoveryFolder };
      });
      await processScannedEntries(entries, rootName, controller.signal);
    } catch (err) {
      if (err.message !== 'Scan cancelled') {
        setError(`Folder scan failed: ${err.message}`);
      } else {
        setScanStatus('Scan cancelled.');
      }
    } finally {
      setScanning(false);
    }
  };

  // --- 2. Raw Disk Image Deep Carver (.img, .dd, .raw, .bin, .iso) ---
  const handleImageFileSelected = async (e) => {
    const imgFile = e.target.files?.[0];
    e.target.value = '';
    if (!imgFile) return;

    const controller = new AbortController();
    abortControllerRef.current = controller;
    setScanning(true);
    setError(null);
    setScanProgress({ scannedBytes: 0, totalBytes: imgFile.size, foundCount: 0 });
    setScanStatus(`Checking FAT32 deleted entries in "${imgFile.name}"...`);

    const cardId = `img_${imgFile.name}_${imgFile.size}`;

    try {
      // Phase 1: Parse FAT32 deleted directory entries (recovers original filenames & dates)
      const fatResult = await parseFat32DeletedFromBlob(imgFile, {
        cardId,
        sourceName: imgFile.name,
        signal: controller.signal
      });

      if (fatResult.files.length > 0) {
        setFiles((prev) => [...fatResult.files, ...prev.filter((f) => f.cardId !== cardId)]);
      }

      // Phase 2: Streaming binary signature carving across raw sectors
      setScanStatus(`Deep carving deleted photos, videos & documents from "${imgFile.name}"...`);
      let liveList = [...fatResult.files];

      const carvedFiles = await carveFromBlob(imgFile, {
        sourceName: imgFile.name,
        sourceType: 'carved',
        cardId,
        existingOffsets: fatResult.offsets,
        signal: controller.signal,
        onFileFound: (item) => {
          liveList = [...liveList, item];
          // Update UI incrementally every few files so user sees recovered photos appear live!
          if (liveList.length <= 15 || liveList.length % 5 === 0) {
            setFiles((prev) => {
              const others = prev.filter((f) => f.cardId !== cardId);
              return [...liveList, ...others];
            });
          }
        },
        onProgress: (prog) => {
          setScanProgress({
            scannedBytes: prog.scannedBytes,
            totalBytes: prog.totalBytes,
            foundCount: fatResult.files.length + prog.foundCount
          });
        }
      });

      const allImageRecovered = [...fatResult.files, ...carvedFiles];
      setFiles((prev) => [...allImageRecovered, ...prev.filter((f) => f.cardId !== cardId)]);

      setScanStatus(
        `Deep scan complete! Recovered ${allImageRecovered.length} files (${fatResult.files.length} from FAT32 directory, ${carvedFiles.length} by signature carving).`
      );
    } catch (err) {
      if (err.name === 'AbortError') {
        setScanStatus('Deep scan cancelled. Partial results kept below.');
      } else {
        console.error('Image carve error:', err);
        setError(`Deep scan failed: ${err.message}`);
      }
    } finally {
      setScanning(false);
    }
  };

  // --- 3. Local Server Physical SD Card Scan (Folders + FAT32 Deleted + Raw Memory Carving) ---
  const mapServerFiles = (scanId, cardId, rawFiles) =>
    (rawFiles || []).map((f) => {
      const baseUrl = `${SERVER_URL}/api/sdcard/file/${encodeURIComponent(scanId)}/${encodeURIComponent(f.id)}`;
      return {
        ...f,
        cardId,
        category: getMediaCategory(f.mimeType, f.name),
        serverUrl: baseUrl,
        previewUrl:
          f.hasPreview || f.mimeType === 'image/x-canon-cr2'
            ? `${baseUrl}?preview=1`
            : f.mimeType?.startsWith('image/')
              ? baseUrl
              : null
      };
    });

  const handleScanLocalDrive = async (drive) => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setScanning(true);
    setError(null);
    setScanProgress({ scannedBytes: 0, totalBytes: drive.size || 0, foundCount: 0 });
    setScanStatus(`Opening raw SD card memory on ${drive.mount} (${drive.label || 'Removable SD'})...`);

    const cardId = `server_${drive.mount}`;

    try {
      const res = await fetch(`${SERVER_URL}/api/sdcard/scan`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mount: drive.mount, deviceId: drive.deviceId })
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server error (${res.status})`);
      }
      const startData = await res.json();
      const scanId = startData.scanId;
      activeServerScanIdRef.current = scanId;

      const applyScanSnapshot = (snap) => {
        const mapped = mapServerFiles(scanId, cardId, snap.files);
        setFiles((prev) => [...mapped, ...prev.filter((f) => f.cardId !== cardId)]);
        const carvedCount = mapped.filter((f) => f.status !== 'active').length;
        setScanProgress({
          scannedBytes: snap.scannedBytes || 0,
          totalBytes: snap.totalBytes || drive.size || 0,
          foundCount: carvedCount
        });
        setScanStatus(snap.phase || `Scanning ${drive.mount}...`);
        return { mapped, carvedCount };
      };

      applyScanSnapshot(startData);

      if (startData.status !== 'scanning') {
        activeServerScanIdRef.current = null;
        setScanning(false);
        return;
      }

      const poll = async () => {
        if (activeServerScanIdRef.current !== scanId) return;
        try {
          const pollRes = await fetch(`${SERVER_URL}/api/sdcard/scan/${encodeURIComponent(scanId)}`);
          if (!pollRes.ok) throw new Error(`Poll failed (${pollRes.status})`);
          const snap = await pollRes.json();
          if (activeServerScanIdRef.current !== scanId) return;

          const { mapped, carvedCount } = applyScanSnapshot(snap);

          if (snap.status === 'scanning') {
            pollTimerRef.current = setTimeout(poll, 700);
          } else {
            activeServerScanIdRef.current = null;
            setScanning(false);
            if (snap.status === 'error') {
              setError(snap.phase || 'Raw SD card scan failed');
            } else {
              setScanStatus(
                `Raw memory scan complete on ${drive.mount}: ${carvedCount} deleted/recovered items and ${mapped.length - carvedCount} active files.`
              );
            }
          }
        } catch (pollErr) {
          activeServerScanIdRef.current = null;
          setScanning(false);
          setError(`Lost connection during SD scan: ${pollErr.message}`);
        }
      };

      pollTimerRef.current = setTimeout(poll, 700);
    } catch (err) {
      console.error('Server drive scan failed:', err);
      setError(`Local drive scan failed: ${err.message}`);
      activeServerScanIdRef.current = null;
      setScanning(false);
    }
  };

  // --- Snapshot / Protect Active SD Card Files in IndexedDB ---
  const handleSnapshotToIndexedDB = async () => {
    const activeToBackUp = files.filter(
      (f) => f.status === 'active' && f.blob && f.size <= 25 * 1024 * 1024
    );
    if (activeToBackUp.length === 0) {
      alert('Scan an SD card folder with active files (under 25MB each) first to create a recovery snapshot.');
      return;
    }
    const maxItems = activeToBackUp.slice(0, 200);
    setScanning(true);
    setScanStatus(`Saving recovery snapshot (${maxItems.length} files) to browser IndexedDB...`);
    try {
      await saveMultipleSDFileBackups(maxItems);
      setScanStatus(
        `Snapshot saved (${maxItems.length} files)! If you delete these from your SD card later and re-scan, you can recover them here.`
      );
    } catch (err) {
      console.error('Snapshot error:', err);
      setError(`Failed to save snapshot: ${err.message}`);
    } finally {
      setScanning(false);
    }
  };

  // --- Restore / Export Actions ---
  const handleDownloadSingle = async (file) => {
    try {
      const blob = await resolveFileBlob(file);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = file.name || 'recovered_file';
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      alert(`Download failed: ${err.message}`);
    }
  };

  const handleDownloadZip = async (targetFiles) => {
    if (!targetFiles || targetFiles.length === 0) return;
    setScanning(true);
    setScanStatus(`Packaging ${targetFiles.length} recovered files into ZIP...`);
    try {
      const resolved = [];
      for (const f of targetFiles) {
        try {
          const blob = await resolveFileBlob(f);
          resolved.push({ ...f, blob });
        } catch (e) {
          console.warn(`Skipping ${f.name}:`, e);
        }
      }
      if (resolved.length === 0) {
        throw new Error('No downloadable file data found.');
      }
      const zipBlob = await buildZipBlob(resolved);
      const url = URL.createObjectURL(zipBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `sd-card-recovered-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(link);
      link.click();
      link.parentNode.removeChild(link);
      URL.revokeObjectURL(url);
      setScanStatus(`Exported ${resolved.length} files to ZIP!`);
    } catch (err) {
      alert(`ZIP export failed: ${err.message}`);
    } finally {
      setScanning(false);
    }
  };

  const handleSaveToFolder = async (targetFiles) => {
    if (!window.showDirectoryPicker) {
      alert('Direct folder writing requires Chrome or Edge. Use "Download ZIP" instead.');
      return;
    }
    if (!targetFiles || targetFiles.length === 0) return;

    try {
      const destDir = await window.showDirectoryPicker({ mode: 'readwrite' });
      setScanning(true);
      let saved = 0;

      for (const f of targetFiles) {
        setScanStatus(`Saving (${saved + 1}/${targetFiles.length}): ${f.name}...`);
        const blob = await resolveFileBlob(f);
        const fileHandle = await destDir.getFileHandle(f.name, { create: true });
        const writable = await fileHandle.createWritable();
        await writable.write(blob);
        await writable.close();
        saved++;
      }
      setScanStatus(`Restored ${saved} files directly into "${destDir.name}"!`);
    } catch (err) {
      if (err.name !== 'AbortError') {
        alert(`Save to folder failed: ${err.message}`);
      }
    } finally {
      setScanning(false);
    }
  };

  const handleUploadToDrive = async (file) => {
    if (!accessToken) {
      alert('Please sign in with Google Drive first to save recovered files to Drive.');
      return;
    }
    setScanning(true);
    setScanStatus(`Uploading "${file.name}" to Google Drive...`);
    try {
      const blob = await resolveFileBlob(file);
      const metadata = {
        name: file.name,
        mimeType: file.mimeType || 'application/octet-stream'
      };
      const boundary = 'sd_drive_boundary_' + Date.now();
      const body = new Blob(
        [
          `--${boundary}\r\n`,
          'Content-Type: application/json; charset=UTF-8\r\n\r\n',
          JSON.stringify(metadata),
          `\r\n--${boundary}\r\n`,
          `Content-Type: ${metadata.mimeType}\r\n\r\n`,
          blob,
          `\r\n--${boundary}--`
        ],
        { type: `multipart/related; boundary=${boundary}` }
      );

      const res = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`
        },
        body
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || `HTTP ${res.status}`);
      }
      setScanStatus(`Saved "${file.name}" to your Google Drive!`);
    } catch (err) {
      alert(`Google Drive upload failed: ${err.message}`);
    } finally {
      setScanning(false);
    }
  };

  const handleClearResults = async () => {
    if (files.length === 0) return;
    if (!window.confirm('Clear all scanned SD card files and saved SD snapshots from this view?')) return;
    await clearSDFiles();
    setFiles([]);
    setSelectedIds(new Set());
    setScanStatus('');
  };

  // --- Filtering, Sorting, Grouping ---
  const recoverableFiles = files.filter((f) => f.status !== 'active');
  const activeCardFiles = files.filter((f) => f.status === 'active');

  const photoCount = files.filter((f) => (f.category || getMediaCategory(f.mimeType, f.name)) === MEDIA_CATEGORIES.PHOTO).length;
  const videoCount = files.filter((f) => (f.category || getMediaCategory(f.mimeType, f.name)) === MEDIA_CATEGORIES.VIDEO).length;
  const otherCount = files.length - photoCount - videoCount;

  const filteredFiles = files
    .filter((f) => {
      if (statusFilter === 'recoverable' && f.status === 'active') return false;
      if (statusFilter === 'active' && f.status !== 'active') return false;

      const cat = f.category || getMediaCategory(f.mimeType, f.name);
      if (categoryFilter === 'photo' && cat !== MEDIA_CATEGORIES.PHOTO) return false;
      if (categoryFilter === 'video' && cat !== MEDIA_CATEGORIES.VIDEO) return false;
      if (categoryFilter === 'audio' && cat !== MEDIA_CATEGORIES.AUDIO) return false;
      if (
        categoryFilter === 'docs' &&
        cat !== MEDIA_CATEGORIES.DOCUMENT &&
        cat !== MEDIA_CATEGORIES.ARCHIVE &&
        cat !== MEDIA_CATEGORIES.OTHER
      ) {
        return false;
      }

      if (searchQuery && !(f.name || '').toLowerCase().includes(searchQuery.toLowerCase())) {
        return false;
      }
      return true;
    })
    .sort((a, b) => {
      let valA;
      let valB;
      if (sortBy === 'name') {
        valA = (a.name || '').toLowerCase();
        valB = (b.name || '').toLowerCase();
      } else if (sortBy === 'size') {
        valA = parseInt(a.size || '0', 10);
        valB = parseInt(b.size || '0', 10);
      } else if (sortBy === 'mimeType') {
        valA = (a.mimeType || '').toLowerCase();
        valB = (b.mimeType || '').toLowerCase();
      } else {
        valA = new Date(a.modifiedTime || 0).getTime();
        valB = new Date(b.modifiedTime || 0).getTime();
      }
      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allFilteredSelected =
    filteredFiles.length > 0 && filteredFiles.every((f) => selectedIds.has(f.id));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(filteredFiles.map((f) => f.id)));
    }
  };

  const selectedFilesList = filteredFiles.filter((f) => selectedIds.has(f.id));
  const actionTargetFiles = selectedFilesList.length > 0 ? selectedFilesList : filteredFiles;

  const getGroupLabel = (file) => {
    if (groupBy === 'category') {
      const cat = file.category || getMediaCategory(file.mimeType, file.name);
      if (cat === MEDIA_CATEGORIES.PHOTO) return 'Photos';
      if (cat === MEDIA_CATEGORIES.VIDEO) return 'Videos';
      if (cat === MEDIA_CATEGORIES.AUDIO) return 'Audio';
      if (cat === MEDIA_CATEGORIES.DOCUMENT) return 'Documents';
      if (cat === MEDIA_CATEGORIES.ARCHIVE) return 'Archives';
      return 'Other Files';
    }
    if (groupBy === 'status') {
      if (file.status === 'recovered_fat32') return 'FAT32 Deleted Entries';
      if (file.status === 'recovered_carved') return 'Carved Files';
      if (file.status === 'trash_fragment') return 'Trash & Fragment Files';
      if (file.status === 'snapshot_deleted') return 'Deleted (Recovered from Snapshot)';
      return 'Active on SD Card';
    }
    return 'All';
  };

  const groupedFiles = (() => {
    if (groupBy === 'none') return null;
    const map = {};
    for (const f of filteredFiles) {
      const key = getGroupLabel(f);
      if (!map[key]) map[key] = [];
      map[key].push(f);
    }
    return map;
  })();

  const handleHeaderClick = (field) => {
    if (sortBy === field) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(field);
      setSortOrder('asc');
    }
  };

  const progressPct =
    scanProgress.totalBytes > 0
      ? Math.min(100, Math.round((scanProgress.scannedBytes / scanProgress.totalBytes) * 100))
      : 0;

  return (
    <div className="sd-recovery-container">
      {/* Hidden File Inputs */}
      <input
        ref={imageInputRef}
        type="file"
        accept=".img,.dd,.raw,.bin,.iso,.dmg,.vhd,*"
        style={{ display: 'none' }}
        onChange={handleImageFileSelected}
      />
      <input
        ref={folderInputRef}
        type="file"
        webkitdirectory=""
        directory=""
        multiple
        style={{ display: 'none' }}
        onChange={handleFallbackFolderInput}
      />

      {/* Connected Physical SD Card Quick-Scan Banner */}
      {serverAvailable && localDrives.length > 0 && (
        <div
          className="glass-panel"
          style={{
            padding: '18px 22px',
            marginBottom: '20px',
            borderLeft: '4px solid var(--success-color)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '16px',
            background: 'rgba(16, 185, 129, 0.08)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', minWidth: 0 }}>
            <div className="sd-source-icon" style={{ background: 'rgba(16, 185, 129, 0.18)', flexShrink: 0 }}>
              <HardDrive size={26} color="var(--success-color)" />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '16px', color: 'var(--text-primary)' }}>
                SD Card Ready: {localDrives[0].mount} {localDrives[0].label ? `(${localDrives[0].label})` : ''}
              </h3>
              <p style={{ margin: '4px 0 0', fontSize: '13px', color: 'var(--text-secondary)' }}>
                {localDrives[0].fileSystem || 'Removable'} • {formatBytes(localDrives[0].size)} — Scan raw SD card memory to find &amp; preview permanently deleted Canon <code>.CR2</code>, <code>.JPG</code>, videos &amp; more.
              </p>
            </div>
          </div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            {localDrives.map((d) => (
              <button
                key={d.mount}
                className="btn btn-success"
                onClick={() => handleScanLocalDrive(d)}
                disabled={scanning}
                style={{ padding: '12px 20px', fontSize: '14px' }}
              >
                <FileSearch size={18} />
                Scan {d.mount} Deleted Photos &amp; Files
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Action Hero / Scan Sources */}
      <div className="sd-sources-grid">
        <div className="glass-panel sd-source-card">
          <div className="sd-source-icon">
            <FolderSearch size={26} color="var(--accent-color)" />
          </div>
          <h4>1. Scan SD Card / Folder</h4>
          <p>
            Select your mounted SD card (e.g., <code>DCIM</code> or drive root). Automatically inspects hidden trash,{' '}
            <code>FOUND.000/*.CHK</code>, <code>LOST.DIR</code>, and <code>.thumbdata</code> fragments for deleted photos &amp; files.
          </p>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: 'auto' }}>
            <button className="btn" onClick={handleScanDirectory} disabled={scanning} style={{ flex: 1 }}>
              <FolderSearch size={16} />
              Select SD Card Folder
            </button>
            {activeCardFiles.length > 0 && (
              <button
                className="btn btn-success"
                onClick={handleSnapshotToIndexedDB}
                disabled={scanning}
                title="Back up active SD card files locally so future deletions are recoverable"
              >
                <ShieldCheck size={16} />
                Snapshot
              </button>
            )}
          </div>
        </div>

        <div className="glass-panel sd-source-card">
          <div className="sd-source-icon" style={{ background: 'rgba(16, 185, 129, 0.12)' }}>
            <FileSearch size={26} color="var(--success-color)" />
          </div>
          <h4>2. Deep Scan Raw SD Image</h4>
          <p>
            Carve permanently deleted photos (JPG, PNG, WEBP, GIF, BMP), videos (MP4, MOV, AVI), audio, PDFs, &amp; ZIP/Office files from raw{' '}
            <code>.img</code>, <code>.dd</code>, or <code>.raw</code> SD dumps + FAT32 deleted entries.
          </p>
          <button
            className="btn btn-success"
            onClick={() => imageInputRef.current?.click()}
            disabled={scanning}
            style={{ marginTop: 'auto', width: '100%' }}
          >
            <FileSearch size={16} />
            Deep Scan SD Image (.img / .dd / .raw)
          </button>
        </div>

        <div className="glass-panel sd-source-card">
          <div className="sd-source-icon" style={{ background: 'rgba(245, 158, 11, 0.12)' }}>
            <Server size={26} color="var(--warning-color)" />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
            <h4 style={{ margin: 0 }}>3. Physical SD Card Reader</h4>
            <button
              className="btn btn-xs"
              style={{ background: 'rgba(255,255,255,0.08)' }}
              onClick={fetchLocalDrives}
              disabled={loadingDrives || scanning}
              title="Refresh attached SD cards"
            >
              <RefreshCw size={12} className={loadingDrives ? 'spin' : ''} />
            </button>
          </div>
          {serverAvailable ? (
            localDrives.length > 0 ? (
              <div className="sd-drives-list">
                {localDrives.map((d) => (
                  <div key={d.mount} className="sd-drive-row">
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: '13px' }}>
                        {d.mount} {d.label ? `(${d.label})` : ''}
                      </div>
                      <div style={{ fontSize: '11px', color: 'var(--text-secondary)' }}>
                        {d.fileSystem || 'Removable'} • {formatBytes(d.size)}
                      </div>
                    </div>
                    <button
                      className="btn btn-success btn-xs"
                      onClick={() => handleScanLocalDrive(d)}
                      disabled={scanning}
                      title="Read raw SD card memory for deleted photos, CR2 RAW, videos & more"
                    >
                      Scan Memory
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p style={{ marginTop: '8px' }}>
                Local scanner connected, no removable SD cards detected right now. Insert an SD card and click Refresh.
              </p>
            )
          ) : (
            <p style={{ marginTop: '8px' }}>
              To read raw deleted memory directly from an inserted SD card, run <code>cd server &amp;&amp; npm start</code> and click Refresh.
            </p>
          )}
        </div>
      </div>

      {/* Stats Bar */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
          gap: '12px',
          marginBottom: '20px'
        }}
      >
        <div className="glass-panel" style={{ padding: '14px', textAlign: 'center' }}>
          <HardDrive size={18} color="var(--accent-color)" />
          <div style={{ fontSize: '22px', fontWeight: '700', marginTop: '4px' }}>{recoverableFiles.length}</div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Recoverable / Trash</div>
        </div>
        <div className="glass-panel" style={{ padding: '14px', textAlign: 'center' }}>
          <Image size={18} color="var(--success-color)" />
          <div style={{ fontSize: '22px', fontWeight: '700', marginTop: '4px' }}>{photoCount}</div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Photos Found</div>
        </div>
        <div className="glass-panel" style={{ padding: '14px', textAlign: 'center' }}>
          <FileVideo size={18} color="var(--warning-color)" />
          <div style={{ fontSize: '22px', fontWeight: '700', marginTop: '4px' }}>{videoCount}</div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Videos Found</div>
        </div>
        <div className="glass-panel" style={{ padding: '14px', textAlign: 'center' }}>
          <Layers size={18} color="var(--text-secondary)" />
          <div style={{ fontSize: '22px', fontWeight: '700', marginTop: '4px' }}>{otherCount}</div>
          <div style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Audio, Docs &amp; More</div>
        </div>
      </div>

      {/* Scan Progress / Status */}
      {(scanning || scanStatus) && (
        <div
          className="glass-panel"
          style={{
            padding: '14px 20px',
            marginBottom: '20px',
            borderLeft: '4px solid var(--accent-color)'
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            {scanning && <div className="loader" style={{ margin: 0, width: '16px', height: '16px', borderWidth: '2px' }} />}
            <span style={{ fontSize: '14px', color: 'var(--text-primary)', flex: 1 }}>{scanStatus}</span>
            {scanProgress.totalBytes > 0 && (
              <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                {formatBytes(scanProgress.scannedBytes)} / {formatBytes(scanProgress.totalBytes)} ({progressPct}%) • {scanProgress.foundCount} carved
              </span>
            )}
            {scanning && (
              <button className="btn btn-danger btn-xs" onClick={cancelScan}>
                Cancel
              </button>
            )}
          </div>
          {scanProgress.totalBytes > 0 && scanning && (
            <div className="sd-progress-track">
              <div className="sd-progress-fill" style={{ width: `${progressPct}%` }} />
            </div>
          )}
        </div>
      )}

      {/* Error */}
      {error && (
        <div
          className="glass-panel"
          style={{
            padding: '14px 20px',
            marginBottom: '20px',
            borderLeft: '4px solid var(--danger-color)',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            color: '#fca5a5'
          }}
        >
          <AlertCircle size={18} />
          <span style={{ flex: 1, fontSize: '14px' }}>{error}</span>
          <button className="btn btn-xs" style={{ background: 'transparent' }} onClick={() => setError(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {/* Batch Restore & Filter Controls */}
      {files.length > 0 && (
        <>
          {/* Category + Status Tabs + Batch Actions */}
          <div className="sd-toolbar glass-panel">
            <div className="sd-filter-pills">
              {[
                { key: 'all', label: 'All Types', icon: Layers },
                { key: 'photo', label: 'Photos', icon: Image },
                { key: 'video', label: 'Videos', icon: FileVideo },
                { key: 'audio', label: 'Audio', icon: FileAudio },
                { key: 'docs', label: 'Docs & More', icon: FileText }
              ].map((tab) => {
                const Icon = tab.icon;
                const active = categoryFilter === tab.key;
                return (
                  <button
                    key={tab.key}
                    className={`btn btn-xs ${active ? '' : 'btn-muted'}`}
                    style={
                      active
                        ? { background: 'var(--accent-color)', color: '#fff' }
                        : { background: 'rgba(255,255,255,0.05)', color: 'var(--text-secondary)' }
                    }
                    onClick={() => setCategoryFilter(tab.key)}
                  >
                    <Icon size={13} />
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="sd-batch-actions">
              <button
                className="btn btn-xs"
                style={{ background: 'rgba(255,255,255,0.07)' }}
                onClick={toggleSelectAll}
              >
                {allFilteredSelected ? <CheckSquare size={14} color="var(--accent-color)" /> : <Square size={14} />}
                {selectedFilesList.length > 0 ? `${selectedFilesList.length} Selected` : 'Select All'}
              </button>

              {window.showDirectoryPicker && (
                <button
                  className="btn btn-success btn-xs"
                  onClick={() => handleSaveToFolder(actionTargetFiles)}
                  disabled={scanning || actionTargetFiles.length === 0}
                  title="Restore files directly into a chosen folder or drive"
                >
                  <FolderOutput size={14} />
                  Restore to Folder ({actionTargetFiles.length})
                </button>
              )}

              <button
                className="btn btn-xs"
                onClick={() => handleDownloadZip(actionTargetFiles)}
                disabled={scanning || actionTargetFiles.length === 0}
                title="Download recovered files as a ZIP archive"
              >
                <Archive size={14} />
                Download ZIP ({actionTargetFiles.length})
              </button>

              <button
                className="btn btn-danger btn-xs"
                onClick={handleClearResults}
                disabled={scanning}
                title="Clear current scan results"
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>

          {/* Search, Status Filter, Sort, Group, Layout */}
          <div
            className="controls-bar glass-panel"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '12px',
              padding: '14px 16px',
              marginBottom: '20px',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}
          >
            <div style={{ flex: '1', minWidth: '180px' }}>
              <input
                type="text"
                placeholder="Search recovered photos, videos, docs..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                style={{
                  width: '100%',
                  padding: '9px 14px',
                  borderRadius: '8px',
                  border: '1px solid var(--surface-border)',
                  background: 'rgba(0,0,0,0.2)',
                  color: 'var(--text-primary)',
                  fontSize: '14px',
                  outline: 'none'
                }}
              />
            </div>

            <div className="arrangement-options" style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Show:</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="select-control"
                  style={{
                    background: 'var(--surface-color)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--surface-border)',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '13px',
                    outline: 'none',
                    cursor: 'pointer'
                  }}
                >
                  <option value="recoverable">Recoverable &amp; Trash ({recoverableFiles.length})</option>
                  <option value="all">All Files ({files.length})</option>
                  <option value="active">Active on Card ({activeCardFiles.length})</option>
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Group:</span>
                <select
                  value={groupBy}
                  onChange={(e) => setGroupBy(e.target.value)}
                  className="select-control"
                  style={{
                    background: 'var(--surface-color)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--surface-border)',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '13px',
                    outline: 'none',
                    cursor: 'pointer'
                  }}
                >
                  <option value="none">None</option>
                  <option value="category">Media Type</option>
                  <option value="status">Recovery Source</option>
                </select>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>Sort:</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value)}
                  className="select-control"
                  style={{
                    background: 'var(--surface-color)',
                    color: 'var(--text-primary)',
                    border: '1px solid var(--surface-border)',
                    borderRadius: '6px',
                    padding: '6px 10px',
                    fontSize: '13px',
                    outline: 'none',
                    cursor: 'pointer'
                  }}
                >
                  <option value="modifiedTime">Date</option>
                  <option value="name">Name</option>
                  <option value="size">Size</option>
                  <option value="mimeType">Type</option>
                </select>
              </div>

              <button
                className="btn btn-xs"
                onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
                style={{
                  background: 'var(--surface-color)',
                  border: '1px solid var(--surface-border)'
                }}
              >
                {sortOrder === 'asc' ? 'Asc' : 'Desc'}
              </button>

              <div
                className="layout-toggle-buttons"
                style={{
                  display: 'flex',
                  background: 'rgba(0,0,0,0.2)',
                  borderRadius: '8px',
                  padding: '3px',
                  border: '1px solid var(--surface-border)'
                }}
              >
                <button
                  onClick={() => setLayoutView('grid')}
                  className={`layout-btn ${layoutView === 'grid' ? 'active' : ''}`}
                  style={{
                    background: layoutView === 'grid' ? 'var(--accent-color)' : 'transparent',
                    border: 'none',
                    color: layoutView === 'grid' ? '#fff' : 'var(--text-secondary)',
                    padding: '5px 8px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    display: 'flex'
                  }}
                  title="Grid view"
                >
                  <LayoutGrid size={15} />
                </button>
                <button
                  onClick={() => setLayoutView('list')}
                  className={`layout-btn ${layoutView === 'list' ? 'active' : ''}`}
                  style={{
                    background: layoutView === 'list' ? 'var(--accent-color)' : 'transparent',
                    border: 'none',
                    color: layoutView === 'list' ? '#fff' : 'var(--text-secondary)',
                    padding: '5px 8px',
                    borderRadius: '6px',
                    cursor: 'pointer',
                    display: 'flex'
                  }}
                  title="List view"
                >
                  <List size={15} />
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Results View */}
      {files.length === 0 ? (
        <div className="empty-state glass-panel">
          <HardDrive size={48} />
          <h3>Ready to Recover SD Card Files</h3>
          <p style={{ maxWidth: '520px', margin: '8px auto 0', lineHeight: 1.6 }}>
            {serverAvailable && localDrives.length > 0
              ? `Click "Scan ${localDrives[0].mount} Deleted Photos & Files" above to read raw SD memory and recover deleted .CR2, .JPG, video, and document files.`
              : 'Choose Select SD Card Folder or Deep Scan SD Image (.img/.dd/.raw) to recover deleted photos, videos, audio, and documents.'}
          </p>
          {serverAvailable && localDrives.length > 0 && (
            <button
              className="btn btn-success"
              style={{ marginTop: '16px' }}
              onClick={() => handleScanLocalDrive(localDrives[0])}
              disabled={scanning}
            >
              <FileSearch size={18} />
              Scan {localDrives[0].mount} Deleted Photos Now
            </button>
          )}
        </div>
      ) : filteredFiles.length === 0 ? (
        <div className="empty-state glass-panel">
          <HardDrive size={44} />
          <h3>No Deleted Files Found in This View</h3>
          <p style={{ marginTop: '8px', maxWidth: '540px', marginLeft: 'auto', marginRight: 'auto', lineHeight: 1.5 }}>
            {statusFilter === 'recoverable' && activeCardFiles.length > 0
              ? `Folder scan only sees the ${activeCardFiles.length} active files on the card. To find permanently deleted photos (.CR2 / .JPG) in unallocated memory, run a Raw Memory Scan.`
              : 'Try changing your search query or category filter.'}
          </p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap', marginTop: '16px' }}>
            {serverAvailable && localDrives.length > 0 && statusFilter === 'recoverable' && (
              <button
                className="btn btn-success"
                onClick={() => handleScanLocalDrive(localDrives[0])}
                disabled={scanning}
              >
                <FileSearch size={16} />
                Scan {localDrives[0].mount} Raw Memory for Deleted Photos
              </button>
            )}
            {statusFilter === 'recoverable' && activeCardFiles.length > 0 && (
              <button
                className="btn"
                onClick={() => setStatusFilter('all')}
              >
                Show All {files.length} Active Files
              </button>
            )}
          </div>
        </div>
      ) : layoutView === 'list' ? (
        <div className="files-table-container glass-panel" style={{ overflowX: 'auto' }}>
          <table className="files-table">
            <thead>
              <tr>
                <th style={{ width: '36px' }}>
                  <button type="button" className="sd-check-btn" onClick={toggleSelectAll}>
                    {allFilteredSelected ? <CheckSquare size={18} color="var(--accent-color)" /> : <Square size={18} />}
                  </button>
                </th>
                <th onClick={() => handleHeaderClick('name')} className="sortable-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                    Name {sortBy === 'name' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                  </div>
                </th>
                <th onClick={() => handleHeaderClick('mimeType')} className="sortable-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                    Type {sortBy === 'mimeType' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                  </div>
                </th>
                <th onClick={() => handleHeaderClick('size')} className="sortable-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                    Size {sortBy === 'size' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                  </div>
                </th>
                <th onClick={() => handleHeaderClick('modifiedTime')} className="sortable-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                    Date {sortBy === 'modifiedTime' && (sortOrder === 'asc' ? <ChevronUp size={14} /> : <ChevronDown size={14} />)}
                  </div>
                </th>
                <th>Source</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {!groupedFiles
                ? filteredFiles.map((file) => (
                    <SDFileItem
                      key={file.id}
                      file={file}
                      layoutView="list"
                      selected={selectedIds.has(file.id)}
                      onToggleSelect={toggleSelect}
                      onPreview={setPreviewFile}
                      onDownload={handleDownloadSingle}
                      onUploadToDrive={handleUploadToDrive}
                      canUploadToDrive={!!accessToken}
                    />
                  ))
                : Object.entries(groupedFiles).map(([groupKey, groupList]) => {
                    const isExpanded = expandedGroups[groupKey] !== false;
                    return (
                      <Fragment key={groupKey}>
                        <tr
                          className="group-header-row"
                          onClick={() => setExpandedGroups((p) => ({ ...p, [groupKey]: !isExpanded }))}
                          style={{ cursor: 'pointer' }}
                        >
                          <td colSpan={7}>
                            <div className="group-header-content" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 4px' }}>
                              {isExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                              <span style={{ fontWeight: 600 }}>{groupKey}</span>
                              <span className="badge badge-info">{groupList.length}</span>
                            </div>
                          </td>
                        </tr>
                        {isExpanded &&
                          groupList.map((file) => (
                            <SDFileItem
                              key={file.id}
                              file={file}
                              layoutView="list"
                              selected={selectedIds.has(file.id)}
                              onToggleSelect={toggleSelect}
                              onPreview={setPreviewFile}
                              onDownload={handleDownloadSingle}
                              onUploadToDrive={handleUploadToDrive}
                              canUploadToDrive={!!accessToken}
                            />
                          ))}
                      </Fragment>
                    );
                  })}
            </tbody>
          </table>
        </div>
      ) : !groupedFiles ? (
        <div className="files-grid">
          {filteredFiles.map((file) => (
            <SDFileItem
              key={file.id}
              file={file}
              layoutView="grid"
              selected={selectedIds.has(file.id)}
              onToggleSelect={toggleSelect}
              onPreview={setPreviewFile}
              onDownload={handleDownloadSingle}
              onUploadToDrive={handleUploadToDrive}
              canUploadToDrive={!!accessToken}
            />
          ))}
        </div>
      ) : (
        <div className="grouped-grid-container">
          {Object.entries(groupedFiles).map(([groupKey, groupList]) => {
            const isExpanded = expandedGroups[groupKey] !== false;
            return (
              <div key={groupKey} style={{ marginBottom: '24px' }}>
                <div
                  className="group-section-header glass-panel"
                  onClick={() => setExpandedGroups((p) => ({ ...p, [groupKey]: !isExpanded }))}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    padding: '12px 20px',
                    cursor: 'pointer',
                    borderRadius: '8px',
                    marginBottom: isExpanded ? '16px' : '0'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    {isExpanded ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                    <span style={{ fontWeight: 600, fontSize: '15px' }}>{groupKey}</span>
                  </div>
                  <span className="badge badge-info">{groupList.length} files</span>
                </div>
                {isExpanded && (
                  <div className="files-grid">
                    {groupList.map((file) => (
                      <SDFileItem
                        key={file.id}
                        file={file}
                        layoutView="grid"
                        selected={selectedIds.has(file.id)}
                        onToggleSelect={toggleSelect}
                        onPreview={setPreviewFile}
                        onDownload={handleDownloadSingle}
                        onUploadToDrive={handleUploadToDrive}
                        canUploadToDrive={!!accessToken}
                      />
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Preview Lightbox Modal */}
      {previewFile && (
        <div className="sd-modal-backdrop" onClick={() => setPreviewFile(null)}>
          <div className="sd-modal glass-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sd-modal-header">
              <div style={{ minWidth: 0 }}>
                <h3 style={{ margin: 0, fontSize: '16px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {previewFile.name}
                </h3>
                <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  {formatBytes(previewFile.size)} • {previewFile.sourcePath || previewFile.mimeType}
                </p>
              </div>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button className="btn btn-success btn-xs" onClick={() => handleDownloadSingle(previewFile)}>
                  <Download size={14} />
                  Restore
                </button>
                {previewFile.mimeType === 'image/x-canon-cr2' && previewUrl && (
                  <button
                    className="btn btn-xs"
                    style={{ background: 'rgba(255,255,255,0.12)' }}
                    onClick={async () => {
                      try {
                        const res = await fetch(previewUrl);
                        const blob = await res.blob();
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = previewFile.name.replace(/\.cr2$/i, '.jpg');
                        document.body.appendChild(a);
                        a.click();
                        a.parentNode.removeChild(a);
                        URL.revokeObjectURL(url);
                      } catch (err) {
                        alert(`JPG download failed: ${err.message}`);
                      }
                    }}
                    title="Download embedded full-resolution JPEG preview"
                  >
                    <Download size={14} />
                    Save JPG
                  </button>
                )}
                {accessToken && (
                  <button className="btn btn-xs" onClick={() => handleUploadToDrive(previewFile)}>
                    <UploadCloud size={14} />
                    Save to Drive
                  </button>
                )}
                <button
                  className="btn btn-xs"
                  style={{ background: 'rgba(255,255,255,0.1)' }}
                  onClick={() => setPreviewFile(null)}
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            <div className="sd-modal-body">
              {previewUrl && (previewFile.category === MEDIA_CATEGORIES.PHOTO || (previewFile.mimeType || '').startsWith('image/')) && (
                <img src={previewUrl} alt={previewFile.name} className="sd-modal-media" />
              )}
              {previewUrl && (previewFile.category === MEDIA_CATEGORIES.VIDEO || (previewFile.mimeType || '').startsWith('video/')) && (
                <video src={previewUrl} controls autoPlay className="sd-modal-media" />
              )}
              {previewUrl && (previewFile.category === MEDIA_CATEGORIES.AUDIO || (previewFile.mimeType || '').startsWith('audio/')) && (
                <div style={{ padding: '40px 20px', width: '100%', textAlign: 'center' }}>
                  <FileAudio size={48} color="var(--accent-color)" style={{ marginBottom: '16px' }} />
                  <audio src={previewUrl} controls autoPlay style={{ width: '100%', maxWidth: '480px' }} />
                </div>
              )}
              {previewUrl && previewFile.mimeType === 'application/pdf' && (
                <iframe src={previewUrl} title={previewFile.name} className="sd-modal-pdf" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default SDCardRecovery;
