type Rule = { field: string; op: "equals" | "notEquals" | "empty" | "notEmpty"; value?: string };
export type Condition = { match: "all" | "any"; rules: Rule[] };
// This pure predicate is sent to the browser too. Keep it independent of module state.
export function matches(condition: Condition, values: (id: string) => string[]) {
  const results = condition.rules.map(rule => {
    const answers = values(rule.field);
    const empty = answers.every(value => !value.trim());
    switch (rule.op) {
      case "empty": return empty;
      case "notEmpty": return !empty;
      case "equals": return answers.includes(rule.value ?? "");
      case "notEquals": return !answers.includes(rule.value ?? "");
    }
  });
  return condition.match === "all" ? results.every(Boolean) : results.some(Boolean);
}

export function answers(value: unknown): string[] {
  if (value == null || value === false) return [];
  if (value === true) return ["on"];
  return Array.isArray(value) ? value.map(String) : [String(value)];
}
