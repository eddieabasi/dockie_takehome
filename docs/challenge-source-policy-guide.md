# Challenge Source Policy Guide (summary)

Upstream maritime sources are **not interchangeable**. Each source carries explicit policy metadata:

- `name`, `source_class`, `automation_safety`, `business_safe_default`, `role`, `health_expectation`, `fallback_behavior`

## Source classes

- **open_data** — clear reuse terms; eligible for product use with provenance + freshness monitoring.
- **public_api_terms** — automatable but terms/quotas/fragility; rate-limit, monitor, degrade gracefully.
- **noncommercial_or_license_limited** — research-only optional enrichment; not a hidden production dependency.
- **analyst_reference_only** — human-in-the-loop; avoid silent machine dependency.

## Automation safety

`high` | `moderate` | `fragile_scraper` | `validation_required` | `human_in_loop`

## Operational rules

1. Persist **raw** payloads before normalization.
2. Record capture time, source identity, fetch method.
3. Never let **stale** data silently overwrite **fresher** trusted state.
4. Parser failures should **degrade source health**, not disappear silently.
5. UI/API should expose **evidence, provenance, and freshness**.
