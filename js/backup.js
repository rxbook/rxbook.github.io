/* Backup safety:
   1) tracks the last backup time and reminds the owner to back up,
   2) optional Google Drive auto-backup (reuses the same Google Client ID as the
      Drive bills feature; the backup file lives in the owner's own Drive).
   The app always works offline — Drive is only an extra safety net that uploads
   whenever the phone happens to be online. */
'use strict';
(function () {
  const BACKUP_NAME = 'RxBook-backup.json';
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  let _tok = '', _tokExp = 0, _gis = null;

  const now = () => new Date().toISOString();
  const daysSince = iso => { if (!iso) return Infinity; const d = (Date.now() - Date.parse(iso)) / 86400000; return isFinite(d) ? d : Infinity; };
  const hasData = () => !!(DB.D.purchases.length || DB.D.sales.length || DB.D.saleItems.length || DB.D.parties.length);

  function markLocal() { return DB.setSetting('lastBackupAt', now()); }
  function markDrive() { DB.setSetting('lastBackupAt', now()); return DB.setSetting('lastDriveBackupAt', now()); }

  /* ---- local file backup (also updates the reminder clock) ---- */
  async function localDownload() {
    const blob = new Blob([JSON.stringify(await DB.exportBackup())], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'rxbook-backup-' + DB.todayISO() + '.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    await markLocal();
  }

  /* ---- Google Drive ---- */
  function loadGis() {
    if (window.google && google.accounts && google.accounts.oauth2) return Promise.resolve();
    if (_gis) return _gis;
    return _gis = new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client';
      s.onload = res; s.onerror = () => rej(new Error('Could not load Google sign-in — check your internet.'));
      document.head.appendChild(s);
    });
  }
  async function token(interactive) {
    if (_tok && Date.now() < _tokExp) return _tok;
    await loadGis();
    const cid = DB.getSetting('driveClientId', '');
    if (!cid) throw new Error('First add your Google Client ID in Settings → Google Drive, then connect Drive backup.');
    return new Promise((res, rej) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: cid, scope: SCOPE,
        callback: r => { if (r.error) return rej(new Error('Google sign-in: ' + r.error)); _tok = r.access_token; _tokExp = Date.now() + (r.expires_in - 60) * 1000; res(_tok); },
      });
      tc.requestAccessToken(interactive ? {} : { prompt: 'none' });
    });
  }
  async function driveUpload(interactive) {
    const t = await token(interactive);
    const data = JSON.stringify(await DB.exportBackup());
    let fileId = DB.getSetting('driveBackupFileId', '');
    if (fileId) {
      const r = await fetch('https://www.googleapis.com/upload/drive/v3/files/' + fileId + '?uploadType=media',
        { method: 'PATCH', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: data });
      if (r.ok) { await markDrive(); return; }
      if (r.status !== 404) throw new Error('Drive upload failed (' + r.status + ')');
      fileId = '';   // file was deleted in Drive — make a new one
    }
    const boundary = 'rxbk' + Date.now();
    const meta = { name: BACKUP_NAME, mimeType: 'application/json' };
    const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta)
      + '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n' + data + '\r\n--' + boundary + '--';
    const r2 = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
      { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
    if (!r2.ok) throw new Error('Drive upload failed (' + r2.status + ')');
    const j = await r2.json(); await DB.setSetting('driveBackupFileId', j.id); await markDrive();
  }
  async function driveFetchBackup() {
    const t = await token(true);
    let fileId = DB.getSetting('driveBackupFileId', '');
    if (!fileId) {
      const q = encodeURIComponent("name='" + BACKUP_NAME + "' and trashed=false");
      const r = await fetch('https://www.googleapis.com/drive/v3/files?orderBy=modifiedTime desc&fields=files(id)&q=' + q, { headers: { Authorization: 'Bearer ' + t } });
      if (!r.ok) throw new Error('Drive search failed (' + r.status + ')');
      const j = await r.json(); if (!j.files || !j.files.length) throw new Error('No RxBook backup was found in this Google account.');
      fileId = j.files[0].id; await DB.setSetting('driveBackupFileId', fileId);
    }
    const r2 = await fetch('https://www.googleapis.com/drive/v3/files/' + fileId + '?alt=media', { headers: { Authorization: 'Bearer ' + t } });
    if (!r2.ok) throw new Error('Could not download the backup (' + r2.status + ')');
    return r2.json();
  }
  async function connect() {           // interactive: grant permission + first upload + turn on
    await driveUpload(true);
    await DB.setSetting('driveBackupOn', true);
  }
  async function turnOff() { await DB.setSetting('driveBackupOn', false); _tok = ''; _tokExp = 0; }

  /* run at startup: if Drive backup is on and we're online, quietly refresh it */
  async function autoMaybe() {
    if (DB.getSetting('driveBackupOn', false) !== true) return;
    if (!navigator.onLine) return;
    if (daysSince(DB.getSetting('lastDriveBackupAt', '')) < 0.25) return;   // at most ~ every 6 hours
    try { await driveUpload(false); } catch (e) { /* silent — a manual backup still works, and it retries next open */ }
  }

  function status() {
    return {
      hasData: hasData(),
      lastBackupDays: daysSince(DB.getSetting('lastBackupAt', '')),
      driveOn: DB.getSetting('driveBackupOn', false) === true,
      lastDriveDays: daysSince(DB.getSetting('lastDriveBackupAt', '')),
      hasClientId: !!DB.getSetting('driveClientId', ''),
    };
  }
  /* reminder is due when there is data and no backup for over 7 days
     (unless Drive backup is on and fresh within 2 days) */
  function dueForReminder() {
    const s = status();
    if (!s.hasData) return false;
    if (s.driveOn && s.lastDriveDays < 2) return false;
    return s.lastBackupDays > 7;
  }
  function naggedToday() { return DB.getSetting('lastBackupNag', '') === DB.todayISO(); }
  function markNagged() { return DB.setSetting('lastBackupNag', DB.todayISO()); }

  window.Backup = { localDownload, connect, turnOff, driveUpload, driveFetchBackup, autoMaybe, status, dueForReminder, naggedToday, markNagged, markLocal };
})();
