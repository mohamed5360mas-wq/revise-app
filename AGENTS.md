# AGENTS.md — Revise ERP Rules (v15.2+)
- **App:** Revise ERP (PWA — Vanilla HTML/CSS/JS + Firebase Firestore/Auth).
- **Git Safety:** NEVER push directly to `main`. Work ONLY on the active `dev-*` branch (currently `dev-v15.3.2`) and use a Pull Request.
- **No Secrets:** NEVER commit Apps Script URLs, tokens, passwords, or JSON backups.
- **Neutral Naming:** Until v15.3 private migration, use neutral technical names (`founder_scope`, `private_ledgers`) in code/comments.
- **Edits & Checks:** Use surgical edits on large files (`index.html`), NEVER truncate legacy code. Run `node --check` on modified JS before every commit. Bump `APP_VER` and `sw.js` cache ONLY in the final release task.
- **File Header:** Every modified `.js`, `index.html`, and `firestore.rules` MUST start with:
  `// ⛔ STOP AI: قبل تعديل سطر واحد، اقرأ ملف AGENTS.md بالكامل والتزم بجميع قواعده.`
- **Data Red Lines:**
  1. Append-only schema; NEVER delete/rename legacy fields. Register all collections & `normalizeRecord()` in `erp-schema.js` with `schemaVer`.
  2. Never double-count supplier payments (`سداد مورد`) into project direct costs.
  3. `site_inventory` tracks quantities & units ONLY (zero price/cost fields).
  4. Archived projects stay frozen; post-close adjustments go under `prior_project_adjustments` without distorting current-year profits.
  5. `personal_categories` & `personal_tx` are `founderOnly: true` and strictly isolated from company projects/profits.
  6. Photo Manager (`ZIP`): zero-read index, max 50/batch, delete from `receipts` only, block deleting photos linked to pending items or guarantees.
  7. Two-layer maintenance lock (`settings/maintenance` UI overlay + `firestore.rules` write block for non-founders).
- **Rules Sync:** Always update `firestore.rules` inside this repo FIRST.
- **Interactive Help Mandatory (`erp-help.js`):** Every new button, input field, setting, or screen MUST include its 4-part help entry (`إيه ده؟`, `إمتى تستخدمه؟`, `مثال من شغل المقاولات`, `خد بالك`) in `erp-help.js` within the same task.
- **White-Label Commercial Copy:** All new UI texts, help cards, and user-facing messages MUST use generic contracting language without hardcoding any specific company name; pull company details dynamically from settings.
- **End-of-Task Report (Arabic):** Always list modified files, `node --check` output, and a section titled `خطوات مطلوبة منك يدوياً الآن`.
