import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import sonarjs from 'eslint-plugin-sonarjs';
import { sonarRules, sonarSkippedRules } from '../../sonarjs/policy.mjs';

test('every installed SonarJS rule is reported or has an explicit exclusion reason', () => {
  const installed = Object.keys(sonarjs.rules);
  assert.equal(installed.length > 0, true);
  for (const name of installed) {
    const rule = sonarRules[`sonarjs/${name}`];
    const severity = Array.isArray(rule) ? rule[0] : rule;
    assert.equal(severity, name in sonarSkippedRules ? 'off' : 'warn', name);
  }
  for (const [name, reason] of Object.entries(sonarSkippedRules)) {
    assert.equal(installed.includes(name), true, name);
    assert.equal(reason.trim().length > 0, true, name);
  }
  assert.deepEqual(sonarRules['sonarjs/no-duplicate-string'], ['warn', { threshold: 5 }]);
  assert.deepEqual(sonarRules['sonarjs/no-nested-functions'], ['warn', { threshold: 4 }]);
  assert.deepEqual(sonarRules['sonarjs/max-switch-cases'], ['warn', 30]);
  assert.deepEqual(sonarRules['sonarjs/cognitive-complexity'], ['warn', 15]);
});

test('policy preserves options and disabled severities across supported upstream config shapes', async () => {
  // Only the third-party catalog is substituted. Import the real policy through Node's resolver
  // so numeric/off compatibility is exercised without rewriting or mocking the policy itself.
  const url = new URL('../../sonarjs/policy.mjs?severity-contract', import.meta.url).href;
  const external = {
    configs: { recommended: { rules: {
      'sonarjs/zero': 0, 'sonarjs/off': 'off', 'sonarjs/off-options': [0, { enabled: false }],
      'sonarjs/error': 'error', 'sonarjs/options': [2, { limit: 7 }],
    } } },
    rules: {
      zero: { meta: { docs: { recommended: true } } },
      off: { meta: { docs: { recommended: true } } },
      'off-options': { meta: { docs: { recommended: true } } },
      error: { meta: { docs: { recommended: true } } },
      options: { meta: { docs: { recommended: true } } },
      extra: { meta: { docs: { recommended: false } } },
      'function-name': { meta: { docs: { recommended: true } } },
    },
  };
  const catalog = `data:text/javascript,${encodeURIComponent(`export default ${JSON.stringify(external)};`)}`;
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier === 'eslint-plugin-sonarjs' && context.parentURL === url) return { url: catalog, shortCircuit: true };
    return nextResolve(specifier, context);
  } });
  try {
    const { sonarRules: rules } = await import(url);
    assert.deepEqual(rules, {
      'sonarjs/zero': 'off', 'sonarjs/off': 'off', 'sonarjs/off-options': 'off',
      'sonarjs/error': ['warn'], 'sonarjs/options': ['warn', { limit: 7 }],
      'sonarjs/extra': 'warn', 'sonarjs/function-name': 'off',
      'sonarjs/no-duplicate-string': ['warn', { threshold: 5 }],
      'sonarjs/no-nested-functions': ['warn', { threshold: 4 }],
      'sonarjs/max-switch-cases': ['warn', 30], 'sonarjs/cognitive-complexity': ['warn', 15],
    });
  } finally { hooks.deregister(); }
});
