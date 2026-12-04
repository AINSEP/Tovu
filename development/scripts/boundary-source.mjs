import ts from 'typescript';
import { runtimeImportReferences } from '@jini-ai/devops/packaging/electron/typescript';

const { SyntaxKind } = ts;
const httpMethods = new Set(['all', 'get', 'use', 'post', 'put', 'patch', 'delete', 'head', 'options']);
const nativePackages = /^(?:node:)?(?:https?|sqlite|sqlite3|better-sqlite3)$/;

function visitTree({ node, visit }, _optional = {}) {
  visit(node);
  node.forEachChild(child => visitTree({ node: child, visit }));
}

function calledName(node) {
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return undefined;
}

function fromModule({ clause, moduleName }) {
  const imports = [];
  if (clause?.isTypeOnly) return imports;
  if (clause?.name) imports.push([clause.name.text, 'default', moduleName]);
  const bindings = clause?.namedBindings;
  if (bindings && ts.isNamespaceImport(bindings)) imports.push([bindings.name.text, '*', moduleName]);
  if (bindings && ts.isNamedImports(bindings)) {
    for (const binding of bindings.elements.filter(binding => !binding.isTypeOnly)) {
      imports.push([binding.name.text, (binding.propertyName ?? binding.name).text, moduleName]);
    }
  }
  return imports;
}

function expressBindings(statements) {
  const express = new Set(['express']);
  const routers = new Set(['Router']);
  for (const statement of statements) {
    if (!ts.isImportDeclaration(statement) || statement.moduleSpecifier.text !== 'express') continue;
    for (const [local, original] of fromModule({ clause: statement.importClause, moduleName: 'express' })) {
      if (original === 'Router') routers.add(local);
      if (original === 'default' || original === '*') express.add(local);
    }
  }
  for (const statement of statements.filter(ts.isVariableStatement)) {
    for (const declaration of statement.declarationList.declarations) {
      const value = declaration.initializer;
      if (!value || !ts.isCallExpression(value) || calledName(value.expression) !== 'require' || value.arguments[0]?.text !== 'express') continue;
      if (ts.isIdentifier(declaration.name)) express.add(declaration.name.text);
      if (ts.isObjectBindingPattern(declaration.name)) {
        for (const element of declaration.name.elements) {
          if ((element.propertyName ?? element.name).getText() === 'Router') routers.add(element.name.getText());
        }
      }
    }
  }
  return { express, routers };
}

function constructorKind({ expression, bindings }) {
  if (ts.isIdentifier(expression) && bindings.express.has(expression.text)) return 'app';
  if (ts.isIdentifier(expression) && bindings.routers.has(expression.text)) return 'router';
  if (ts.isPropertyAccessExpression(expression) && expression.name.text === 'Router'
    && bindings.express.has(calledName(expression.expression))) return 'router';
  const requireCall = ts.isPropertyAccessExpression(expression) ? expression.expression : expression;
  if (ts.isCallExpression(requireCall) && calledName(requireCall.expression) === 'require' && requireCall.arguments[0]?.text === 'express') {
    return ts.isPropertyAccessExpression(expression) && expression.name.text === 'Router' ? 'router' : 'app';
  }
  return undefined;
}

function mountName(node) {
  const name = calledName(node.expression);
  if (!ts.isPropertyAccessExpression(node.expression)) return name;
  const receiver = calledName(node.expression.expression);
  return receiver ? `${receiver}.${name}` : undefined;
}

function responderSignature(node) {
  if (calledName(node.expression) !== 'use') return undefined;
  const [first, second] = node.arguments;
  const responder = second ?? first;
  if (!responder) return undefined;
  const name = calledName(ts.isCallExpression(responder) ? responder.expression : responder);
  return second && ts.isStringLiteral(first) ? `${first.text}:${name}` : name;
}

function applicationCalls({ constructor, calls }, _optional = {}) {
  const scope = ts.findAncestor(constructor, node => ts.isFunctionLike(node));
  return scope ? calls.filter(call => call.pos >= scope.pos && call.end <= scope.end) : calls;
}

function mountMatches({ call, name }) {
  return mountName(call) === name || responderSignature(call) === name;
}

function validClosing({ variable, policy, calls }) {
  const mounts = calls.filter(call => mountName(call) === `${variable}.use`);
  const signatures = mounts.map(responderSignature);
  const positions = policy.closing.map(name => mounts[signatures.indexOf(name)]?.getStart() ?? -1);
  if (!positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1]))) return false;
  const earliestClosing = positions[0];
  const recognizedMounts = new Set(policy.after ?? []);
  for (const call of calls) {
    const [receiver, method] = (mountName(call) ?? '').split('.');
    if (call.getStart() <= earliestClosing) continue;
    if ([...recognizedMounts].some(name => mountMatches({ call, name }))) return false;
    if (receiver !== variable || !httpMethods.has(method)) continue;
    const responder = responderSignature(call);
    if (![...policy.closing, ...(policy.exclude ?? [])].includes(responder)) return false;
  }
  const allMountsFirst = [...recognizedMounts].every(name => calls.some(call => mountMatches({ call, name }) && call.getStart() < earliestClosing));
  const lastClosing = positions.at(-1);
  return allMountsFirst && (policy.before ?? []).every(name => calls.some(call => mountMatches({ call, name }) && call.getStart() > lastClosing));
}

function forwardsCaught({ statement, next, error }) {
  if (!ts.isExpressionStatement(statement) && !ts.isReturnStatement(statement)) return false;
  const expression = statement.expression;
  return expression && ts.isCallExpression(expression) && calledName(expression.expression) === next
    && expression.arguments[0]?.getText() === error;
}

function observesAsync({ callback }) {
  const next = callback.parameters[2]?.name.getText();
  const [attempt, ...other] = callback.body.statements ?? [];
  if (!next || !attempt || other.length || !ts.isTryStatement(attempt) || attempt.finallyBlock) return false;
  const caught = attempt.catchClause;
  const error = caught?.variableDeclaration?.name.getText();
  return Boolean(error && caught.block.statements.some(statement => forwardsCaught({ statement, next, error })));
}

function inspectExpress({ source, policy, calls, report }) {
  const bindings = expressBindings(source.statements);
  const owners = new Set(Object.keys(policy.http ?? {}));
  for (const call of calls) {
    const kind = constructorKind({ expression: call.expression, bindings });
    if (!kind) continue;
    const variable = ts.isVariableDeclaration(call.parent) ? call.parent.name.getText() : '<anonymous>';
    const owner = policy.http?.[variable];
    if (!owner || !owners.delete(variable)) report({ node: call, rule: 'http-ownership', detail: `Own or delegate this Express ${kind} (${variable}).` });
    else if (!owner.closing?.length && !owner.delegate?.trim()) report({ node: call, rule: 'http-ownership', detail: 'Name the terminal responder or enclosing composition.' });
    else if (owner.closing && !validClosing({ variable, policy: owner, calls: applicationCalls({ constructor: call, calls }) })) report({ node: call, rule: 'http-order', detail: `Check the closing route order for ${variable}.` });
  }
  for (const variable of owners) report({ node: source, rule: 'http-ownership', detail: `Remove stale Express composition entry ${variable}.` });
}

function boundHandler({ argument, bindings }, { visited = new Set() } = {}) {
  if (!ts.isIdentifier(argument)) return argument;
  const close = ts.findAncestor(argument, part => ts.isBlock(part) || ts.isSourceFile(part));
  const declared = bindings.find(entry => entry.name.text === argument.text && entry.parent.pos >= close.pos && entry.parent.end <= close.end);
  if (!declared || visited.has(declared)) return argument;
  if (ts.isFunctionDeclaration(declared)) return declared;
  return boundHandler({ argument: declared.initializer, bindings }, { visited: new Set([...visited, declared]) });
}

function inspectAsyncHandlers({ calls, report, policy, bindings }) {
  const receivers = new Set(['app', 'router', 'server', 'application', ...Object.keys(policy.http ?? {})]);
  for (const call of calls) {
    const [receiver, method] = (mountName(call) ?? '').split('.');
    if (!receivers.has(receiver) || !httpMethods.has(method)) continue;
    for (const argument of call.arguments) {
      const callback = boundHandler({ argument, bindings });
      if (!ts.isFunctionLike(callback) || !callback.body) continue;
      if (!callback.modifiers?.some(modifier => modifier.kind === SyntaxKind.AsyncKeyword) || observesAsync({ callback })) continue;
      report({ node: argument, rule: 'express-async', detail: 'Pass a handler through asyncRoute or explicitly forward its rejection.' });
    }
  }
}

function electronFetch(call, aliases) {
  if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'fetch') return false;
  const receiver = call.expression.expression;
  const owner = calledName(ts.isCallExpression(receiver) ? receiver.expression : receiver);
  return aliases.has(owner);
}

function inspectNative({ source, policy, calls, report }) {
  const permitted = new Set(policy.native ?? []);
  const electron = new Set(['net', 'session', 'fromPartition', 'defaultSession']);
  const accept = (node, dependency, line) => {
    if (!permitted.delete(dependency)) report({ node, line, rule: 'native-observability', detail: `Compose an observed adapter for ${dependency}.` });
  };
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    const moduleName = statement.moduleSpecifier.text;
    const imports = fromModule({ clause: statement.importClause, moduleName });
    if (nativePackages.test(moduleName)) {
      for (const [, name] of imports) accept(statement, `${moduleName}#${name}`);
      if (!statement.importClause) accept(statement, moduleName);
    }
    if (moduleName === 'electron') {
      for (const [local, original] of imports) if (electron.has(original)) electron.add(local);
    }
  }
  const references = runtimeImportReferences({ compiler: ts, file: source.fileName, source: source.text }, { tree: source });
  for (const ref of references) {
    if (ref.syntax !== 'import' && !ref.typeOnly && nativePackages.test(ref.specifier)) accept(source, ref.specifier, ref.line);
  }
  for (const call of calls.filter(call => electronFetch(call, electron))) accept(call, 'electron#fetch');
}

export function inspectBoundarySource({ file, text, policy }, _optional = {}) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const diagnostic = source.parseDiagnostics[0];
  if (diagnostic) throw new Error(`Cannot inspect ${file}: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`);
  const calls = [];
  const bindings = [];
  visitTree({ node: source, visit: node => {
    if (ts.isCallExpression(node)) calls.push(node);
    if ((ts.isFunctionDeclaration(node) || (ts.isVariableDeclaration(node) && node.initializer)) && node.name && ts.isIdentifier(node.name)) bindings.push(node);
  } });
  const findings = [];
  function report({ node, rule, detail, line }) {
    const start = node === source ? 0 : node.getStart(source);
    findings.push({ file, rule, value: 1, lines: [line ?? source.getLineAndCharacterOfPosition(start).line + 1], detail });
  }
  inspectExpress({ source, policy, calls, report });
  inspectAsyncHandlers({ calls, report, policy, bindings });
  inspectNative({ source, policy, calls, report });
  return findings;
}
