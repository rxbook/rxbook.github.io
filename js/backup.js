/* Backup safety:
   1) tracks the last backup time and reminds the owner to back up,
   2) optional Google Drive auto-backup (reuses the same Google Client ID as the
      Drive bills feature; the backup file lives in the owner's own Drive).
   The app always works offline — Drive is only an extra safety net that uploads
   whenever the phone happens to be online. */
'use strict';
(function () {
  const PREFIX = 'RxBook-backup';                 // every backup file name starts with this
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  // Baked-in default Google Client ID: once a real ID (ending .apps.googleusercontent.com)
  // is placed here, Drive backup works on EVERY device with no per-device setup. Leave ''
  // to fall back to the Client ID the owner types in Settings → Google Drive.
  const DEFAULT_CLIENT_ID = '235085984977-r3iphnt5plh6jmia780svafgbfn3s74v.apps.googleusercontent.com';
  const clientId = () => DB.getSetting('driveClientId', '') || DEFAULT_CLIENT_ID;
  let _tok = '', _tokExp = 0, _gis = null;

  const now = () => new Date().toISOString();
  const year = () => new Date().getFullYear();
  const nameFor = y => PREFIX + '-' + y + '.json';    // one file per calendar year, e.g. RxBook-backup-2026.json
  const daysSince = iso => { if (!iso) return Infinity; const d = (Date.now() - Date.parse(iso)) / 86400000; return isFinite(d) ? d : Infinity; };
  const hasData = () => !!(DB.D.purchases.length || DB.D.sales.length || DB.D.saleItems.length || DB.D.parties.length);

  function markLocal() { return DB.setSetting('lastBackupAt', now()); }
  function markDrive() { DB.setSetting('lastBackupAt', now()); return DB.setSetting('lastDriveBackupAt', now()); }

  /* A full snapshot of ALL data, with bills ordered by date (so the file reads cleanly). */
  async function backupData() {
    const obj = await DB.exportBackup();
    const by = (f) => (a, b) => String(a[f] || '').localeCompare(String(b[f] || ''));
    if (Array.isArray(obj.sales)) obj.sales.sort(by('date'));
    if (Array.isArray(obj.saleItems)) obj.saleItems.sort(by('date'));
    if (Array.isArray(obj.purchases)) obj.purchases.sort(by('billDate'));
    return obj;
  }

  /* ---- local file backup (also updates the reminder clock) ---- */
  async function localDownload() {
    const blob = new Blob([JSON.stringify(await backupData())], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = nameFor(year()); a.click();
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
    const cid = clientId();
    if (!cid) throw new Error('First add your Google Client ID in Settings → Google Drive, then connect Drive backup.');
    return new Promise((res, rej) => {
      const tc = google.accounts.oauth2.initTokenClient({
        client_id: cid, scope: SCOPE,
        callback: r => { if (r.error) return rej(new Error('Google sign-in: ' + r.error)); _tok = r.access_token; _tokExp = Date.now() + (r.expires_in - 60) * 1000; res(_tok); },
      });
      tc.requestAccessToken(interactive ? {} : { prompt: 'none' });
    });
  }
  function multipartBody(meta, data) {
    const boundary = 'rxbk' + Date.now();
    const body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta)
      + '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n' + data + '\r\n--' + boundary + '--';
    return { body, ct: 'multipart/related; boundary=' + boundary };
  }
  async function driveUpload(interactive) {
    const t = await token(interactive);
    const data = JSON.stringify(await backupData());
    const y = year(), key = 'driveFileId_' + y;
    let fileId = DB.getSetting(key, '');

    // One-time: adopt the old single "RxBook-backup.json" as this year's file (rename it) so there's no duplicate.
    if (!fileId) {
      const legacy = DB.getSetting('driveBackupFileId', '');
      if (legacy && DB.getSetting('driveLegacyAdopted', '') !== 'y') {
        const mp = multipartBody({ name: nameFor(y) }, data);
        const r0 = await fetch('https://www.googleapis.com/upload/drive/v3/files/' + legacy + '?uploadType=multipart&fields=id',
          { method: 'PATCH', headers: { Authorization: 'Bearer ' + t, 'Content-Type': mp.ct }, body: mp.body });
        await DB.setSetting('driveLegacyAdopted', 'y');
        if (r0.ok) { await DB.setSetting(key, legacy); await markDrive(); return; }
        // legacy file gone — fall through and create this year's file fresh
      }
    }

    if (fileId) {   // update this year's existing file (content only)
      const r = await fetch('https://www.googleapis.com/upload/drive/v3/files/' + fileId + '?uploadType=media',
        { method: 'PATCH', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: data });
      if (r.ok) { await markDrive(); return; }
      if (r.status !== 404) throw new Error('Drive upload failed (' + r.status + ')');
      await DB.setSetting(key, '');   // file was deleted in Drive — make a new one
    }

    // create this year's file
    const mp = multipartBody({ name: nameFor(y), mimeType: 'application/json' }, data);
    const r2 = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
      { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': mp.ct }, body: mp.body });
    if (!r2.ok) throw new Error('Drive upload failed (' + r2.status + ')');
    const j = await r2.json(); await DB.setSetting(key, j.id); await markDrive();
  }
  /* Restore = the FRESHEST backup in this Google account (whatever year), so one click
     brings back everything up to the last backup — exactly what you need after losing a phone. */
  async function driveFetchBackup() {
    const t = await token(true);
    const q = encodeURIComponent("name contains '" + PREFIX + "' and trashed=false");
    const r = await fetch('https://www.googleapis.com/drive/v3/files?orderBy=modifiedTime desc&fields=files(id,name,modifiedTime)&q=' + q, { headers: { Authorization: 'Bearer ' + t } });
    if (!r.ok) throw new Error('Drive search failed (' + r.status + ')');
    const j = await r.json(); if (!j.files || !j.files.length) throw new Error('No RxBook backup was found in this Google account.');
    const r2 = await fetch('https://www.googleapis.com/drive/v3/files/' + j.files[0].id + '?alt=media', { headers: { Authorization: 'Bearer ' + t } });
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
      hasClientId: !!clientId(),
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
