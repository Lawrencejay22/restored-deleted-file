import { LogIn, HelpCircle, Shield, RefreshCw, Trash2, HardDrive } from 'lucide-react';

function Login({ onLogin, onOpenSDCard }) {
  return (
    <div className="login-container" style={{ display: 'flex', flexDirection: 'column', gap: '24px', alignItems: 'center' }}>
      <div className="glass-panel login-card" style={{ maxWidth: '520px', width: '100%' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '12px', marginBottom: '8px', flexWrap: 'wrap' }}>
          <Trash2 size={32} color="var(--accent-color)" />
          <h1 style={{ fontSize: '26px', margin: 0 }}>Drive &amp; SD Card Recovery</h1>
        </div>
        <p style={{ margin: '16px 0 24px', lineHeight: '1.6' }}>
          Recover trashed &amp; permanently deleted Google Drive files, or scan an SD card to restore deleted photos, videos, audio, and documents.
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <button className="btn" onClick={onLogin} style={{ width: '100%', justifyContent: 'center', padding: '14px', fontSize: '16px' }}>
            <LogIn size={20} />
            Sign In with Google Drive
          </button>

          {onOpenSDCard && (
            <button
              className="btn btn-success"
              onClick={onOpenSDCard}
              style={{ width: '100%', justifyContent: 'center', padding: '14px', fontSize: '15px' }}
            >
              <HardDrive size={20} />
              SD Card Recovery (Photos, Videos &amp; More)
            </button>
          )}
        </div>

        <p style={{ marginTop: '16px', fontSize: '12px', color: 'var(--text-secondary)', textAlign: 'center' }}>
          SD Card Recovery works directly in your browser without signing in. Sign in with Google if you also want to save recovered files to Drive.
        </p>
      </div>

      <div className="glass-panel" style={{ maxWidth: '520px', width: '100%', padding: '24px', animation: 'fadeIn 0.5s ease-out' }}>
        <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', color: 'var(--accent-color)' }}>
          <HelpCircle size={20} />
          How Recovery Works
        </h3>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', fontSize: '14px', lineHeight: '1.6', color: 'var(--text-secondary)' }}>
          <div style={{ display: 'flex', gap: '12px' }}>
            <div style={{ color: 'var(--accent-color)', flexShrink: 0 }}><RefreshCw size={18} /></div>
            <div>
              <strong style={{ color: 'var(--text-primary)' }}>1. Google Drive Sync:</strong> Log in and let the app run a background sync. This securely caches your Drive files (under 25MB) inside your browser&apos;s private database (IndexedDB).
            </div>
          </div>

          <div style={{ display: 'flex', gap: '12px' }}>
            <div style={{ color: 'var(--success-color)', flexShrink: 0 }}><HardDrive size={18} /></div>
            <div>
              <strong style={{ color: 'var(--text-primary)' }}>2. SD Card Recovery:</strong> Scan your SD card folders (including Trash, <code>FOUND.000/*.CHK</code>, <code>LOST.DIR</code>, &amp; <code>.thumbdata</code>), snapshot your card, or deep-carve raw <code>.img/.dd/.raw</code> images for deleted photos, videos, audio, and documents.
            </div>
          </div>

          <div style={{ display: 'flex', gap: '12px' }}>
            <div style={{ color: 'var(--warning-color)', flexShrink: 0 }}><Shield size={18} /></div>
            <div>
              <strong style={{ color: 'var(--text-primary)' }}>3. One-Click Restore:</strong> Preview recovered photos &amp; videos, restore them back to a folder, export as ZIP, or upload straight to Google Drive.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default Login;
