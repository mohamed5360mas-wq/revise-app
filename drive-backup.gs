// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise ERP (v15.2) — Google Apps Script Drive Backup Template
// قالب خالٍ 100% من أي روابط أو توكنات أو إيميلات حقيقية
//
// خطوات الإعداد اليدوية على حساب Google الاحتياطي:
// 1. افتح https://script.google.com وأنشئ مشروعاً جديداً والصق هذا الكود.
// 2. افتح Project Settings → Script Properties وأضف:
//    - SECRET_TOKEN : رمز سري عشوائي طويل (نفس الرمز الذي تضعه داخل إعدادات التطبيق فقط).
//    - FOLDER_NAME  : اسم مجلد النسخ في Drive (اختياري — الافتراضي: Revise-ERP-Backups).
// 3. اضغط Deploy → New deployment → Web app:
//    - Execute as: Me
//    - Who has access: Anyone
// 4. انسخ رابط الـ Web App (/exec) والصقه داخل التطبيق في:
//    الإعدادات → 💾 النسخ التلقائي وExact Sync → إعدادات Google Drive (تُحفظ في settings/drive_backup للمؤسس فقط).
//    ممنوع حفظ الرابط أو التوكن داخل Git أو داخل ملفات المشروع.
// ============================================================

var MAX_BACKUPS_TO_KEEP = 30;
var DEFAULT_FOLDER_NAME = 'Revise-ERP-Backups';

function doGet() {
  return jsonResponse({ ok: true, service: 'revise-drive-backup', maxKeep: MAX_BACKUPS_TO_KEEP });
}

function doPost(e) {
  try {
    var props = PropertiesService.getScriptProperties();
    var expectedToken = String(props.getProperty('SECRET_TOKEN') || '').trim();
    var folderName = String(props.getProperty('FOLDER_NAME') || DEFAULT_FOLDER_NAME).trim() || DEFAULT_FOLDER_NAME;

    if (!expectedToken) {
      return jsonResponse({ ok: false, error: 'SECRET_TOKEN is not configured in Script Properties.' });
    }

    var rawBody = (e && e.postData && e.postData.contents) ? String(e.postData.contents) : '';
    if (!rawBody) {
      return jsonResponse({ ok: false, error: 'Empty request body.' });
    }

    var req = JSON.parse(rawBody);
    var providedToken = String(req.token || '').trim();
    if (!safeEqual(providedToken, expectedToken)) {
      return jsonResponse({ ok: false, error: 'Unauthorized: invalid token.' });
    }

    var action = String(req.action || 'backup');
    var folder = getOrCreateFolder(folderName);

    if (action === 'ping') {
      return jsonResponse({
        ok: true,
        action: 'ping',
        folderName: folder.getName(),
        fileCount: countBackupFiles(folder),
        checkedAt: new Date().toISOString()
      });
    }

    var backupObj = req.backup;
    if (!backupObj || typeof backupObj !== 'object') {
      return jsonResponse({ ok: false, error: 'Missing backup payload.' });
    }

    var stamp = Utilities.formatDate(new Date(), 'UTC', 'yyyy-MM-dd_HH-mm-ss');
    var safeName = String(req.fileName || ('revise-backup-' + stamp + '.json'))
      .replace(/[\\/:*?"<>|]+/g, '-')
      .slice(0, 120);
    if (!safeName.toLowerCase().endsWith('.json')) safeName += '.json';

    var jsonText = JSON.stringify(backupObj, null, 2);
    var file = folder.createFile(safeName, jsonText, 'application/json');
    var pruneInfo = pruneOldBackups(folder, MAX_BACKUPS_TO_KEEP);

    return jsonResponse({
      ok: true,
      action: 'backup',
      fileId: file.getId(),
      fileName: file.getName(),
      sizeBytes: file.getSize(),
      prunedCount: pruneInfo.prunedCount,
      totalKept: pruneInfo.keptCount,
      savedAt: new Date().toISOString()
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function getOrCreateFolder(name) {
  var it = DriveApp.getFoldersByName(name);
  if (it.hasNext()) return it.next();
  return DriveApp.createFolder(name);
}

function countBackupFiles(folder) {
  var count = 0;
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (!f.isTrashed() && String(f.getName()).toLowerCase().endsWith('.json')) count++;
  }
  return count;
}

function pruneOldBackups(folder, maxKeep) {
  var arr = [];
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (f.isTrashed()) continue;
    if (!String(f.getName()).toLowerCase().endsWith('.json')) continue;
    arr.push({ file: f, createdMs: f.getDateCreated().getTime() });
  }
  arr.sort(function (a, b) { return b.createdMs - a.createdMs; });

  var prunedCount = 0;
  for (var i = maxKeep; i < arr.length; i++) {
    arr[i].file.setTrashed(true);
    prunedCount++;
  }
  return { prunedCount: prunedCount, keptCount: Math.min(arr.length, maxKeep) };
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
