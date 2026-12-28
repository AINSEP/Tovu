# Chart provider boundaries

## Admin

The built admin already loads the reviewed Recharts browser bundle at runtime. It reads the admitted provider URLs from the server and uses the shared chart registry, including its table fallback. The reviewed build carries its runtime dependencies with it. Use this provider contract for additional reviewed first-party charts.

First-party review applies to the exact artifact version. Review the declared renderers, executable files, styles, runtime dependencies and licensing. Pin the approved version, declarations and file digests in the server admission record. A new version needs a new review. Missing or rejected providers fall back to the table. [Admin registry](../../apps/admin/src/integrations/chart-providers/use-chart-registry.hooks.ts) · [Bundled approval](../../apps/website/src/server/runtime/composition/charts-recharts-source.ts)

General plugin panels follow the existing sandboxed, cross-origin iframe decision. Package a panel's React runtime inside its frame and use the permission-checked, serializable message bridge for host actions. Sharing the host's React runtime through import maps or module federation gives code the privileges of its execution context and does not provide this boundary. [Plugin client isolation](../../ADS-memory/reports/architecture/ADR-025-plugin-client-js-isolation.md)

## Public pages

The target for a public chart is a server-rendered SVG from a shared ECharts provider. Render from the validated chart data available to that visitor. Deliver an accessible description and a data table for fallback. The public chart path should serve static markup without a React mount or browser chart provider.

The shared engine owns the server renderer and output validation. Verify a public page end to end with script loading disabled, representative labels and data, and an unavailable-provider fallback before exposing the feature. A public renderer and its admission review are pending.
