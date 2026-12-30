# TASKS_V15.3.md — Revise v15.3 Plan (Branch: dev-v15.3)
- [x] Task 1: Save permanent roadmap (`ROADMAP_V15.3_TO_V16.md`), update `AGENTS.md` to `dev-v15.3`, activate `personal_categories` & `personal_tx` in `erp-schema.js`, build independent Founder-only module `erp-private.js` (`founder_scope` / `private_ledgers`), and wire it into `index.html` & `erp-backup.js`.
- [ ] Task 2: Safe initial refactoring of `index.html` — extract inline `<style>` (~27.5 KB) into `erp-base.css` while preserving offline Cairo fonts, dark mode, and print/PDF styles.
- [ ] Task 3: Customizable WhatsApp templates (`waTemplates` in `settings/company` + `firestore.rules` sync + Copy Text button) & expanded Arabic UTF-8 BOM CSV export.
- [ ] Task 4: Print & PDF upgrades (`invoiceFooter` legal footer + print-any-screen PDF button with company header).
- [ ] Task 5: Create `EMERGENCY_RUNBOOK.md`, run final `node --check` & Actions verification, bump `APP_VER` to `15.3`, and update `sw.js` cache assets.
