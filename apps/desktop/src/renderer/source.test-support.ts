import assert from 'node:assert/strict';
import { compileFunction } from 'node:vm';
import ts from 'typescript';
import React from 'react';

/** Execute a private function's actual source without importing the whole Electron UI. */
export function sourceFunction({ source, name }: { source: string; name: string }, { bindings = {} }: { bindings?: Record<string, unknown> } = {}): any {
  const file = ts.createSourceFile('renderer.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const declaration = file.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name);
  assert.ok(declaration, `missing function ${name}`);
  const code = ts.transpileModule(declaration.getText(file).replace(/^export\s+/, ''), {
    fileName: 'renderer.tsx',
    compilerOptions: { target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  const globals = { React, ...bindings };
  // Only the parsed repository declaration is compiled; bindings stay function parameters.
  return compileFunction(`${code}\nreturn ${name};`, Object.keys(globals))(...Object.values(globals));
}

/** Walk the elements actually returned by a component, including private child components. */
export function elements({ node }: { node: any }, _options: Record<string, never> = {}): any[] {
  if (Array.isArray(node)) return node.flatMap((child) => elements({ node: child }));
  if (!React.isValidElement(node)) return [];
  const element = node as React.ReactElement<any>;
  if (typeof element.type === 'function') return elements({ node: (element.type as (props: typeof element.props) => React.ReactNode)(element.props) });
  return [element, ...elements({ node: element.props.children })];
}
