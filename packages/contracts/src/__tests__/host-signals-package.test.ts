import assert from "node:assert/strict";
import test from "node:test";

// Exercise the published entry point: source-only imports cannot catch an incorrect package export.
import {
  CORE_HOST_SIGNAL_FALLBACK,
  LEGACY_DEPLOYMENT_ADVICE,
  evaluateHostSignals,
  selectCoreHostSignalDeclaration,
  type HostSignal,
  type HostSignalDeclaration,
} from "@tovu/contracts/host-signals";

const advice = "Set TOVU_RUNTIME_MODE=production (fly.toml and docker-compose.yml already do).";
const legacySignals: readonly HostSignal[] = [
  { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { hosted: true, trustProxyHops: 1, nativeToolsRestricted: true } },
  { env: "FLY_MACHINE_ID", facts: { nativeToolsRestricted: true } },
  { env: "FLY_ALLOC_ID", facts: { nativeToolsRestricted: true } },
];

test("the package exports the exact, deeply frozen legacy security fallback and warning", () => {
  assert.equal(LEGACY_DEPLOYMENT_ADVICE, advice);
  assert.deepEqual(CORE_HOST_SIGNAL_FALLBACK, { signals: legacySignals, deploymentAdvice: advice });
  assert.equal(Object.isFrozen(CORE_HOST_SIGNAL_FALLBACK), true);
  assert.equal(Object.isFrozen(CORE_HOST_SIGNAL_FALLBACK.signals), true);
  for (const signal of CORE_HOST_SIGNAL_FALLBACK.signals) {
    assert.equal(Object.isFrozen(signal), true, signal.env);
    assert.equal(Object.isFrozen(signal.facts), true, signal.env);
  }
});

test("the package preserves fallback identity and deployment advice when discovery is absent", () => {
  const declaration = selectCoreHostSignalDeclaration({});
  assert.equal(declaration, CORE_HOST_SIGNAL_FALLBACK);
  assert.deepEqual(evaluateHostSignals({ env: {}, declaration }), {
    hosted: false,
    nativeToolsRestricted: false,
    trustProxyHops: undefined,
    labels: [],
    deploymentAdvice: advice,
  });
});

test("the package accepts reordered complete declarations with extra signals and product advice", () => {
  const declaration: HostSignalDeclaration = {
    signals: [
      { env: "EDGE_PROXY", label: "Edge", facts: { trustProxyHops: 2 } },
      { env: "FLY_ALLOC_ID", facts: { nativeToolsRestricted: true } },
      { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { nativeToolsRestricted: true, hosted: true, trustProxyHops: 1 } },
      { env: "FLY_MACHINE_ID", facts: { nativeToolsRestricted: true } },
    ],
    deploymentAdvice: "Check the edge configuration.",
  };
  const selected = selectCoreHostSignalDeclaration({ declaration }, {});
  assert.equal(selected, declaration);
  assert.deepEqual(evaluateHostSignals({ env: { EDGE_PROXY: "enabled" }, declaration: selected }), {
    hosted: false,
    nativeToolsRestricted: false,
    trustProxyHops: 2,
    labels: ["Edge"],
    deploymentAdvice: "Check the edge configuration.",
  });
});

test("the package restores the whole fallback when any legacy signal is missing", () => {
  for (const missing of ["FLY_APP_NAME", "FLY_MACHINE_ID", "FLY_ALLOC_ID"]) {
    const declaration = {
      signals: legacySignals.filter(signal => signal.env !== missing),
      deploymentAdvice: "Incomplete plugin advice.",
    };
    assert.equal(selectCoreHostSignalDeclaration({ declaration }), CORE_HOST_SIGNAL_FALLBACK, missing);
  }
  assert.equal(selectCoreHostSignalDeclaration({ declaration: { signals: [] } }), CORE_HOST_SIGNAL_FALLBACK);
});

test("the package rejects duplicate ownership even when every legacy security signal is present", () => {
  for (const duplicated of legacySignals) {
    const declaration = { signals: [...legacySignals, { ...duplicated }] };
    assert.equal(selectCoreHostSignalDeclaration({ declaration }), CORE_HOST_SIGNAL_FALLBACK, duplicated.env);
  }
});

test("the package rejects a changed legacy label or security fact without another guard masking it", () => {
  const alteredSignals: readonly HostSignal[] = [
    { env: "FLY_APP_NAME", label: "Other host", facts: { hosted: true, trustProxyHops: 1, nativeToolsRestricted: true } },
    { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { hosted: true, nativeToolsRestricted: true } },
    { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { hosted: true, trustProxyHops: 2, nativeToolsRestricted: true } },
    { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { hosted: false, trustProxyHops: 1, nativeToolsRestricted: true } },
    { env: "FLY_APP_NAME", label: "Fly.io (FLY_APP_NAME)", facts: { hosted: true, trustProxyHops: 1, nativeToolsRestricted: false } },
    { env: "FLY_MACHINE_ID", facts: { nativeToolsRestricted: true, hosted: true } },
    { env: "FLY_MACHINE_ID", facts: { hosted: true } },
    { env: "FLY_ALLOC_ID", facts: { nativeToolsRestricted: false } },
  ];
  for (const altered of alteredSignals) {
    const declaration = { signals: legacySignals.map(signal => signal.env === altered.env ? altered : signal) };
    assert.equal(selectCoreHostSignalDeclaration({ declaration }), CORE_HOST_SIGNAL_FALLBACK, JSON.stringify(altered));
  }
});

test("the package retains legacy string truthiness and ignores empty, missing and undeclared env values", () => {
  for (const value of ["0", " ", "false", "site"]) {
    assert.deepEqual(evaluateHostSignals({ env: { FLY_APP_NAME: value }, declaration: CORE_HOST_SIGNAL_FALLBACK }), {
      hosted: true,
      nativeToolsRestricted: true,
      trustProxyHops: 1,
      labels: ["Fly.io (FLY_APP_NAME)"],
      deploymentAdvice: advice,
    }, JSON.stringify(value));
  }
  for (const value of [undefined, ""]) {
    assert.deepEqual(evaluateHostSignals({
      env: { FLY_APP_NAME: value, UNDECLARED_HOST: "enabled" }, declaration: CORE_HOST_SIGNAL_FALLBACK,
    }), {
      hosted: false,
      nativeToolsRestricted: false,
      trustProxyHops: undefined,
      labels: [],
      deploymentAdvice: advice,
    }, JSON.stringify({ value }));
  }
});

test("the package treats machine and allocation hints as restrictions without hosting or proxy trust", () => {
  for (const name of ["FLY_MACHINE_ID", "FLY_ALLOC_ID"]) {
    assert.deepEqual(evaluateHostSignals({
      env: { [name]: "0", FLY_APP_NAME: "" }, declaration: CORE_HOST_SIGNAL_FALLBACK,
    }), {
      hosted: false,
      nativeToolsRestricted: true,
      trustProxyHops: undefined,
      labels: [],
      deploymentAdvice: advice,
    }, name);
  }
});

test("the package returns no host hints or advice for an empty declaration", () => {
  assert.deepEqual(evaluateHostSignals({ env: { FLY_APP_NAME: "site" }, declaration: { signals: [] } }, {}), {
    hosted: false,
    nativeToolsRestricted: false,
    trustProxyHops: undefined,
    labels: [],
  });
});

test("the package retains zero proxy hops and empty metadata while explicit false facts grant nothing", () => {
  const declaration: HostSignalDeclaration = {
    signals: [{ env: "DIRECT_HOST", label: "", facts: { trustProxyHops: 0, hosted: false, nativeToolsRestricted: false } }],
    deploymentAdvice: "",
  };
  assert.deepEqual(evaluateHostSignals({ env: { DIRECT_HOST: "yes" }, declaration }), {
    hosted: false,
    nativeToolsRestricted: false,
    trustProxyHops: 0,
    labels: [""],
    deploymentAdvice: "",
  });
});

test("the package deduplicates agreeing proxy hints and drops trust when another matched hint conflicts", () => {
  const declaration: HostSignalDeclaration = {
    signals: [
      { env: "PROXY_A", label: "Proxy A", facts: { trustProxyHops: 2, hosted: false, nativeToolsRestricted: false } },
      { env: "PROXY_B", label: "Proxy B", facts: { trustProxyHops: 2, hosted: true } },
      { env: "RESTRICTED", facts: { nativeToolsRestricted: true } },
      { env: "PROXY_C", label: "Proxy C", facts: { trustProxyHops: 3 } },
    ],
  };
  const env = { PROXY_B: "yes", RESTRICTED: "yes", PROXY_A: "yes" };
  assert.deepEqual(evaluateHostSignals({ env, declaration }), {
    hosted: true,
    nativeToolsRestricted: true,
    trustProxyHops: 2,
    labels: ["Proxy A", "Proxy B"],
  });
  assert.deepEqual(evaluateHostSignals({ env: { ...env, PROXY_C: "yes" }, declaration }), {
    hosted: true,
    nativeToolsRestricted: true,
    trustProxyHops: undefined,
    labels: ["Proxy A", "Proxy B", "Proxy C"],
  });
});
