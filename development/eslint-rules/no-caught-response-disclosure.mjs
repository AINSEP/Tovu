const typedFields = new Set(['status', 'statusCode', 'code', 'kind']);
const refusalTypes = new Set(['ClientFacingError', 'RouteRefusal']);
const approvedFormatters = new Map([
  ['@jini-ai/core/errors/disclosure', new Set(['discloseIncident'])],
  ['@jini-ai/core', new Set(['describeRequestFailure'])],
]);

function nameOf(node) {
  return node?.name ?? node?.value;
}

function methodOf(node) {
  return node?.type === 'MemberExpression' ? nameOf(node.property) : nameOf(node);
}

function localBinding({ node, sourceCode }) {
  for (let scope = sourceCode.getScope(node); scope; scope = scope.upper) {
    const binding = scope.set.get(node.name);
    if (binding) return binding;
  }
  return undefined;
}

function caughtParameter(definition) {
  if (definition.type === 'CatchClause') return true;
  const callback = definition.node;
  const call = callback.parent;
  return definition.type === 'Parameter' && call?.type === 'CallExpression'
    && ((call.arguments[0] === callback && methodOf(call.callee) === 'catch')
      || (call.arguments[1] === callback && methodOf(call.callee) === 'then'));
}

function assignedValue({ node, binding }) {
  const prior = binding.references.filter(ref => ref.isWrite() && ref.identifier.range[0] < node.range[0]);
  return prior.at(-1)?.writeExpr;
}

function approvedCall({ callee, sourceCode }) {
  if (callee.type !== 'Identifier') return false;
  const definition = localBinding({ node: callee, sourceCode })?.defs[0];
  const statement = definition?.parent;
  return statement?.type === 'ImportDeclaration'
    && approvedFormatters.get(statement.source.value)?.has(nameOf(definition.node.imported)) === true;
}

function taintedIdentifier({ node, sourceCode, seen }) {
  const binding = localBinding({ node, sourceCode });
  if (!binding || seen.has(binding)) return false;
  if (binding.defs.some(caughtParameter)) return true;
  const value = assignedValue({ node, binding });
  return tainted({ node: value, sourceCode, seen: new Set([...seen, binding]) });
}

function taintedChildren({ node, sourceCode, seen }, keys) {
  return keys.flatMap(key => node[key] ?? []).some(child => tainted({ node: child, sourceCode, seen }));
}

function expectedRefusalField({ node, sourceCode }) {
  if (!typedFields.has(methodOf(node)) || node.object.type !== 'Identifier') return false;
  const variable = localBinding({ node: node.object, sourceCode });
  for (let child = node, parent = child.parent; parent; child = parent, parent = parent.parent) {
    if (parent.type !== 'IfStatement' || child !== parent.consequent) continue;
    const test = parent.test;
    if (test.type === 'BinaryExpression' && test.operator === 'instanceof' && refusalTypes.has(methodOf(test.right))
      && test.left.type === 'Identifier' && localBinding({ node: test.left, sourceCode }) === variable) return true;
  }
  return false;
}

function tainted(input) {
  const { node, sourceCode } = input;
  if (!node) return false;
  switch (node.type) {
    case 'Identifier': return taintedIdentifier(input);
    case 'MemberExpression': return !expectedRefusalField(input) && taintedChildren(input, ['object']);
    case 'CallExpression': return !approvedCall({ callee: node.callee, sourceCode }) && taintedChildren(input, ['callee', 'arguments']);
    case 'ConditionalExpression': return taintedChildren(input, ['consequent', 'alternate']);
    case 'Property': return taintedChildren(input, ['value']);
    default: return taintedChildren(input, [
      'properties', 'elements', 'argument', 'expression', 'expressions', 'left', 'right',
    ]);
  }
}

function outputCall({ callee }) {
  const method = methodOf(callee);
  if (/^(?:set[A-Z]\w*(?:Error|Message|Failure)|setError|sendSse|writeSse|writeFrame|sendFrame|postMessage|reply|notifyError|toastError)$/.test(method)) return true;
  if (callee.type !== 'MemberExpression') return false;
  const receiver = callee.object.type === 'CallExpression' ? callee.object.callee.object : callee.object;
  if (/^(?:res|response|reply|sse|stream|writer)$/i.test(methodOf(receiver)) && /^(?:json|send|write|end|error|event)$/.test(method)) return true;
  return /^(?:toast|notification)$/.test(methodOf(receiver)) && method === 'error';
}

function replyShape(node) {
  return node?.type === 'ObjectExpression' && node.properties.some(property =>
    /^(?:content|isError|error|errorMessage|message|ok)$/.test(nameOf(property.key)));
}

export default {
  meta: { type: 'problem', schema: [], messages: { disclosure: 'Project this caught failure through approved caller-facing copy.' } },
  create(context) {
    const { sourceCode } = context;
    const inspect = node => {
      if (tainted({ node, sourceCode, seen: new Set() })) context.report({ node, messageId: 'disclosure' });
    };
    return {
      CallExpression(node) { if (outputCall(node)) for (const argument of node.arguments) inspect(argument); },
      ReturnStatement(node) { if (replyShape(node.argument)) inspect(node.argument); },
      JSXExpressionContainer(node) { inspect(node.expression); },
    };
  },
};
