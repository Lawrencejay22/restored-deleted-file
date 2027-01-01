import { useEffect, useState } from 'react';
import {
  File,
  Download,
  Eye,
  UploadCloud,
  Image,
  FileVideo,
  FileAudio,
  FileText,
  Archive,
  CheckSquare,
  Square
} from 'lucide-react';
import { MEDIA_CATEGORIES, getMediaCategory } from '../services/sdCarver';

function formatSize(bytes) {
  if (bytes === undefined || bytes === null) return 'Unknown size';
  const numBytes = parseInt(bytes, 10);
  if (isNaN(numBytes) || numBytes === 0) return '0 Bytes';
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(numBytes) / Math.log(1024));
  return Math.round((numBytes / Math.pow(1024, i)) * 100) / 100 + ' ' + sizes[i];
}

function formatDate(dateString) {
  if (!dateString) return 'Unknown date';
  const date = new Date(dateString);
  if (isNaN(date.getTime())) return 'Unknown date';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function getStatusBadge(file) {
  switch (file.status) {
    case 'recovered_fat32':
      return <span className="badge badge-warning">FAT32 Deleted</span>;
    case 'recovered_carved':
      return <span className="badge badge-warning">Carved Recovery</span>;
    case 'trash_fragment':
      return <span className="badge badge-info">Trash / Fragment</span>;
    case 'snapshot_deleted':
      return <span className="badge badge-danger">Deleted (Snapshot)</span>;
    default:
      return <span className="badge badge-info">On SD Card</span>;
  }
}

function getCategoryIcon(category, size = 32) {
  if (category === MEDIA_CATEGORIES.PHOTO) return <Image size={size} />;
  if (category === MEDIA_CATEGORIES.VIDEO) return <FileVideo size={size} />;
  if (category === MEDIA_CATEGORIES.AUDIO) return <FileAudio size={size} />;
  if (category === MEDIA_CATEGORIES.ARCHIVE) return <Archive size={size} />;
  if (category === MEDIA_CATEGORIES.DOCUMENT) return <FileText size={size} />;
  return <File size={size} />;
}

function SDFileItem({
  file,
  layoutView,
  selected,
  onToggleSelect,
  onPreview,
  onDownload,
  onUploadToDrive,
  canUploadToDrive
}) {
  const [thumbUrl, setThumbUrl] = useState(null);
  const category = file.category || getMediaCategory(file.mimeType, file.name);
  const isImage = category === MEDIA_CATEGORIES.PHOTO && (file.mimeType || '').startsWith('image/');
  const isBrowserRenderableImage =
    isImage && !['image/x-canon-cr2', 'image/x-nikon-nef', 'image/x-sony-arw', 'image/x-adobe-dng', 'image/heic', 'image/heif'].includes((file.mimeType || '').toLowerCase());

  useEffect(() => {
    if (file.previewUrl) {
      setThumbUrl(file.previewUrl);
      return;
    }
    if (file.serverUrl && isBrowserRenderableImage) {
      setThumbUrl(file.serverUrl);
      return;
    }
    const blobToPreview = file.previewBlob || (isBrowserRenderableImage ? file.blob : null);
    if (!blobToPreview) {
      setThumbUrl(null);
      return;
    }
    const url = URL.createObjectURL(blobToPreview);
    setThumbUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [file.blob, file.previewBlob, file.previewUrl, file.serverUrl, isBrowserRenderableImage]);

  const canPreview =
    !!thumbUrl ||
    !!file.hasPreview ||
    isBrowserRenderableImage ||
    category === MEDIA_CATEGORIES.VIDEO ||
    category === MEDIA_CATEGORIES.AUDIO ||
    file.mimeType === 'application/pdf';

  if (layoutView === 'list') {
    return (
      <tr className={`file-row ${file.status !== 'active' ? 'sd-recovered-row' : ''}`}>
        <td style={{ width: '36px' }}>
          <button
            type="button"
            className="sd-check-btn"
            onClick={() => onToggleSelect(file.id)}
            title={selected ? 'Deselect file' : 'Select file'}
          >
            {selected ? <CheckSquare size={18} color="var(--accent-color)" /> : <Square size={18} />}
          </button>
        </td>
        <td className="file-name-cell" title={file.name}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            {thumbUrl ? (
              <img
                src={thumbUrl}
                alt={file.name}
                className="sd-thumb-inline"
                onClick={() => canPreview && onPreview(file)}
                onError={() => setThumbUrl(null)}
              />
            ) : (
              <span className="file-icon-inline" style={{ color: 'var(--accent-color)', display: 'flex' }}>
                {getCategoryIcon(category, 18)}
              </span>
            )}
            <div style={{ minWidth: 0 }}>
              <div className="file-name-text">{file.name}</div>
              {file.sourcePath && (
                <div style={{ fontSize: '11px', color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {file.sourcePath}
                </div>
              )}
            </div>
          </div>
        </td>
        <td style={{ textTransform: 'uppercase', fontSize: '12px' }}>
          {(file.name.split('.').pop() || category).toUpperCase()}
        </td>
        <td style={{ whiteSpace: 'nowrap' }}>{formatSize(file.size)}</td>
        <td style={{ whiteSpace: 'nowrap' }}>{formatDate(file.modifiedTime)}</td>
        <td>{getStatusBadge(file)}</td>
        <td>
          <div className="file-actions-inline" style={{ display: 'flex', gap: '6px', justifyContent: 'flex-end' }}>
            {canPreview && (
              <button
                className="btn btn-xs"
                style={{ background: 'rgba(255,255,255,0.08)' }}
                onClick={() => onPreview(file)}
                title="Preview file"
              >
                <Eye size={14} />
              </button>
            )}
            <button
              className="btn btn-success btn-xs"
              onClick={() => onDownload(file)}
              title="Download / Restore file to computer"
            >
              <Download size={14} />
              Restore
            </button>
            {canUploadToDrive && (
              <button
                className="btn btn-xs"
                onClick={() => onUploadToDrive(file)}
                title="Save recovered file to Google Drive"
              >
                <UploadCloud size={14} />
              </button>
            )}
          </div>
        </td>
      </tr>
    );
  }

  return (
    <div className={`file-card glass-panel sd-file-card ${selected ? 'sd-card-selected' : ''}`}>
      <div className="sd-card-top">
        <button
          type="button"
          className="sd-check-btn"
          onClick={() => onToggleSelect(file.id)}
          title={selected ? 'Deselect file' : 'Select file'}
        >
          {selected ? <CheckSquare size={18} color="var(--accent-color)" /> : <Square size={18} />}
        </button>
        {getStatusBadge(file)}
      </div>

      <div
        className={`sd-preview-box ${canPreview ? 'clickable' : ''}`}
        onClick={() => canPreview && onPreview(file)}
        title={canPreview ? 'Click to preview' : undefined}
      >
        {thumbUrl ? (
          <img
            src={thumbUrl}
            alt={file.name}
            className="sd-preview-img"
            loading="lazy"
            onError={() => setThumbUrl(null)}
          />
        ) : (
          <div className="sd-preview-icon">{getCategoryIcon(category, 40)}</div>
        )}
        {canPreview && (
          <div className="sd-preview-overlay">
            <Eye size={18} />
            <span>Preview</span>
          </div>
        )}
      </div>

      <div className="file-name" title={file.name} style={{ marginTop: '12px' }}>
        {file.name}
      </div>

      <div className="file-meta" style={{ marginBottom: '14px' }}>
        <p>Size: {formatSize(file.size)}</p>
        <p>Date: {formatDate(file.modifiedTime)}</p>
        {file.sourcePath && (
          <p title={file.sourcePath} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            Source: {file.sourcePath}
          </p>
        )}
      </div>

      <div className="file-actions" style={{ gap: '8px' }}>
        <button
          className="btn btn-success"
          onClick={() => onDownload(file)}
          title="Download / Restore file to computer"
        >
          <Download size={15} />
          Restore
        </button>
        {canUploadToDrive && (
          <button
            className="btn"
            onClick={() => onUploadToDrive(file)}
            title="Upload recovered file to Google Drive"
          >
            <UploadCloud size={15} />
            Drive
          </button>
        )}
      </div>
    </div>
  );
}

export default SDFileItem;
