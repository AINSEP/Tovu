# Commerce capability inventory

This inventory pairs evidence from the [public API research](shopify_specs/index.md) and the [open-source module research](medusa_specs/index.md). Each row describes a capability to evaluate and a contract to check if it enters scope.

| Capability | Evidence | Contract to check |
| --- | --- | --- |
| Catalog and merchandising | [Products, variants and collections](shopify_specs/tovu-interpretation/commerce-primitives.md), [catalog module](medusa_specs/commerce/product-catalog-module.md) | Products group variants and options. Published catalog reads expose only eligible products and variants. |
| Product attributes and reusable records | [Custom data](shopify_specs/tovu-interpretation/custom-data-model.md), [module links](medusa_specs/runtime/query-graph-and-linking.md) | Validate a value against its field definition and restrict linked records to the caller's scope. |
| Inventory and availability | [Inventory module](medusa_specs/commerce/inventory-module.md) | Track stock by location. Concurrent reservations cannot allocate the same final unit. Cancelled reservations release stock. |
| Prices, promotions and tax | [Pricing](medusa_specs/commerce/pricing-module.md), [promotions](medusa_specs/commerce/promotion-module.md), [tax](medusa_specs/commerce/tax-module.md) | Resolve eligibility and currency server-side. Recalculate and display totals before the buyer commits. |
| Storefront and merchant APIs | [Storefront and Admin API boundaries](shopify_specs/tovu-interpretation/two-api-pattern.md), [HTTP surfaces](medusa_specs/runtime/http-surfaces.md) | Allow published reads and scoped cart operations on the storefront. Require merchant authorization for catalog changes. |
| Cart and checkout | [Commerce primitives](medusa_specs/commerce/commerce-primitives.md), [checkout extensions](shopify_specs/tovu-interpretation/extensibility-boundaries.md) | Revalidate stock and totals when converting a cart to an order. A retried checkout creates at most one order. |
| Payments | [Payment module](medusa_specs/commerce/payment-module.md) | Model authorize, capture and refund separately. Duplicated or reordered callbacks do not apply a payment twice. |
| Orders, fulfillment and returns | [Order lifecycle](medusa_specs/commerce/order-lifecycle-module.md), [fulfillment](medusa_specs/commerce/fulfillment-module.md) | Track payment and fulfillment independently. Support partial fulfillment and reconcile cancellations or returns with stock and refunds. |
| Merchant editing and extension points | [Merchant editing](shopify_specs/tovu-interpretation/merchant-editing-model.md), [providers and links](medusa_specs/extensibility/plugins-providers-and-links.md) | Validate typed settings and preview changes. Require explicit scopes and eligible placements for extensions. |
| Events and asynchronous workflows | [Webhooks and events](shopify_specs/tovu-interpretation/webhooks-and-events.md), [workflow compensation](medusa_specs/runtime/workflow-compensation-and-rollback.md) | Verify delivery authenticity, deduplicate event IDs and retry safely. Record or compensate for completed steps when a later step fails. |

## Evidence gaps

The [capture checklist](shopify_specs/TODO.md) and the [coverage audit](shopify_specs/coverage-audit.md) track outstanding evidence, including the Storefront schema comparison, extension scaffolds, merchant workflows, webhook delivery and failure cases. Confirm plan eligibility per checkout placement and custom-app function using the public references in the checklist before relying on either. Development-store captures require an account. Keep raw captures separate from interpretation and update the index and coverage audit after each capture pass.
