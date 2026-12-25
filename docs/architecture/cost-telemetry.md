# Feature cost telemetry and budget alerts

Attribute cost to the feature that initiated the billed provider operation. Start with admin assistant, visitor assistant, and media generation. Use stable feature identifiers so a provider switch leaves the feature's time series intact.

| Field | Meaning |
| --- | --- |
| Feature and operation | Fixed labels assigned by the owning module, such as visitor assistant and generation. |
| Provider and model | The provider and model that did the billed work, when the billing source supplies them. Keep them optional. |
| Billing scope | The site or account that owns the budget. Keep its identifier in the internal accounting record. |
| Amount and currency | The actual reported charge and explicit currency. A missing amount is unknown. A reported zero is a known zero. |
| Billing identity and time | The provider's billing reference when available and the time of the billed operation. Use a stable internal operation key otherwise. |

Record one settled charge per billed operation. Deduplicate replayed reports by billing identity, while counting separately billed retries as separate operations. A run summary is for inspection and should not add a second charge if its requests already contributed accounting rows. Sum only amounts in the budget's configured currency. Track reported-cost coverage alongside the sum so unknown charges are visible.

## Budget alert behavior

A budget specifies a billing scope, an optional feature filter, an amount and currency, a reset period, and a notification destination. Warn when reported spend crosses a configured warning amount and alert when it reaches the limit. The current totals are a lower bound while billed operations have unknown costs.

Deduplicate notifications by budget, reporting period and threshold. Keep retrying failed deliveries against the same notification identity. Include the current period, scope, feature, reported spend, threshold and missing-cost coverage. Alert delivery does not control provider execution.

Assistant run telemetry sums available costUsd snapshots and can omit unreported charges. It cannot establish settlement or identify individual bills. Ingest settled charges from a billing source that identifies each operation and use run totals only for comparison. Begin enforcement of notification thresholds only after reconciling the accounting total with provider billing for a sample window. Provider billing reconciliation and configured thresholds are separate from per-run tracing, which can be sampled.
