import type { FieldDescriptor, FormDefinitionRecord } from "@jini-ai/cms/forms";

type Rule = { field: string; op: "equals" | "notEquals" | "empty" | "notEmpty"; value?: string };
export type Condition = { match: "all" | "any"; rules: Rule[] };
const attribute = "data-show-when";

export class InvalidCondition extends Error {
  readonly field: string;
  constructor(field: string, reason: string) {
    super(reason);
    this.field = field;
  }
}

function invalid(field: string): never {
  const reason = "Use all or any with valid field conditions and no circular references.";
  throw new InvalidCondition(field, reason);
}

function validRule(rule: Rule, ids: Set<string>) {
  if (!ids.has(rule?.field)) return false;
  if (rule.op === "empty" || rule.op === "notEmpty") return true;
  return (rule.op === "equals" || rule.op === "notEquals") && typeof rule.value === "string";
}

function decode(raw: string, field: string, ids: Set<string>): Condition {
  let condition: Condition;
  try { condition = JSON.parse(raw); } catch { return invalid(field); }
  return validateCondition(condition, field, ids);
}

export function validateCondition(condition: Condition, field: string, ids: Set<string>): Condition {
  if (!["all", "any"].includes(condition?.match)) return invalid(field);
  if (!Array.isArray(condition.rules) || !condition.rules.length) return invalid(field);
  if (!condition.rules.every(rule => validRule(rule, ids))) return invalid(field);
  return condition;
}

// Controllers come first, even when a form's visual order puts the dependent first.
export function conditions(fields: readonly FieldDescriptor[]) {
  const ordered = new Map<string, Condition>();
  const ids = new Set(fields.map(field => field?.id));
  const visiting = new Set<string>();
  const raw = new Map(fields.map(field => [field?.id, field?.attributes?.[attribute]]));
  function visit(id: string) {
    const value = raw.get(id);
    if (value === undefined || ordered.has(id)) return;
    if (visiting.has(id)) return invalid(id);
    visiting.add(id);
    const condition = decode(value, id, ids);
    for (const rule of condition.rules) visit(rule.field);
    visiting.delete(id);
    ordered.set(id, condition);
  }
  for (const id of ids) visit(id);
  return ordered;
}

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

export function visibleDefinition(definition: FormDefinitionRecord, body: Record<string, unknown>) {
  const rules = conditions(definition.fields);
  if (!rules.size) return definition;
  const hidden = new Set<string>();
  for (const [id, condition] of rules) {
    if (matches(condition, key => Object.hasOwn(body, key) ? answers(body[key]) : [])) continue;
    hidden.add(id);
    // The submission owner copies this request-local body after calling its definitionView.
    delete body[id];
  }
  return { ...definition, fields: definition.fields.filter(field => !hidden.has(field.id)) };
}

// Without script every control can be filled in. Requiredness stays with the server.
export function conditionalFields(fields: readonly FieldDescriptor[]) {
  return fields.map(field => field?.attributes?.[attribute] === undefined ? field : { ...field, required: false });
}

export function formBehavior(html: string, fields: readonly FieldDescriptor[]) {
  const rules = conditions(fields);
  if (!rules.size) return html;
  const data = JSON.stringify([...rules]).replaceAll("<", "\\u003c");
  return html + `<script>(function(test,conditions){
    const script=document.currentScript;
    const form=script.closest("form") || script.previousElementSibling;
    if(!form || form.tagName!=="FORM") return;
    const controls=Array.from(form.querySelectorAll("[data-tovu-field]"));
    const hidden=new Set();
    function update(){
      // FormData omits disabled inputs. Restore only controls hidden by the previous pass
      // so a reappearing controller supplies its retained answer to downstream rules.
      for(const control of hidden) control.disabled=false;
      hidden.clear();
      const answers=new FormData(form);
      for(const [id,condition] of conditions){
        const show=test(condition,key=>answers.getAll(key).map(v=>typeof v==="string"?v:v.name));
        if(!show) answers.delete(id);
        for(const control of controls.filter(el=>el.getAttribute("data-tovu-field")===id)){
          if(!show && !control.disabled){
            hidden.add(control);
            control.disabled=true;
          }
          const row=control.closest("fieldset") || control.parentElement;
          if(row && row!==form) row.hidden=!show;
        }
      }
    }
    form.addEventListener("input",update);
    form.addEventListener("change",update);
    form.addEventListener("reset",()=>setTimeout(update,0));
    update();
  })(${matches.toString()},${data});</script>`;
}
