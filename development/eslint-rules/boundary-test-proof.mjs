const nameOf = node => node?.property?.name ?? node?.name;

function testCallback(node) {
  const callee = node.callee;
  return ['test', 'it'].includes(nameOf(callee)) || (callee.type === 'CallExpression' && nameOf(callee.callee) === 'each'
    && ['test', 'it'].includes(callee.callee.object?.name));
}

function assertCall(node) {
  const callee = node.callee;
  if (callee.name === 'assert' || callee.name === 'expect') return true;
  return callee.object?.name === 'assert' || callee.object?.object?.name === 'assert';
}

function insideCondition({ node, body }) {
  for (let current = node; current && current !== body; current = current.parent) {
    if (['IfStatement', 'ConditionalExpression', 'SwitchCase', 'LogicalExpression'].includes(current.parent?.type)) return true;
  }
  return false;
}

function sourceOnly({ assertions, body, sourceCode }) {
  const text = sourceCode.getText(body);
  return /\b(?:readFileSync|readFile|sourceOf)\(/.test(text)
    && assertions.every(node => /(?:assert\.(?:match|doesNotMatch|equal|ok)|expect\().*\b(?:source|text|contents?|code)\b/i.test(sourceCode.getText(node)));
}

function inspectTest({ node, context }) {
  const body = node.arguments.at(-1)?.body;
  if (!body) return;
  const assertions = [];
  const early = [];
  const sourceCode = context.sourceCode;
  function visit(part) {
    if (part.type === 'CallExpression' && assertCall(part)) assertions.push(part);
    if (part.type === 'ReturnStatement' && !part.argument && insideCondition({ node: part, body })) early.push(part);
    for (const key of sourceCode.visitorKeys[part.type] ?? []) {
      for (const child of [part[key]].flat().filter(Boolean)) visit(child);
    }
  }
  visit(body);
  for (const part of early) context.report({ node: part, messageId: 'earlyReturn' });
  if (assertions.length && assertions.every(part => insideCondition({ node: part, body }))) {
    context.report({ node, messageId: 'conditional' });
  }
  const label = node.arguments[0]?.value;
  if (typeof label === 'string' && assertions.length && /\b(?:responds?|recovers?|returns?|sends?|delivers?|records?)\b/i.test(label)
    && sourceOnly({ assertions, body, sourceCode })) context.report({ node, messageId: 'source' });
}

function rejectsWithoutMatcher({ callee, arguments: args }) {
  if (callee.object?.name !== 'assert' || nameOf(callee) !== 'rejects') return false;
  const matcher = args[1];
  return !matcher || typeof matcher.value === 'string' || matcher.type === 'TemplateLiteral';
}

function unassertedVitestRejection({ node }) {
  return nameOf(node) === 'rejects' && node.parent?.type !== 'MemberExpression'
    && node.object.type === 'CallExpression' && nameOf(node.object.callee) === 'expect';
}

export default {
  meta: { type: 'problem', schema: [], messages: {
    rejection: 'Assert the rejection kind, code, or original error.',
    conditional: 'Make at least one behavioral assertion on every test path.',
    earlyReturn: 'Fail or explicitly skip when a required test prerequisite is absent.',
    source: 'Use runtime behavior to support this scenario claim.',
  } },
  create(context) {
    return {
      CallExpression(node) {
        if (testCallback(node)) inspectTest({ node, context });
        if (rejectsWithoutMatcher(node)) context.report({ node, messageId: 'rejection' });
      },
      MemberExpression(node) {
        if (unassertedVitestRejection({ node })) context.report({ node, messageId: 'rejection' });
      },
    };
  },
};
