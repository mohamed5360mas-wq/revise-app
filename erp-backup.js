// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise v15.2 — erp-backup.js
// مركز النسخ الاحتياطي التلقائي (IndexedDB + Google Drive) والاستعادة الدقيقة (Exact Sync)
// - بصمة تكامل SHA-256 حقيقية + حارس النسخة الفارغة + معاينة الفروقات + لقطة pre-restore
// - مرتبط بسجل المجموعات في erp-schema.js مع احترام founderOnly: true
// - حدود أمان صارمة: ممنوع حذف audit_logs / receipts / users / settings/maintenance / settings/drive_backup
// ============================================================

let core = null;
let initialized = false;
let autoScheduled = false;
let driveUnsub = null;
let driveCfg = { enabled: false, scriptUrl: '', secretToken: '', intervalDays: 1, lastSyncAt: '', lastStatus: '' };
let pendingExactSync = null; // { backup, cols, diff, shaStatus, shaMsg }
let idbSnapshotsCache = [];

const IDB_NAME = 'revise_auto_backups';
const IDB_VERSION = 1;
const IDB_STORE = 'snapshots';
const MAX_IDB_SNAPSHOTS = 10;
const AUTO_BK_LAST_KEY = 'revise_auto_bk_last_ms';
const AUTO_BK_INT_KEY = 'revise_auto_bk_interval_days';

// مجموعات ممنوع تماماً مسحها أو حذفها أثناء Exact Sync
export const EXACT_SYNC_PROTECTED_COLS = Object.freeze([
  'audit_logs',
  'receipts',
  'users',
  'redo_snapshots',
  'settings'
]);

// ربط مفاتيح النسخة القديمة (v15.1) بأسماء مجموعات Firestore
const LEGACY_KEY_TO_COL = Object.freeze({
  projects: 'projects',
  accounts: 'accounts',
  transactions: 'transactions',
  privateTxs: 'private_ledger',
  contracts: 'project_contracts',
  siteBoqs: 'project_site_boq',
  statements: 'project_statements',
  quantityRequests: 'quantity_requests',
  dailyReports: 'daily_reports',
  suppliers: 'suppliers',
  supplierInvoices: 'supplier_invoices',
  subcontractors: 'subcontractors',
  tenders: 'tenders',
  bankAccounts: 'bank_accounts',
  treasuryEntries: 'treasury_entries',
  checks: 'checks',
  fixedExpenses: 'fixed_expenses',
  equipmentRentals: 'equipment_rentals',
  siteInventory: 'site_inventory',
  uiPrefs: 'uiPrefs',
  personalCategories: 'personal_categories',
  personalTx: 'personal_tx'
});

const COL_TO_LEGACY_KEY = Object.freeze(
  Object.fromEntries(Object.entries(LEGACY_KEY_TO_COL).map(([k, v]) => [v, k]))
);

const COL_LABELS_AR = Object.freeze({
  projects: 'المشاريع والتصنيفات',
  accounts: 'الفروع والحسابات',
  transactions: 'الحركات المالية',
  project_contracts: 'العقود والمقايسات',
  project_site_boq: 'مقايسة الموقع',
  project_statements: 'المستخلصات',
  quantity_requests: 'طلبات الكميات',
  daily_reports: 'التقارير اليومية',
  suppliers: 'الموردون',
  supplier_invoices: 'فواتير الموردين',
  subcontractors: 'مقاولو الباطن',
  tenders: 'المناقصات',
  bank_accounts: 'الخزائن والبنوك',
  treasury_entries: 'حركات الخزينة',
  checks: 'الشيكات',
  fixed_expenses: 'المصاريف الثابتة',
  equipment_rentals: 'إيجار المعدات',
  site_inventory: 'مخزون الموقع',
  uiPrefs: 'تخصيص الشاشة (uiPrefs)',
  private_ledger: 'الخزينة الخاصة (founder)',
  personal_categories: 'تصنيفات خاصة (founder)',
  personal_tx: 'حركات خاصة (founder)'
});

function getSchemaApi() {
  return core?.getSchema?.() || (typeof window !== 'undefined' ? window.ReviseSchema : null);
}

function getSchemaVer() {
  return getSchemaApi()?.SCHEMA_VER || 1;
}

function getAppVer() {
  return (typeof window !== 'undefined' && window.ReviseCore?.getAppVersion?.()) || '15.1';
}

function getIntervalDays() {
  const fromDrive = Number(driveCfg?.intervalDays || 0);
  if (fromDrive === 1 || fromDrive === 2) return fromDrive;
  try {
    const loc = Number(localStorage.getItem(AUTO_BK_INT_KEY) || 1);
    return loc === 2 ? 2 : 1;
  } catch (e) { return 1; }
}

function stripTransientFields(docObj) {
  if (!docObj || typeof docObj !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(docObj)) {
    if (k === 'pendingSync' || k === 'localId' || v === undefined) continue;
    // تحويل Firestore Timestamp إلى كائن بسيط ثابت لـ SHA-256 وJSON
    if (v && typeof v === 'object' && typeof v.seconds === 'number' && typeof v.nanoseconds === 'number') {
      continue;
    }
    out[k] = v;
  }
  return out;
}

// ============================================================
// Canonical JSON + SHA-256 (يعمل في المتصفح وNode 22)
// ============================================================
export function canonicalStringify(val) {
  if (val === null || val === undefined) return 'null';
  if (typeof val === 'number') return Number.isFinite(val) ? JSON.stringify(val) : '0';
  if (typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return '[' + val.map((x) => canonicalStringify(x)).join(',') + ']';
  const keys = Object.keys(val).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(val[k])).join(',') + '}';
}

export async function computeSha256Hex(text) {
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || !cryptoObj.subtle) {
    throw new Error('Web Crypto SHA-256 غير متاح في هذه البيئة');
  }
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await cryptoObj.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function getCanonicalPayloadForHash(backup) {
  const cols = normalizeBackupToCollections(backup);
  // ترتيب السجلات داخل كل مجموعة حسب id لضمان ثبات البصمة
  const sortedCols = {};
  Object.keys(cols).sort().forEach((colName) => {
    const arr = Array.isArray(cols[colName]) ? cols[colName] : [];
    sortedCols[colName] = [...arr]
      .filter((x) => x && typeof x === 'object')
      .map((x) => stripTransientFields(x))
      .sort((a, b) => String(a.id || a.projectId || '').localeCompare(String(b.id || b.projectId || '')));
  });
  return {
    companySettings: stripTransientFields(backup?.companySettings || {}),
    collections: sortedCols
  };
}

export async function verifyBackupIntegrity(backup) {
  if (!backup || typeof backup !== 'object') {
    return { status: 'invalid', ok: false, message: 'ملف النسخة غير صالح (ليس JSON كائناً).' };
  }
  if (!backup.sha256) {
    return {
      status: 'legacy_no_hash',
      ok: true,
      message: '⚠️ نسخة قديمة (v15.1) بدون بصمة SHA-256 — تأكد من مصدرها قبل الاستعادة.'
    };
  }
  const payload = getCanonicalPayloadForHash(backup);
  const actual = await computeSha256Hex(canonicalStringify(payload));
  if (actual === String(backup.sha256).trim().toLowerCase()) {
    return { status: 'ok', ok: true, actual, expected: backup.sha256, message: '✅ بصمة SHA-256 متطابقة وسليمة.' };
  }
  return {
    status: 'mismatch',
    ok: false,
    actual,
    expected: backup.sha256,
    message: '⛔ فشل التحقق من بصمة SHA-256 — الملف معدّل أو تالف!'
  };
}

// توحيد أي نسخة (v15.2 الجديدة أو v15.1 القديمة) إلى خريطة مجموعات Firestore
export function normalizeBackupToCollections(backup) {
  const cols = {};
  if (backup?.collections && typeof backup.collections === 'object') {
    for (const [colName, arr] of Object.entries(backup.collections)) {
      if (EXACT_SYNC_PROTECTED_COLS.includes(colName)) continue;
      if (Array.isArray(arr)) cols[colName] = arr;
    }
  }
  // تعبئة أي مجموعة من المفاتيح المسطحة القديمة (v15.1) إن لم تكن موجودة في collections
  for (const [legacyKey, colName] of Object.entries(LEGACY_KEY_TO_COL)) {
    if (EXACT_SYNC_PROTECTED_COLS.includes(colName)) continue;
    if (!(colName in cols) && Array.isArray(backup?.[legacyKey])) {
      cols[colName] = backup[legacyKey];
    }
  }
  return cols;
}

// حارس النسخة الفارغة: يمنع التبديل الدقيق إذا كانت النسخة فارغة بينما قاعدة البيانات فيها بيانات
export function checkEmptyBackupGuard(backupCols, currentCounts) {
  const bkProjs = Array.isArray(backupCols?.projects) ? backupCols.projects.length : 0;
  const bkTxs = Array.isArray(backupCols?.transactions) ? backupCols.transactions.length : 0;
  const curProjs = Number(currentCounts?.projects || 0);
  const curTxs = Number(currentCounts?.transactions || 0);
  if (bkProjs === 0 && bkTxs === 0 && (curProjs > 0 || curTxs > 0)) {
    return {
      blocked: true,
      message: `⛔ حارس النسخة الفارغة: النسخة تحتوي على 0 مشاريع و0 حركات بينما قاعدة البيانات الحالية تحتوي على ${curProjs} مشروع و${curTxs} حركة. تم منع التبديل الدقيق لحماية بياناتك.`
    };
  }
  return { blocked: false, message: '' };
}

function getDocIdForCol(colName, docObj) {
  if (!docObj || typeof docObj !== 'object') return '';
  if (docObj.id) return String(docObj.id);
  if ((colName === 'project_contracts' || colName === 'project_site_boq') && docObj.projectId) {
    return String(docObj.projectId);
  }
  return '';
}

// مقارنة تفصيلية لكل مجموعة (+ إضافات | ✏️ تعديلات | 🗑️ محذوفات)
export function computeExactSyncDiff(backupCols, liveCols, includeFounderOnly = false) {
  const schema = getSchemaApi();
  const isFounderOnly = (col) => Boolean(schema?.isFounderOnlyCollection ? schema.isFounderOnlyCollection(col) : ['private_ledger', 'personal_categories', 'personal_tx'].includes(col));
  const allNames = [...new Set([...Object.keys(backupCols || {}), ...Object.keys(liveCols || {})])]
    .filter((c) => !EXACT_SYNC_PROTECTED_COLS.includes(c))
    .filter((c) => includeFounderOnly || !isFounderOnly(c))
    .sort();

  const perCollection = [];
  let totalAdd = 0, totalMod = 0, totalDel = 0;

  for (const colName of allNames) {
    const bkMap = new Map();
    (backupCols[colName] || []).forEach((d) => {
      const id = getDocIdForCol(colName, d);
      if (id) bkMap.set(id, stripTransientFields({ ...d, id }));
    });
    const lvMap = new Map();
    (liveCols[colName] || []).forEach((d) => {
      const id = getDocIdForCol(colName, d);
      if (id) lvMap.set(id, stripTransientFields({ ...d, id }));
    });

    let added = 0, modified = 0, deleted = 0;
    const toAdd = [], toUpdate = [], toDelete = [];

    bkMap.forEach((bkDoc, id) => {
      if (!lvMap.has(id)) {
        added++;
        toAdd.push({ id, data: bkDoc });
      } else {
        const lvHash = canonicalStringify(lvMap.get(id));
        const bkHash = canonicalStringify(bkDoc);
        if (lvHash !== bkHash) {
          modified++;
          toUpdate.push({ id, data: bkDoc });
        }
      }
    });
    lvMap.forEach((_, id) => {
      if (!bkMap.has(id)) {
        deleted++;
        toDelete.push(id);
      }
    });

    totalAdd += added; totalMod += modified; totalDel += deleted;
    if (added || modified || deleted || bkMap.size || lvMap.size) {
      perCollection.push({
        colName,
        label: COL_LABELS_AR[colName] || colName,
        bkCount: bkMap.size,
        liveCount: lvMap.size,
        added, modified, deleted,
        toAdd, toUpdate, toDelete
      });
    }
  }

  return { perCollection, totalAdd, totalMod, totalDel };
}

// ============================================================
// جمع البيانات من الذاكرة (و/أو Firestore عند الطلب) مرتبطاً بـ erp-schema.js
// ============================================================
function getOperationalCollectionNames(includeFounderOnly) {
  const schema = getSchemaApi();
  const base = schema?.getAllCollectionNames?.() || Object.keys(COL_LABELS_AR);
  const isFO = (c) => Boolean(schema?.isFounderOnlyCollection ? schema.isFounderOnlyCollection(c) : ['private_ledger', 'personal_categories', 'personal_tx'].includes(c));
  return base
    .filter((c) => !EXACT_SYNC_PROTECTED_COLS.includes(c))
    .filter((c) => includeFounderOnly || !isFO(c));
}

function readCollectionsFromMemory(includeFounderOnly) {
  const finData = window.ReviseErpFinance?.getBackupData?.() || {};
  const tendData = window.ReviseErpTenders?.getBackupData?.() || {};
  const contMap = window.ReviseErpContracts?.getAllContractsMap?.();
  const boqMap = window.ReviseErpSite?.getSiteBoqMap?.();

  const mem = {
    projects: core?.getProjects?.() || [],
    accounts: core?.getAllAccounts?.() || [],
    transactions: core?.getAllTxs?.() || [],
    project_contracts: contMap ? [...contMap.values()] : [],
    project_site_boq: boqMap ? [...boqMap.values()] : [],
    project_statements: window.ReviseErpContracts?.getAllStatements?.() || [],
    quantity_requests: window.ReviseErpSite?.getAllQtyRequests?.() || [],
    daily_reports: window.ReviseErpSite?.getAllDailyReports?.() || [],
    suppliers: finData.suppliers || [],
    supplier_invoices: finData.supplierInvoices || [],
    subcontractors: finData.subcontractors || [],
    tenders: tendData.tenders || [],
    bank_accounts: finData.bankAccounts || [],
    treasury_entries: finData.treasuryEntries || [],
    checks: finData.checks || [],
    fixed_expenses: finData.fixedExpenses || [],
    equipment_rentals: tendData.equipmentRentals || [],
    site_inventory: window.ReviseErpTools?.getSiteInventory?.() || [],
    uiPrefs: core?.getMyUiPrefsDoc ? [core.getMyUiPrefsDoc()].filter(Boolean) : [],
    ...(includeFounderOnly ? {
      private_ledger: core?.getPrivateTxs?.() || [],
      personal_categories: window.ReviseErpPrivate?.getBackupData?.()?.personalCategories || [],
      personal_tx: window.ReviseErpPrivate?.getBackupData?.()?.personalTx || []
    } : {})
  };

  const allowed = getOperationalCollectionNames(includeFounderOnly);
  const cols = {};
  for (const colName of allowed) {
    cols[colName] = Array.isArray(mem[colName]) ? mem[colName].map((d) => stripTransientFields(d)) : [];
  }
  return cols;
}

async function readCollectionsFromFirestore(includeFounderOnly) {
  const { collection, getDocs } = core.fs;
  if (typeof getDocs !== 'function') return readCollectionsFromMemory(includeFounderOnly);
  const allowed = getOperationalCollectionNames(includeFounderOnly);
  const cols = {};
  for (const colName of allowed) {
    try {
      const snap = await getDocs(collection(core.db, colName));
      cols[colName] = snap.docs.map((d) => stripTransientFields({ id: d.id, ...d.data() }));
    } catch (e) {
      // احتياطي آمن للمجموعات التي قد لا يُسمح بقراءتها للمدير غير المؤسس
      const fallback = readCollectionsFromMemory(includeFounderOnly);
      cols[colName] = fallback[colName] || [];
    }
  }
  return cols;
}

export async function buildBackupSnapshot({ reason = 'manual', includeRemote = false } = {}) {
  const includeFounderOnly = Boolean(core?.isFounder?.());
  const cols = includeRemote
    ? await readCollectionsFromFirestore(includeFounderOnly)
    : readCollectionsFromMemory(includeFounderOnly);

  const schemaVer = getSchemaVer();
  const appVersion = getAppVer();
  const companySettings = stripTransientFields(core?.getCompanySettings?.() || {});
  const balanceFingerprint = core?.getBalanceFingerprint ? core.getBalanceFingerprint() : null;

  let recordCount = 0;
  const legacyFlat = {};
  Object.entries(cols).forEach(([colName, arr]) => {
    const cleanArr = Array.isArray(arr) ? arr : [];
    recordCount += cleanArr.length;
    const lk = COL_TO_LEGACY_KEY[colName];
    if (lk) legacyFlat[lk] = cleanArr;
  });

  const hashPayload = getCanonicalPayloadForHash({ companySettings, collections: cols });
  const sha256 = await computeSha256Hex(canonicalStringify(hashPayload));

  return {
    appVersion,
    schemaVer,
    reason,
    date: new Date().toISOString(),
    sha256,
    recordCount,
    founderScopeIncluded: includeFounderOnly,
    excludedCollections: [...EXACT_SYNC_PROTECTED_COLS],
    companySettings,
    users: (core?.getUsers?.() || []).map((u) => stripTransientFields(u)),
    ...legacyFlat,
    collections: cols,
    balanceFingerprint
  };
}

// ============================================================
// IndexedDB Store (revise_auto_backups — آخر 10 لقطات)
// ============================================================
function openIdb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB غير متاح')); return; }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        const os = db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        os.createIndex('createdMs', 'createdMs', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

async function idbPutSnapshot(backup, tag = 'auto') {
  const db = await openIdb();
  const createdMs = Date.now();
  const rec = {
    id: `${tag}_${createdMs}`,
    tag, // 'auto' | 'manual' | 'pre-restore' | 'drive'
    createdMs,
    date: backup.date || new Date(createdMs).toISOString(),
    sha256: backup.sha256 || '',
    recordCount: Number(backup.recordCount || 0),
    appVersion: backup.appVersion || '',
    schemaVer: backup.schemaVer || 1,
    backup
  };
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(rec);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await idbPrune(db, MAX_IDB_SNAPSHOTS);
  db.close();
  await idbListSnapshots();
  return rec;
}

async function idbPrune(db, maxKeep) {
  const all = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  all.sort((a, b) => Number(b.createdMs || 0) - Number(a.createdMs || 0));
  if (all.length <= maxKeep) return;
  const toDel = all.slice(maxKeep);
  await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const os = tx.objectStore(IDB_STORE);
    toDel.forEach((x) => os.delete(x.id));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbListSnapshots() {
  try {
    const db = await openIdb();
    const all = await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    db.close();
    idbSnapshotsCache = all.sort((a, b) => Number(b.createdMs || 0) - Number(a.createdMs || 0));
    return idbSnapshotsCache;
  } catch (e) {
    idbSnapshotsCache = [];
    return [];
  }
}

async function idbGetSnapshot(id) {
  const db = await openIdb();
  const res = await new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const req = tx.objectStore(IDB_STORE).get(id);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return res;
}

// ============================================================
// Google Drive Sync (settings/drive_backup — للمؤسس فقط)
// ============================================================
async function sendBackupToDrive(backup, action = 'backup') {
  if (!core?.isFounder?.()) throw new Error('مزامنة Google Drive متاحة للمؤسس فقط');
  const scriptUrl = String(driveCfg?.scriptUrl || '').trim();
  const token = String(driveCfg?.secretToken || '').trim();
  if (!scriptUrl || !token) throw new Error('أكمل رابط Apps Script والرمز السري أولاً');
  if (!scriptUrl.startsWith('https://')) throw new Error('الرابط يجب أن يبدأ بـ https://');

  const body = action === 'ping'
    ? { action: 'ping', token }
    : {
        action: 'backup',
        token,
        fileName: `revise-v${backup.appVersion || '15.2'}-${core.getLocalDateStr()}.json`,
        backup
      };

  // Content-Type: text/plain لتجنب CORS preflight في Google Apps Script
  const res = await fetch(scriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) {}
  if (!res.ok || !json || json.ok !== true) {
    throw new Error(json?.error || `فشل الاتصال بـ Google Drive (HTTP ${res.status})`);
  }
  return json;
}

async function saveDriveSettings(patch) {
  if (!core?.isFounder?.()) throw new Error('للمؤسس فقط');
  const { doc, setDoc, serverTimestamp } = core.fs;
  const next = {
    enabled: Boolean(patch.enabled ?? driveCfg.enabled),
    scriptUrl: String(patch.scriptUrl ?? driveCfg.scriptUrl ?? '').trim(),
    secretToken: String(patch.secretToken ?? driveCfg.secretToken ?? '').trim(),
    intervalDays: Number(patch.intervalDays ?? driveCfg.intervalDays) === 2 ? 2 : 1,
    lastSyncAt: String(patch.lastSyncAt ?? driveCfg.lastSyncAt ?? ''),
    lastStatus: String(patch.lastStatus ?? driveCfg.lastStatus ?? ''),
    updatedAt: serverTimestamp(),
    schemaVer: getSchemaVer()
  };
  await setDoc(doc(core.db, 'settings', 'drive_backup'), next);
  try { localStorage.setItem(AUTO_BK_INT_KEY, String(next.intervalDays)); } catch (e) {}
}

// ============================================================
// النسخ التلقائي الصامت (عند فتح التطبيق للمدير/المؤسس)
// ============================================================
export function scheduleAutoBackupIfDue() {
  if (autoScheduled || !core?.isAdmin?.()) return;
  autoScheduled = true;
  setTimeout(async () => {
    try {
      const projs = core?.getProjects?.() || [];
      const txs = core?.getAllTxs?.() || [];
      if (!projs.length && !txs.length) return; // لا تنسخ قاعدة فارغة

      const intervalMs = getIntervalDays() * 24 * 60 * 60 * 1000;
      const lastMs = Number(localStorage.getItem(AUTO_BK_LAST_KEY) || 0);
      if (lastMs > 0 && (Date.now() - lastMs) < intervalMs) return;

      const snap = await buildBackupSnapshot({ reason: 'auto', includeRemote: false });
      await idbPutSnapshot(snap, 'auto');
      localStorage.setItem(AUTO_BK_LAST_KEY, String(Date.now()));

      // مزامنة تلقائية مع Google Drive للمؤسس إن كانت مفعّلة ومضبوطة
      if (core.isFounder() && navigator.onLine && driveCfg?.enabled && driveCfg?.scriptUrl && driveCfg?.secretToken) {
        try {
          const r = await sendBackupToDrive(snap, 'backup');
          await saveDriveSettings({ lastSyncAt: r.savedAt || new Date().toISOString(), lastStatus: `✅ تلقائي: ${r.fileName || 'تم الحفظ'}` });
        } catch (de) {
          core.logClientError('drive-auto-backup', de);
          await saveDriveSettings({ lastStatus: `⚠️ فشل تلقائي: ${de?.message || de}` }).catch(() => {});
        }
      }
    } catch (e) {
      core.logClientError('auto-backup', e);
    }
  }, 4500);
}

// ============================================================
// تنزيل ملف JSON / تحضير معاينة Exact Sync / تنفيذ الاستعادة
// ============================================================
function triggerJsonDownload(backupObj, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(backupObj, null, 2)], { type: 'application/json' }));
  a.download = filename;
  a.click();
  setTimeout(() => { try { URL.revokeObjectURL(a.href); } catch (e) {} }, 4000);
}

export async function downloadFullBackup() {
  const snap = await buildBackupSnapshot({ reason: 'manual', includeRemote: false });
  triggerJsonDownload(snap, `revise-v${snap.appVersion || '15.2'}-backup-${core.getLocalDateStr()}.json`);
  try { await idbPutSnapshot(snap, 'manual'); } catch (e) {}
  core.showToast(`✅ تم تحميل النسخة (SHA-256) • ${snap.recordCount} سجل`);
  return snap;
}

async function prepareExactSyncFromBackup(backup) {
  if (!core?.isFounder?.()) {
    core.showToast('🔒 التبديل الدقيق (Exact Sync) متاح للمؤسس فقط', { error: true });
    return;
  }
  const integrity = await verifyBackupIntegrity(backup);
  const bkCols = normalizeBackupToCollections(backup);
  const liveCols = await readCollectionsFromFirestore(true);
  const guard = checkEmptyBackupGuard(bkCols, {
    projects: (liveCols.projects || []).length,
    transactions: (liveCols.transactions || []).length
  });
  const diff = computeExactSyncDiff(bkCols, liveCols, true);
  pendingExactSync = { backup, bkCols, liveCols, integrity, guard, diff };
  core.refreshErpView();
}

async function commitBatchedOps(ops) {
  const { writeBatch } = core.fs;
  const CHUNK = 400; // أقل من حد Firestore (500)
  for (let i = 0; i < ops.length; i += CHUNK) {
    const batch = writeBatch(core.db);
    ops.slice(i, i + CHUNK).forEach((fn) => fn(batch));
    await batch.commit();
  }
}

async function executePendingExactSync() {
  if (!core?.isFounder?.() || !pendingExactSync) return;
  const { backup, bkCols, integrity, guard, diff } = pendingExactSync;
  if (!integrity.ok) {
    core.showToast(integrity.message, { error: true });
    return;
  }
  if (guard.blocked) {
    core.showToast(guard.message, { error: true });
    return;
  }
  const maintOn = Boolean(core?.isMaintenanceLocked?.());
  const maintWarn = maintOn ? '' : '\n⚠️ تنبيه: وضع الصيانة غير مفعّل حالياً! يُنصح بتفعيله قبل الاستعادة لمنع تداخل كتابات الفريق.';
  const ok = confirm(
    `تأكيد تنفيذ Exact Sync:\n+ إضافة: ${diff.totalAdd} | ✏️ تعديل: ${diff.totalMod} | 🗑️ حذف: ${diff.totalDel}\n` +
    `سيتم حفظ لقطة أمان (pre-restore) داخل IndexedDB قبل أي تعديل.\n` +
    `المجموعات المحمية لن تُلمس: audit_logs, receipts, users, settings/maintenance, settings/drive_backup.${maintWarn}`
  );
  if (!ok) return;

  const prog = document.getElementById('ebkProgTxt');
  try {
    if (prog) prog.innerText = '⏳ جاري حفظ لقطة الأمان pre-restore...';
    const preSnap = await buildBackupSnapshot({ reason: 'pre-restore', includeRemote: true });
    await idbPutSnapshot(preSnap, 'pre-restore');

    const { doc, serverTimestamp } = core.fs;
    const schema = getSchemaApi();
    const ops = [];

    for (const c of diff.perCollection) {
      if (EXACT_SYNC_PROTECTED_COLS.includes(c.colName)) continue;
      for (const item of c.toAdd) {
        const cleanData = stripTransientFields(item.data);
        const norm = schema?.normalizeRecord ? schema.normalizeRecord(c.colName, cleanData) : cleanData;
        const { id: _ignore, ...rest } = norm;
        ops.push((b) => b.set(doc(core.db, c.colName, item.id), { ...rest, schemaVer: getSchemaVer(), updatedAt: serverTimestamp() }));
      }
      for (const item of c.toUpdate) {
        const cleanData = stripTransientFields(item.data);
        const norm = schema?.normalizeRecord ? schema.normalizeRecord(c.colName, cleanData) : cleanData;
        const { id: _ignore, ...rest } = norm;
        ops.push((b) => b.set(doc(core.db, c.colName, item.id), { ...rest, schemaVer: getSchemaVer(), updatedAt: serverTimestamp() }));
      }
      for (const delId of c.toDelete) {
        ops.push((b) => b.delete(doc(core.db, c.colName, delId)));
      }
    }

    if (backup?.companySettings && typeof backup.companySettings === 'object' && Object.keys(backup.companySettings).length) {
      const COMPANY_ALLOWED_KEYS = [
        'nameAr','nameEn','addressAr','addressEn','phone','email',
        'logo','stamp','signature','showStamp','showSignature',
        'workStart','workEnd','graceMinutes','waTemplates','invoiceFooter'
      ];
      const rawCs = stripTransientFields(backup.companySettings);
      const filteredCs = {};
      COMPANY_ALLOWED_KEYS.forEach((k) => {
        if (Object.prototype.hasOwnProperty.call(rawCs, k)) filteredCs[k] = rawCs[k];
      });
      if (Object.keys(filteredCs).length) {
        ops.push((b) => b.set(doc(core.db, 'settings', 'company'), { ...filteredCs, schemaVer: getSchemaVer(), updatedAt: serverTimestamp() }));
      }
    }

    if (prog) prog.innerText = `⏳ جاري تنفيذ ${ops.length} عملية في دفعات آمنة...`;
    await commitBatchedOps(ops);

    pendingExactSync = null;
    core.showToast(`✅ اكتمل Exact Sync بنجاح (${diff.totalAdd} إضافة • ${diff.totalMod} تعديل • ${diff.totalDel} حذف)`);
    core.refreshErpView();
  } catch (e) {
    core.logClientError('exact-sync-exec', e);
    core.showToast('فشل Exact Sync: ' + (core.friendlyError?.(e) || e?.message || e), { error: true });
    if (prog) prog.innerText = '';
  }
}

// ============================================================
// واجهة «💾 النسخ التلقائي وExact Sync»
// ============================================================
function renderBackupManagerScreen() {
  if (!core?.isAdmin?.()) {
    return '<div class="card"><p style="color:var(--red); text-align:center;">🔒 هذه الشاشة مخصصة للمدير فقط.</p></div>';
  }
  const isFounder = Boolean(core.isFounder?.());
  const intervalDays = getIntervalDays();
  const lastMs = Number(localStorage.getItem(AUTO_BK_LAST_KEY) || 0);
  const lastTxt = lastMs ? new Date(lastMs).toLocaleString('ar-EG') : 'لم يتم بعد';

  const snapRows = idbSnapshotsCache.map((s) => {
    const tagLbl = s.tag === 'pre-restore' ? '🛡️ قبل الاستعادة' : (s.tag === 'auto' ? '🤖 تلقائي' : '💾 يدوي');
    const shortSha = s.sha256 ? s.sha256.slice(0, 12) + '…' : 'قديمة';
    return `<div class="between" style="padding:8px 0; border-bottom:1px solid var(--border); gap:6px; flex-wrap:wrap;">
      <div style="font-size:12px;">
        <strong>${tagLbl}</strong> • ${escSafe(new Date(s.createdMs).toLocaleString('ar-EG'))}
        <div style="color:var(--muted); font-size:11px;">${s.recordCount} سجل • SHA: <code>${escSafe(shortSha)}</code></div>
      </div>
      <div class="row" style="gap:5px;">
        <button type="button" class="sm secondary" data-ebk-act="dlSnap" data-id="${escSafe(s.id)}">⬇️</button>
        ${isFounder ? `<button type="button" class="sm gold" data-ebk-act="previewSnap" data-id="${escSafe(s.id)}">↩️ معاينة Exact Sync</button>` : ''}
      </div>
    </div>`;
  }).join('');

  let previewHtml = '';
  if (pendingExactSync && isFounder) {
    const { integrity, guard, diff } = pendingExactSync;
    const maintOn = Boolean(core.isMaintenanceLocked?.());
    const canRun = integrity.ok && !guard.blocked;
    const rows = diff.perCollection
      .filter((c) => c.added || c.modified || c.deleted)
      .map((c) => `<div class="erp-sumline"><span>${escSafe(c.label)}</span><strong>+${c.added} | ✏️${c.modified} | 🗑️${c.deleted}</strong></div>`)
      .join('') || '<p style="margin:6px 0; color:var(--green); text-align:center; font-weight:bold;">✅ قاعدة البيانات مطابقة تماماً للنسخة — لا توجد فروقات.</p>';

    previewHtml = `<div class="card" style="border:1.5px solid ${canRun ? 'var(--orange)' : 'var(--red)'};">
      <div class="between" style="margin-bottom:6px;">
        <strong style="color:var(--primary);">🔍 معاينة الفروقات (Exact Sync)</strong>
        <button type="button" class="sm secondary" data-ebk-act="cancelPreview">إلغاء</button>
      </div>
      <div style="font-size:12px; margin-bottom:6px; color:${integrity.status === 'ok' ? 'var(--green)' : (integrity.status === 'mismatch' ? 'var(--red)' : 'var(--orange)')}; font-weight:bold;">${escSafe(integrity.message)}</div>
      ${guard.blocked ? `<div style="font-size:12px; color:var(--red); font-weight:bold; margin-bottom:8px; padding:8px; background:rgba(220,38,38,0.1); border-radius:10px;">${escSafe(guard.message)}</div>` : ''}
      ${!maintOn && canRun ? `<div style="font-size:11.5px; color:var(--orange); margin-bottom:8px; padding:7px 9px; background:rgba(217,119,6,0.12); border-radius:10px;">⚠️ يُنصح بتفعيل <strong>وضع الصيانة</strong> أثناء الاستعادة لمنع تداخل كتابات الفريق.</div>` : ''}
      <div class="erp-sumbox" style="margin-top:0; font-size:12px;">
        <div class="erp-sumline"><span>الإجمالي</span><strong>+${diff.totalAdd} إضافة | ✏️${diff.totalMod} تعديل | 🗑️${diff.totalDel} حذف</strong></div>
        ${rows}
      </div>
      <p style="font-size:11px; color:var(--muted); margin:6px 0 8px;">محمية ولن تُحذف أبداً: <code>audit_logs</code>, <code>receipts</code>, <code>users</code>, <code>settings/maintenance</code>, <code>settings/drive_backup</code>.</p>
      <div class="row" style="gap:8px;">
        <button type="button" class="red" style="flex:1;" data-ebk-act="execExactSync" ${canRun ? '' : 'disabled'}>⚡ تنفيذ Exact Sync (مع لقطة pre-restore)</button>
      </div>
      <div id="ebkProgTxt" style="margin-top:6px; font-size:12px; text-align:center; color:var(--primary); font-weight:bold;"></div>
    </div>`;
  }

  const driveHtml = isFounder ? `<div class="card">
    <strong style="display:block; color:var(--primary); font-size:14px; margin-bottom:6px;">☁️ مزامنة Google Drive (للمؤسس فقط)</strong>
    <p style="margin:0 0 8px; font-size:11.5px; color:var(--muted); line-height:1.6;">
      تُحفظ الإعدادات داخل <code>settings/drive_backup</code> (للمؤسس فقط) — لا يوجد أي رابط أو توكن داخل الكود أو المستودع.
    </p>
    <form data-ebk-form="driveCfg">
      <label class="check-row" style="margin-bottom:8px;">
        <input type="checkbox" name="enabled" ${driveCfg.enabled ? 'checked' : ''}>
        <span>تفعيل الرفع التلقائي إلى Google Drive</span>
      </label>
      <div class="erp-field"><label>رابط Web App (Apps Script /exec)</label><input type="url" name="scriptUrl" value="${escSafe(driveCfg.scriptUrl)}" placeholder="https://script.google.com/macros/s/.../exec"></div>
      <div class="erp-field"><label>الرمز السري (SECRET_TOKEN)</label><input type="password" name="secretToken" value="${escSafe(driveCfg.secretToken)}" placeholder="نفس الرمز داخل Script Properties"></div>
      <div class="erp-field">
        <label>تكرار النسخ التلقائي</label>
        <select name="intervalDays">
          <option value="1" ${intervalDays === 1 ? 'selected' : ''}>كل يوم (موصى به)</option>
          <option value="2" ${intervalDays === 2 ? 'selected' : ''}>كل يومين</option>
        </select>
      </div>
      <div class="erp-sumline" style="font-size:11.5px; margin-bottom:8px;"><span>آخر مزامنة Drive</span><strong>${escSafe(driveCfg.lastStatus || 'لم تُختبر بعد')}</strong></div>
      <div class="row" style="gap:8px; flex-wrap:wrap;">
        <button type="submit" style="flex:1;">💾 حفظ الإعدادات</button>
        <button type="button" class="green" style="flex:1;" data-ebk-act="testDriveUpload">☁️ اختبار ورفع نسخة الآن</button>
      </div>
    </form>
  </div>` : `<div class="card">
    <strong style="display:block; color:var(--primary); font-size:14px; margin-bottom:6px;">⏱️ تكرار النسخ التلقائي المحلي (IndexedDB)</strong>
    <div class="row" style="gap:8px;">
      <select id="ebkLocalIntSel" data-ebk-change="localInt" style="flex:1; margin:0;">
        <option value="1" ${intervalDays === 1 ? 'selected' : ''}>كل يوم</option>
        <option value="2" ${intervalDays === 2 ? 'selected' : ''}>كل يومين</option>
      </select>
    </div>
  </div>`;

  return `<div class="erp-shell">
    <div class="card">
      <div class="between" style="margin-bottom:6px; gap:6px; flex-wrap:wrap;">
        <strong style="color:var(--primary); font-size:15px;">💾 النسخ التلقائي وExact Sync</strong>
        <span class="erp-chip brand">SHA-256 + IndexedDB</span>
      </div>
      <div class="erp-sumbox" style="margin-top:0; margin-bottom:10px; font-size:12px;">
        <div class="erp-sumline"><span>آخر نسخة تلقائية محلية</span><strong>${escSafe(lastTxt)}</strong></div>
        <div class="erp-sumline"><span>اللقطات المحفوظة محلياً</span><strong>${idbSnapshotsCache.length} / ${MAX_IDB_SNAPSHOTS}</strong></div>
        <div class="erp-sumline"><span>تكرار النسخ التلقائي</span><strong>كل ${intervalDays === 2 ? 'يومين' : 'يوم'}</strong></div>
      </div>
      <div class="row" style="gap:8px; flex-wrap:wrap;">
        <button type="button" class="green" style="flex:1;" data-ebk-act="downloadNow">⬇️ تنزيل نسخة (SHA-256)</button>
        <button type="button" class="secondary" style="flex:1;" data-ebk-act="saveLocalNow">📸 لقطة محلية الآن</button>
      </div>
      ${isFounder ? `
      <div style="margin-top:8px;">
        <input type="file" id="ebkExactFile" accept=".json" class="hidden" data-ebk-file="exactSync">
        <button type="button" class="gold" style="width:100%;" data-ebk-act="pickExactFile">🔍 رفع ملف JSON لمعاينة Exact Sync</button>
      </div>` : ''}
      <p style="margin:8px 0 0; font-size:11px; color:var(--muted);">* صور الإيصالات (<code>receipts</code>) مستثناة وتُدار عبر <strong>مدير الصور (ZIP)</strong>.</p>
    </div>
    ${previewHtml}
    ${driveHtml}
    <div class="card">
      <div class="between" style="margin-bottom:6px;">
        <strong style="color:var(--primary); font-size:14px;">🗂️ سجل اللقطات المحلية (آخر ${MAX_IDB_SNAPSHOTS})</strong>
        <button type="button" class="sm secondary" data-ebk-act="refreshSnaps">🔄 تحديث</button>
      </div>
      ${snapRows || '<p style="color:var(--muted); text-align:center; font-size:12px;">لا توجد لقطات محفوظة بعد.</p>'}
    </div>
  </div>`;
}

function escSafe(s) {
  return core?.esc ? core.esc(s) : String(s ?? '');
}

export function renderView(viewName) {
  if (viewName === 'backup_manager') return renderBackupManagerScreen();
  return '<div class="card"><p style="color:var(--muted); text-align:center;">شاشة غير معروفة</p></div>';
}

function bindEvents() {
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('[data-ebk-act]');
    if (!btn || !core) return;
    const act = btn.dataset.ebkAct;
    try {
      if (act === 'downloadNow') {
        await downloadFullBackup();
        core.refreshErpView();
      } else if (act === 'saveLocalNow') {
        const snap = await buildBackupSnapshot({ reason: 'manual', includeRemote: false });
        await idbPutSnapshot(snap, 'manual');
        localStorage.setItem(AUTO_BK_LAST_KEY, String(Date.now()));
        core.showToast(`✅ تم حفظ لقطة محلية (${snap.recordCount} سجل)`);
        core.refreshErpView();
      } else if (act === 'refreshSnaps') {
        await idbListSnapshots();
        core.refreshErpView();
      } else if (act === 'dlSnap') {
        const rec = await idbGetSnapshot(btn.dataset.id);
        if (!rec?.backup) { core.showToast('اللقطة غير موجودة', { error: true }); return; }
        triggerJsonDownload(rec.backup, `revise-snap-${rec.tag}-${new Date(rec.createdMs).toISOString().slice(0, 10)}.json`);
      } else if (act === 'previewSnap') {
        const rec = await idbGetSnapshot(btn.dataset.id);
        if (!rec?.backup) { core.showToast('اللقطة غير موجودة', { error: true }); return; }
        await prepareExactSyncFromBackup(rec.backup);
      } else if (act === 'pickExactFile') {
        document.getElementById('ebkExactFile')?.click();
      } else if (act === 'cancelPreview') {
        pendingExactSync = null;
        core.refreshErpView();
      } else if (act === 'execExactSync') {
        await executePendingExactSync();
      } else if (act === 'testDriveUpload') {
        if (!core.isFounder()) return;
        await core.withBusy(btn, 'جاري الرفع...', async () => {
          const snap = await buildBackupSnapshot({ reason: 'drive-manual', includeRemote: true });
          const r = await sendBackupToDrive(snap, 'backup');
          await saveDriveSettings({ lastSyncAt: r.savedAt || new Date().toISOString(), lastStatus: `✅ ${r.fileName || 'تم الحفظ'} (المحتفظ به: ${r.totalKept ?? '-'})` });
          core.showToast(`✅ تم الرفع إلى Google Drive: ${r.fileName || ''}`);
          core.refreshErpView();
        });
      }
    } catch (err) {
      core.showToast(core.friendlyError?.(err) || err?.message || String(err), { error: true });
    }
  });

  document.addEventListener('change', async (e) => {
    const intSel = e.target.closest?.('[data-ebk-change="localInt"]');
    if (intSel) {
      const d = Number(intSel.value) === 2 ? 2 : 1;
      try { localStorage.setItem(AUTO_BK_INT_KEY, String(d)); } catch (err) {}
      core?.showToast(`✅ تم ضبط النسخ التلقائي كل ${d === 2 ? 'يومين' : 'يوم'}`);
      core?.refreshErpView?.();
      return;
    }
    const fileInp = e.target.closest?.('[data-ebk-file="exactSync"]');
    if (fileInp && fileInp.files?.[0]) {
      try {
        const data = JSON.parse(await fileInp.files[0].text());
        await prepareExactSyncFromBackup(data);
      } catch (err) {
        core?.showToast('تعذر قراءة ملف JSON: ' + (err?.message || err), { error: true });
      } finally {
        fileInp.value = '';
      }
    }
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest?.('[data-ebk-form="driveCfg"]');
    if (!form || !core) return;
    e.preventDefault();
    if (!core.isFounder()) { core.showToast('للمؤسس فقط', { error: true }); return; }
    const fd = new FormData(form);
    const btn = form.querySelector('button[type="submit"]');
    await core.withBusy(btn, 'جاري الحفظ...', async () => {
      await saveDriveSettings({
        enabled: fd.get('enabled') === 'on',
        scriptUrl: String(fd.get('scriptUrl') || '').trim(),
        secretToken: String(fd.get('secretToken') || '').trim(),
        intervalDays: Number(fd.get('intervalDays') || 1) === 2 ? 2 : 1
      });
      core.showToast('✅ تم حفظ إعدادات Google Drive في settings/drive_backup');
      core.refreshErpView();
    });
  });
}

let eventsBound = false;
export function init(reviseCore) {
  core = reviseCore;
  if (!eventsBound) {
    bindEvents();
    eventsBound = true;
  }
  if (initialized) return;
  initialized = true;
  if (!core?.isAdmin?.()) return;

  idbListSnapshots().catch(() => {});

  if (core.isFounder()) {
    const { doc, onSnapshot } = core.fs;
    driveUnsub = onSnapshot(doc(core.db, 'settings', 'drive_backup'), (snap) => {
      if (snap.exists()) {
        const d = snap.data() || {};
        driveCfg = {
          enabled: d.enabled === true,
          scriptUrl: String(d.scriptUrl || ''),
          secretToken: String(d.secretToken || ''),
          intervalDays: Number(d.intervalDays || 1) === 2 ? 2 : 1,
          lastSyncAt: String(d.lastSyncAt || ''),
          lastStatus: String(d.lastStatus || '')
        };
        try { localStorage.setItem(AUTO_BK_INT_KEY, String(driveCfg.intervalDays)); } catch (e) {}
      }
    }, (err) => {
      if (err?.code !== 'permission-denied') core.logClientError('drive-cfg-fs', err);
    });
  }
}

export function dispose() {
  try { if (driveUnsub) driveUnsub(); } catch (e) {}
  driveUnsub = null;
  initialized = false;
  autoScheduled = false;
  pendingExactSync = null;
}

const api = {
  init,
  dispose,
  renderView,
  buildBackupSnapshot,
  downloadFullBackup,
  scheduleAutoBackupIfDue,
  canonicalStringify,
  computeSha256Hex,
  verifyBackupIntegrity,
  normalizeBackupToCollections,
  checkEmptyBackupGuard,
  computeExactSyncDiff,
  idbListSnapshots,
  EXACT_SYNC_PROTECTED_COLS
};

if (typeof window !== 'undefined') {
  window.ReviseErpBackup = api;
}

export default api;
