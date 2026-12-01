import { describe, test } from 'node:test';
import { RuleTester, type Rule } from 'eslint';
import rule from '../effect-resource-cleanup.mjs';

RuleTester.describe = describe;
RuleTester.it = test;
for (const legacy of [false, true]) {
  new RuleTester().run(`effect-resource-cleanup (${legacy ? 'getSourceCode fallback' : 'sourceCode only'})`, {
    ...rule,
    create(context: Rule.RuleContext) {
      // Exercise both API generations with ESLint's real parser and report pipeline.
      return rule.create(Object.create(context, {
        sourceCode: { value: legacy ? undefined : context.sourceCode },
        getSourceCode: { value: legacy ? () => context.sourceCode : undefined },
      }));
    },
  }, {
    valid: [
      'useEffect(() => { const socket = new WebSocket("/events"); return () => socket.close(); }, []);',
      'useEffect(() => { /* leak-lint-ignore: tab-lifetime connection */ new EventSource("/events"); }, []);',
      'otherEffect(() => { new EventSource("/events"); });',
      'React["useEffect"](() => { new WebSocket("/events"); });',
      '(getEffect())(() => { new WebSocket("/events"); });',
      'useEffect(); useEffect(subscribe);',
      'useEffect(() => subscribe(), []);',
      'useEffect(() => { const subscribe = () => { const socket = new WebSocket("/events"); return () => socket.close(); }; return subscribe(); }, []);',
      'useEffect(() => { const subscribe = function () { new EventSource("/events"); return dispose; }; return subscribe(); }, []);',
      'React.useEffect(function () { const timer = window.setInterval(tick, 1000); return function () { clearInterval(timer); }; }, []);',
      'useEffect(() => { const holes = [, 1]; target.addEventListener("change", handler); return () => target.removeEventListener("change", handler); }, []);',
      'useEffect(() => { const noop = () => {}; const timer = setInterval(tick, 1000); return () => clearInterval(timer); }, []);',
      'useEffect(() => { const config = { callback: () => 1 }; new OtherResource(); target["listen"](); return; }, []);',
      'useEffect(() => { new resources.OtherResource(); }, []);',
    ],
    invalid: [
      {
        code: 'useEffect(() => { new WebSocket("/events"); return () => clearInterval(timer); }, []);',
        errors: [{ messageId: 'unmatchedCleanup', data: { kind: 'WebSocket', closeText: '.close(' } }],
      },
      {
        code: 'useEffect(() => new WebSocket("/events"), []);',
        errors: [{ messageId: 'missingCleanup', data: { kind: 'WebSocket', closeText: '.close(', closeVerb: 'closed' } }],
      },
      {
        code: 'React.useEffect(function () { new EventSource("/events"); return; }, []);',
        errors: [{ messageId: 'missingCleanup', data: { kind: 'EventSource', closeText: '.close(', closeVerb: 'closed' } }],
      },
      {
        code: 'useEffect(() => { window.setInterval(tick, 1000); return dispose; }, []);',
        errors: [{ messageId: 'missingCleanup', data: { kind: 'setInterval', closeText: 'clearInterval(', closeVerb: 'cleared' } }],
      },
      {
        code: 'useEffect(() => { setInterval(tick, 1000); return null; }, []);',
        errors: [{ messageId: 'missingCleanup', data: { kind: 'setInterval', closeText: 'clearInterval(', closeVerb: 'cleared' } }],
      },
      {
        code: 'useEffect(() => { target.addEventListener("change", handler); return () => socket.close(); }, []);',
        errors: [{ messageId: 'unmatchedCleanup', data: { kind: 'addEventListener', closeText: '.removeEventListener(' } }],
      },
      {
        code: 'useEffect(() => { const start = () => setInterval(tick, 1000); start(); }, []);',
        errors: [{ messageId: 'missingCleanup', data: { kind: 'setInterval', closeText: 'clearInterval(', closeVerb: 'cleared' } }],
      },
      {
        code: '/* leak-lint-ignore: another effect owns this comment */ useEffect(() => { new EventSource("/events"); }, []);',
        errors: [{ messageId: 'missingCleanup', data: { kind: 'EventSource', closeText: '.close(', closeVerb: 'closed' } }],
      },
      {
        code: 'useEffect(() => { new EventSource("/events"); new WebSocket("/socket"); setInterval(tick, 1000); target.addEventListener("change", handler); }, []);',
        errors: [
          { messageId: 'missingCleanup', data: { kind: 'EventSource', closeText: '.close(', closeVerb: 'closed' } },
          { messageId: 'missingCleanup', data: { kind: 'WebSocket', closeText: '.close(', closeVerb: 'closed' } },
          { messageId: 'missingCleanup', data: { kind: 'setInterval', closeText: 'clearInterval(', closeVerb: 'cleared' } },
          { messageId: 'missingCleanup', data: { kind: 'addEventListener', closeText: '.removeEventListener(', closeVerb: 'closed' } },
        ],
      },
    ],
  });
}
