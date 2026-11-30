import ts from "typescript";

type Callable = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction;

function callableNode({ node }: { node: ts.Node | undefined }, _optional = {}): Callable | undefined {
  if (node && (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node))) return node;
  return undefined;
}

function sourceChecker({ ast }: { ast: ts.SourceFile }, _optional = {}): ts.TypeChecker {
  // Bind only this source: pin inspection must never import/execute browser fixtures or read dependencies.
  const host: ts.CompilerHost = {
    getSourceFile: (name) => name === ast.fileName ? ast : undefined,
    getDefaultLibFileName: () => "",
    writeFile: () => {},
    getCurrentDirectory: () => "/",
    getDirectories: () => [],
    fileExists: (name) => name === ast.fileName,
    readFile: (name) => name === ast.fileName ? ast.text : undefined,
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
  };
  return ts.createProgram([ast.fileName], { noLib: true, noResolve: true }, host).getTypeChecker();
}

function returnedExpressions({ fn }: { fn: Callable }, _optional = {}): Array<ts.Expression | undefined> {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const expressions: Array<ts.Expression | undefined> = [];
  const visit = (node: ts.Node): void => {
    if (callableNode({ node })) return;
    if (ts.isReturnStatement(node)) expressions.push(node.expression);
    else ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return expressions;
}

function resolveCallable(
  { expression, checker, seen = new Set() }: { expression: ts.Expression; checker: ts.TypeChecker; seen?: Set<ts.Node> },
  _optional = {},
): Callable | undefined {
  if (seen.has(expression)) throw new Error(`Recursive bug-pin registration binding in ${expression.getSourceFile().fileName}`);
  const next = new Set(seen).add(expression);
  const callable = callableNode({ node: expression });
  if (callable) return callable;
  if (ts.isParenthesizedExpression(expression)) return resolveCallable({ expression: expression.expression, checker, seen: next });
  if (ts.isIdentifier(expression)) {
    return resolveIdentifier({ expression, checker, seen: next });
  }
  if (ts.isCallExpression(expression)) {
    const factory = resolveCallable({ expression: expression.expression, checker, seen: next });
    if (!factory) return undefined;
    const expressions = returnedExpressions({ fn: factory });
    const returned = expressions.map((value) => value && resolveCallable({ expression: value, checker, seen: next }))
      .filter((fn): fn is Callable => !!fn);
    if (returned.length > 0 && expressions.length > 1) throw new Error(`Ambiguous bug-pin registration factory in ${expression.getSourceFile().fileName}`);
    return returned[0];
  }
  return undefined;
}

function resolveIdentifier(
  { expression, checker, seen }: { expression: ts.Identifier; checker: ts.TypeChecker; seen: Set<ts.Node> }, _optional = {},
): Callable | undefined {
  const declaration = checker.getSymbolAtLocation(expression)?.valueDeclaration;
  const callable = callableNode({ node: declaration });
  if (callable) return callable;
  if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
    return resolveCallable({ expression: declaration.initializer, checker, seen });
  }
  return undefined;
}

function declarationTitles({ wrapper, checker }: { wrapper: ts.CallExpression; checker: ts.TypeChecker }, _optional = {}): string[] {
  const titles: string[] = [];
  const active = new Set<Callable>();
  const enter = ({ fn }: { fn: Callable }, _optional = {}): void => {
    if (active.has(fn)) throw new Error(`Recursive bug-pin registration in ${wrapper.getSourceFile().fileName}`);
    active.add(fn);
    if (fn.body) visit(fn.body);
    active.delete(fn);
  };
  const visit = (node: ts.Node): void => {
    if (callableNode({ node })) return;
    if (!ts.isCallExpression(node)) { ts.forEachChild(node, visit); return; }
    const name = node.expression.getText();
    const callback = callableNode({ node: node.arguments.at(-1) });
    if (/^test(?:\.(?:skip|fixme|only))?$/.test(name) && callback && node.arguments.length > 1) {
      titles.push(node.arguments[0].getText());
    } else if (/^test\.describe(?:\.(?:serial|parallel|skip|fixme|only))?$/.test(name) && callback) {
      enter({ fn: callback });
    } else if (!/^test(?:\.|$)/.test(name)) {
      const fn = resolveCallable({ expression: node.expression, checker });
      if (fn) enter({ fn });
    }
    // A test/hook callback runs later. Counting declarations in it would certify uncollected bodies.
  };
  visit(wrapper);
  return titles;
}

/** Static declaration ownership, including extracted helpers; Playwright remains the execution authority. */
export function inspectBugPinDeclarations(
  { source, name }: { source: string; name: string }, _optional = {},
): { wrappers: number; titles: string[] } {
  const ast = ts.createSourceFile(`/${name}`, source, ts.ScriptTarget.Latest, true);
  const checker = sourceChecker({ ast });
  const wrappers: ts.CallExpression[] = [];
  const title = `Bug pin: ${name.replace(/\.spec\.ts$/, "")}`;
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^test\.describe(?:\.(?:serial|parallel))?$/.test(node.expression.getText())
      && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === title) wrappers.push(node);
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return { wrappers: wrappers.length, titles: wrappers.flatMap((wrapper) => declarationTitles({ wrapper, checker })) };
}
