import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

function readCitations(doc: string) {
  const source = readFileSync(doc, "utf8");
  return Array.from(source.matchAll(/\[[^\]\n]+\]\(([^\s)]+)\)/g), ([, link]) => link)
    .filter((link) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(link))
    .map((link) => {
      const [target, fragment] = link.split("#", 2);
      return { doc, link, file: path.resolve(path.dirname(doc), target), name: fragment?.startsWith("export-") ? fragment.slice(7) : undefined };
    });
}

function hasExport(checker: ts.TypeChecker, module: ts.Symbol, name: string): boolean {
  const symbol = checker.getExportsOfModule(module).find((entry) => entry.name === name);
  if (!symbol) return false;
  const declaration = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
  return Boolean(declaration.declarations?.length);
}

export function checkCitations(docs: readonly string[]): string[] {
  const citations = docs.flatMap(readCitations);
  const modules = citations.filter(({ file, name }) => name !== undefined && existsSync(file));
  const program = ts.createProgram(modules.map(({ file }) => file), {
    module: ts.ModuleKind.NodeNext,
    jsx: ts.JsxEmit.Preserve,
    allowJs: true,
    skipLibCheck: true,
  });
  const checker = program.getTypeChecker();
  return citations.flatMap(({ doc, link, file, name }) => {
    if (!existsSync(file)) return [`${doc}: missing path ${link}`];
    if (name === undefined) return [];
    const source = program.getSourceFile(file);
    const module = source && checker.getSymbolAtLocation(source);
    if (module && hasExport(checker, module, name)) return [];
    return [`${doc}: missing export ${link}`];
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const directory = path.resolve(import.meta.dirname, "../../docs/architecture");
  const docs = readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".md"))
    .map((file) => path.join(directory, file));
  const errors = checkCitations(docs);
  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
