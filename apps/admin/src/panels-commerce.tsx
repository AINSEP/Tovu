/**
 * @file The Commerce group of `panels.tsx`'s admin sections. Every row is a `soon` placeholder that
 * still previews as a real link; split out so the panel registry stays one readable file.
 */
import type { TovuAdminPanel } from "./panel-contracts";

/** Orders, Products, Subscriptions and Billing, in sidebar order. */
export const COMMERCE_PANELS: readonly TovuAdminPanel[] = [
  {
    id: "orders",
    description: "Review customer orders and their status.",
    // No screen yet — `soon: true` + `Placeholder`, the same shape `skills`/`newsletter` use
    // for a genuinely unbuilt-but-real nav entry. `p_store__orders` exists as a
    // table (`Jini packages/commerce/src/store/store-plugin.ts`) but there is no admin API or screen for it yet, so it renders the
    // plain single-page placeholder rather than `PlaceholderTabs` — there is no named sub-list
    // (Stripe/PayPal, GitHub/AWS) to preview the way `payments`/`deployment` do. `soonPreviewable`
    // is still set, by owner decision: every row in Commerce previews as a real, clickable link
    // rather than a disabled one, so the section doesn't read as some rows working and others not.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="orders" agentHandle="orders" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Orders",
      group: "Commerce",
      soon: true,
      icon: '<rect x="3" y="2" width="10" height="14" rx="1.5"/><path d="M6 6h4M6 9h4"/><path d="M12 11.5l1.5 1.5 2.5-3"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "products",
    description: "Manage products and their catalog details.",
    // Same shape and reasoning as `orders` above: `p_store__products` exists as a table with rows
    // in it (`Jini packages/commerce/src/store/store-plugin.ts`), but no admin API or screen exists yet.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="products" agentHandle="products" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Products",
      group: "Commerce",
      soon: true,
      icon: '<path d="M9 2l6 3.2v7.6l-6 3.2-6-3.2V5.2L9 2z"/><path d="M3 5.2L9 8.4l6-3.2M9 8.4v7"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "subscriptions",
    description: "Review and manage customer subscriptions.",
    // Same `soon` + `Placeholder` shape as `orders`/`products` above, but the most speculative of
    // the four — worth being honest about rather than implying parity. Products has 3 seeded rows,
    // a public `routes/site/products.ts`, and a storefront theme actually serving them; Orders has 0
    // rows but a real, wired path to get them (`Jini packages/commerce/src/store/store-plugin.ts`'s `checkout()`, called from
    // `routes/site/store.ts`'s buy action — unexercised, not unbuilt). `member_tiers`/
    // `member_subscriptions` (referenced by `payments`'s own comment above) are one level further
    // back: `SqliteMemberTierRepo`/`SqliteMemberSubscriptionRepo` (`apps/website/src/features/members/repo.sqlite.ts`)
    // implement full CRUD against them, but nothing in the app calls those methods — no route, no
    // plugin, no admin API. Verified via `grep` for their method names outside that one file and its
    // tests: no hits. This is the recurring-billing counterpart to Payments' provider configuration,
    // but with no reachable code path yet, not just an empty table waiting for traffic.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="subscriptions" agentHandle="subscriptions" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Subscriptions",
      group: "Commerce",
      soon: true,
      icon: '<path d="M9 3a6 6 0 015.2 3M15 3v3.5H11.5"/><path d="M9 15a6 6 0 01-5.2-3M3 15v-3.5H6.5"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
  {
    id: "billing",
    description: "Review billing settings and payment information.",
    // Distinct from Payments and Subscriptions, which are both about money coming IN: Payments is
    // provider configuration (the `lipay` plugin's Stripe/PayPal wiring) and Subscriptions is the
    // recurring charges levied against members. Billing is this workspace's own account — what the
    // operator pays to run the site. `soonPreviewable` matches the owner decision recorded on
    // `orders` above: every Commerce row previews as a real clickable link, so the section never
    // reads as some rows working and others not.
    render: ({ Placeholder, useAdminLocaleHook }) => <Placeholder sectionId="billing" agentHandle="billing" useAdminLocaleHook={useAdminLocaleHook} />,
    nav: {
      label: "Billing",
      group: "Commerce",
      soon: true,
      icon: '<path d="M4 2.5h10v13l-2-1.5-1.5 1.5L9 14l-1.5 1.5L6 14l-2 1.5z"/><path d="M6.5 6h5M6.5 9h5"/>',
    },
    // Reachable via `agent-pages.ts`'s flipped default like every other panel here — there is
    // nothing built yet for an agent to DO on this screen, but landing here to report that back
    // ("payments isn't set up yet") is itself useful, and is exactly the discoverability gap a
    // `false` default would reintroduce.
  },
];
