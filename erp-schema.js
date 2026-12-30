// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.
// ============================================================
// Revise v15.2 — erp-schema.js (Central Append-Only Schema Registry)
// Neutral naming for v15.3 readiness: founder_scope / private_ledgers
// ============================================================

export const SCHEMA_VER = 1;

export const SETTINGS_DOCS = Object.freeze({
  company: {
    id: 'company',
    founderOnly: false,
    description: 'بيانات الشركة وإعدادات الدوام'
  },
  maintenance: {
    id: 'maintenance',
    founderOnly: false, // يُقرأ من الجميع لإظهار شاشة الصيانة
    founderOnlyWrite: true, // التفعيل والتعطيل للمؤسس فقط (Task 2)
    stub: true,
    defaults: {
      enabled: false,
      message: '',
      updatedAt: null,
      updatedBy: '',
      schemaVer: SCHEMA_VER
    }
  }
});

// الحقول الممنوعة تماماً داخل site_inventory (كميات ووحدات فقط بدون أسعار/تكاليف)
export const SITE_INVENTORY_FORBIDDEN_FIELDS = Object.freeze([
  'price', 'unitPrice', 'cost', 'unitCost', 'amount', 'total', 'totalCost', 'rate', 'vatAmt'
]);

const num0 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const str0 = (v) => (v === undefined || v === null ? '' : String(v));

const bool0 = (v) => Boolean(v);

const arr0 = (v) => (Array.isArray(v) ? v : []);

// سجل المجموعات الـ 23 الحالية (append-only) + إضافات v15.2 (stubs)
export const COLLECTIONS = Object.freeze({
  // --- المجموعات الـ 23 الحالية في الكود بدون حذف أو إعادة تسمية أي حقل ---
  accounts: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', projectId: 'general', hiddenFromStaff: false, archived: false }
  },
  audit_logs: {
    legacy: true,
    founderOnly: false,
    defaults: { action: '', col: '', docId: '', tsMs: 0, by: '', byName: '' }
  },
  bank_accounts: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', openingBalance: 0, startDate: '2000-01-01', isDefault: false, active: true },
    numericFields: ['openingBalance']
  },
  checks: {
    legacy: true,
    founderOnly: false,
    defaults: { amount: 0, dueDate: '', status: 'pending', direction: 'out', bankAccountId: '', note: '' },
    numericFields: ['amount']
  },
  daily_reports: {
    legacy: true,
    founderOnly: false,
    defaults: { projectId: '', txDate: '', summary: '', workersCount: 0, receiptId: '' },
    numericFields: ['workersCount']
  },
  equipment_rentals: {
    legacy: true,
    founderOnly: false,
    defaults: { projectId: '', name: '', qty: 0, rate: 0, rateUnit: 'day', startDate: '', endDate: '', paidAmount: 0 },
    numericFields: ['qty', 'rate', 'paidAmount']
  },
  fixed_expenses: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', amount: 0, dueDay: 1, active: true, paidMonths: [] },
    numericFields: ['amount', 'dueDay']
  },
  private_ledger: {
    // الخزينة الخاصة الحالية للمؤسس (مربوطة اختيارياً مع treasury_entries: owner_draw / owner_fund)
    legacy: true,
    founderOnly: true,
    scope: 'founder_scope',
    ledgerGroup: 'private_ledgers',
    defaults: { type: 'in', amount: 0, note: '', txDate: '' },
    numericFields: ['amount']
  },
  project_contracts: {
    legacy: true,
    founderOnly: false,
    defaults: { projectId: '', clientName: '', contractValue: 0, items: [], guarantees: [] },
    numericFields: ['contractValue']
  },
  project_site_boq: {
    legacy: true,
    founderOnly: false,
    defaults: { projectId: '', items: [] }
  },
  project_statements: {
    legacy: true,
    founderOnly: false,
    defaults: { projectId: '', status: 'draft', grossAmount: 0, netAmount: 0, items: [] },
    numericFields: ['grossAmount', 'netAmount']
  },
  projects: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', category: 'active', isFavorite: false, visible: true, archived: false }
  },
  quantity_requests: {
    legacy: true,
    founderOnly: false,
    defaults: { projectId: '', status: 'pending', qty: 0, unit: '', itemName: '', receiptId: '' },
    numericFields: ['qty']
  },
  receipts: {
    legacy: true,
    founderOnly: false,
    defaults: { imageData: '', createdBy: '', workerId: null }
  },
  redo_snapshots: {
    legacy: true,
    founderOnly: false,
    defaults: { col: '', docId: '', expiresAtMs: 0 }
  },
  settings: {
    legacy: true,
    founderOnly: false,
    docs: SETTINGS_DOCS,
    defaults: {}
  },
  subcontractors: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', projectId: '', retentionPct: 0, retentionReleasedAmt: 0, items: [], materialDeductions: [] },
    numericFields: ['retentionPct', 'retentionReleasedAmt']
  },
  supplier_invoices: {
    legacy: true,
    founderOnly: false,
    defaults: { supplierId: '', projectId: '', kind: 'invoice', amount: 0, vatAmt: 0, costGroup: 'خامات', txDate: '' },
    numericFields: ['amount', 'vatAmt']
  },
  suppliers: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', phone: '', note: '' }
  },
  tenders: {
    legacy: true,
    founderOnly: false,
    defaults: { title: '', status: 'draft', marginPct: 0, wastePct: 0, vatPct: 0, items: [] },
    numericFields: ['marginPct', 'wastePct', 'vatPct']
  },
  transactions: {
    legacy: true,
    founderOnly: false,
    defaults: {
      projectId: 'general',
      accountId: '',
      workerId: '',
      createdBy: '',
      type: 'out',
      category: 'general',
      amount: 0,
      qty: 0,
      unitPrice: 0,
      status: 'pending',
      deleted: false,
      txDate: '',
      note: ''
    },
    numericFields: ['amount', 'qty', 'unitPrice']
  },
  treasury_entries: {
    legacy: true,
    founderOnly: false,
    defaults: { kind: '', direction: 'out', bankAccountId: '', bankAccountName: '', amount: 0, txDate: '', note: '' },
    numericFields: ['amount']
  },
  users: {
    legacy: true,
    founderOnly: false,
    defaults: { name: '', role: 'worker', active: true, canAddExpenses: true, assignedProjects: [], allowedUsers: [], permissions: {}, defaultDailyRate: 0 },
    numericFields: ['defaultDailyRate']
  },

  // --- إضافات v15.2 الجديدة (Schema Registry & Stubs فقط — بدون شاشات حالياً) ---
  site_inventory: {
    legacy: false,
    founderOnly: false,
    stub: true,
    quantitiesOnly: true,
    forbiddenFields: SITE_INVENTORY_FORBIDDEN_FIELDS,
    defaults: {
      projectId: '',
      itemName: '',
      unit: '',
      qty: 0,
      minQty: 0,
      note: '',
      linkedBoqItemId: '',
      linkedQtyRequestId: '',
      updatedBy: ''
    },
    numericFields: ['qty', 'minQty']
  },
  uiPrefs: {
    legacy: false,
    founderOnly: false,
    stub: true,
    keyedByUid: true,
    defaults: {
      shortcuts: [],
      hiddenScreens: [],
      compactHome: true
    }
  },
  personal_categories: {
    legacy: false,
    founderOnly: true,
    scope: 'founder_scope',
    ledgerGroup: 'private_ledgers',
    isolatedFromCompany: true,
    defaults: {
      name: '',
      kind: 'expense',
      icon: '📌',
      archived: false
    }
  },
  personal_tx: {
    legacy: false,
    founderOnly: true,
    scope: 'founder_scope',
    ledgerGroup: 'private_ledgers',
    isolatedFromCompany: true,
    defaults: {
      categoryId: '',
      categoryName: '',
      type: 'out',
      amount: 0,
      txDate: '',
      note: ''
    },
    numericFields: ['amount']
  }
});

/**
 * تطبيع أي سجل (قديم أو جديد) بدون حذف أو تغيير أي حقل قديم.
 * يمنع ظهور NaN أو undefined في الحقول الرقمية والمتوقعة ويحافظ على schemaVer.
 */
export function normalizeRecord(collectionName, rawDoc) {
  const src = (rawDoc && typeof rawDoc === 'object') ? rawDoc : {};
  const meta = COLLECTIONS[collectionName] || null;
  const out = {};

  // نسخ كافة الحقول القديمة كما هي مع تحويل أي undefined إلى null/قيمة آمنة فقط دون حذف المفاتيح
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined) continue;
    if (typeof v === 'number' && !Number.isFinite(v)) {
      out[k] = 0;
    } else {
      out[k] = v;
    }
  }

  if (meta && meta.defaults) {
    for (const [k, defVal] of Object.entries(meta.defaults)) {
      const cur = out[k];
      if (cur === undefined || cur === null) {
        if (typeof defVal === 'number') out[k] = defVal;
        else if (typeof defVal === 'boolean') out[k] = defVal;
        else if (Array.isArray(defVal)) out[k] = [...defVal];
        else if (defVal && typeof defVal === 'object') out[k] = { ...defVal };
        else out[k] = str0(defVal);
      } else if (typeof defVal === 'number') {
        out[k] = num0(cur);
      } else if (typeof defVal === 'boolean') {
        out[k] = bool0(cur);
      } else if (Array.isArray(defVal)) {
        out[k] = arr0(cur);
      } else if (typeof defVal === 'string') {
        out[k] = str0(cur);
      }
    }
  }

  if (meta && Array.isArray(meta.numericFields)) {
    for (const nf of meta.numericFields) {
      out[nf] = num0(out[nf]);
    }
  }

  // ضمان عدم وجود حقول أسعار/تكاليف داخل site_inventory
  if (meta && meta.quantitiesOnly) {
    for (const f of SITE_INVENTORY_FORBIDDEN_FIELDS) {
      if (f in out) delete out[f];
    }
  }

  // ضمان وجود schemaVer صالح دون الكتابة فوق قيمة أعلى محفوظة
  const existingVer = Number(out.schemaVer);
  out.schemaVer = (Number.isFinite(existingVer) && existingVer > 0) ? existingVer : SCHEMA_VER;

  return out;
}

/**
 * وسم أي سجل جديد برقم schemaVer دون حذف أو تعديل أي حقل.
 */
export function withSchemaVer(record) {
  const src = (record && typeof record === 'object') ? record : {};
  const ver = Number(src.schemaVer);
  return {
    ...src,
    schemaVer: (Number.isFinite(ver) && ver > 0) ? ver : SCHEMA_VER
  };
}

export function getCollectionMeta(collectionName) {
  return COLLECTIONS[collectionName] || null;
}

export function isFounderOnlyCollection(collectionName) {
  return Boolean(COLLECTIONS[collectionName] && COLLECTIONS[collectionName].founderOnly === true);
}

export function getAllCollectionNames() {
  return Object.keys(COLLECTIONS);
}

const api = {
  SCHEMA_VER,
  SETTINGS_DOCS,
  SITE_INVENTORY_FORBIDDEN_FIELDS,
  COLLECTIONS,
  normalizeRecord,
  withSchemaVer,
  getCollectionMeta,
  isFounderOnlyCollection,
  getAllCollectionNames
};

if (typeof window !== 'undefined') {
  window.ReviseSchema = api;
}

export default api;
