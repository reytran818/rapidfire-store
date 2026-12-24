---
name: lab-data-honesty
description: Use when touching potency, THC/CBD, effects, terpenes, COA or batch data anywhere - the Lab data admin page, the COA reader, the listing assistant, imports, product pages, search, recommendations, emails. Says what may be stored, shown and inferred (nothing is invented), how placeholder zeros are treated, and how to check that a surface honours it.
---

# Lab data honesty

Rule of the store: lab data is read from certificates or entered by staff, then saved by a person. The store shows nothing rather than guess.
Detail lives in `CLAUDE.md` sections "Lab data", "AI lab-certificate (COA) reader" and "Listing assistant"; decisions in `DECISIONS.md`
("Lab certificates are read by AI, but only staff save lab data"). This is the checklist form.

## What is lab data and where it lives

Columns on `strain_profile` (module `src/modules/strain`): potency unit (percent|mg), THC/CBD percentages or mg per unit/total, total
cannabinoids, lab name, tested date, batch id, `coa_url`, `data_source` (manual|bulk_upload|coa_ai), `updated_by`, `lab_updated_at`. Rules are pure
and tested in `src/lib/lab-data`. Staff write through the admin Lab data page, the product widget, CSV/XLSX import (preview, apply, roll back) or the COA reader preview.

## Rules

1. **Never invent.** No defaults, no inference, no AI-written effects, no strain-type-to-effect mapping, no THCa x 0.877, no converting mg/g to percent or to per-unit.
2. **A zero with no `data_source`, `coa_url` or `lab_tested_at` means not entered** (`isPlaceholderZero`). `potency_level` (mild/medium/high) is imported and not lab-verified. Every surface treats these as absent.
3. **Package label potency is not lab data.** The listing assistant shows it only as `lab_suggestions` with `source: "package_label"`, `verified: false`; its create/apply bodies refuse lab fields.
4. **A person saves.** The COA reader returns a preview; only ticked values save. `data_source` is `coa_ai` only if every value is exactly what the reader proposed, else `manual`. A printed `coa_url` is never ticked by default; staff open it and tick it; the host is shown.
5. **ND or below LOQ is never 0.** Rounding to the 2 stored decimals comes with a note. Terpenes: detected only, vocabulary terms only, top 10. Effects and strain type are never taken from a certificate.
6. **Public exposure is an allow-list** (`PUBLIC_STRAIN_PROFILE_FIELDS`). `updated_by`, `data_source`, `lab_batch_id`, `legacy_id`, `batch_id`, `potency_level` stay out of store responses.
7. **Downstream surfaces degrade honestly.** Search sorts "strong" by THC only when at least 10 products and half the catalog have real THC; effect words are never filters until effect data exists. Rails and emails carry no potency or effect claims. Copy may state a lab value only for that exact product with real data (`california-cannabis-copy`).
8. **Warnings are for humans.** Failed safety panel or not-a-COA is critical (apply needs acknowledgement); old COA, batch mismatch, flower THC over 40 percent, edible over 10 mg per serving or 100 mg per package are flagged to staff and counsel, not auto-corrected.
9. **Limits**: AI features are off without `ANTHROPIC_API_KEY`; budgets, call deadlines and idempotency keys live in the shared client. Do not raise caps, add models or send anything but the certificate file. Certificate and product images are re-encoded with metadata and GPS dropped.

## Check a surface

For any page, route or email that shows potency, effects, terpenes or a lab link: (a) take a product with a placeholder zero and confirm nothing renders; (b) take one with
real data and confirm the exact values and units render; (c) confirm no internal column leaks in the response; (d) confirm no sentence implies an effect. Record the product ids used
(ids only) and remove any test edits afterwards (the import roll back restores only untouched fields).
