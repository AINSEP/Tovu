function methodOf(node) {
  return node?.property?.name ?? node?.property?.value ?? node?.name;
}

function timerOrSubscriber({ callee }) {
  // ipcMain.handle owns and awaits the returned promise. ipcMain.on follows the emitter contract.
  return /^(?:setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame|addEventListener|on|once|subscribe)$/.test(methodOf(callee));
}

function observedChain(node) {
  let last = node;
  while (last.parent?.type === 'MemberExpression' && last.parent.parent?.type === 'CallExpression') {
    last = last.parent.parent;
  }
  if (methodOf(last.callee) === 'catch' && last.arguments.length > 0) return true;
  const parent = last.parent;
  if (parent?.type === 'UnaryExpression' && parent.operator === 'void') return false;
  return parent?.type !== 'ExpressionStatement';
}

export default {
  meta: { type: 'problem', schema: [], messages: {
    callback: 'Register a synchronous callback that hands work to an observed task owner.',
    cleanup: 'Observe the promise returned by finally, including a cleanup rejection.',
  } },
  create(context) {
    return {
      CallExpression(node) {
        const method = methodOf(node.callee);
        if (method === 'finally' && !observedChain(node)) context.report({ node, messageId: 'cleanup' });
        if (!timerOrSubscriber(node)) return;
        for (const argument of node.arguments) {
          if (argument.async === true) context.report({ node: argument, messageId: 'callback' });
        }
      },
    };
  },
};
