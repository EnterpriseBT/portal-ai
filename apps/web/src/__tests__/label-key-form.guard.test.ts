/**
 * Convention guard (#1481): a form that takes a label and a key for a
 * platform object puts the label first and gets the key from `useLabelKey`.
 *
 * Nine forms once each derived a key their own way (a `slugify`, a
 * `toSnakeCase`, a `keyFromName`), or not at all, and three put the key
 * first. This guard parses each web source file with the TypeScript
 * compiler and reads the field labels it renders.
 *
 * - A key-field label is a string literal, as a JSX `label` attribute or a
 *   call argument, whose text is "Key" or one word and "key" ("Entity key",
 *   "Normalized key").
 * - A label-field label is one in the same positions whose text is "Label",
 *   "Name", one word and either ("Axis name"), or "Source Field".
 *
 * Rules:
 * - K1: a file with a key-field label calls `useLabelKey`.
 * - K2: in such a file, the first label-field label comes before the first
 *   key-field label. A file with no label-field label isn't checked.
 * - K3: no web source hand-rolls a label-to-key function
 *   (`.replace(/[^a-z0-9]+/g`); core's `labelToKey` is the one derivation.
 *
 * EXEMPT entries name the rules they skip and why; a new entry needs a
 * reason as good. An entry whose file no longer trips its rule fails the
 * stale-exemption check.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

import ts from "typescript";

import { sourceFiles } from "./guard-source.util";

type Rule = "K1" | "K2" | "K3";

const here = dirname(fileURLToPath(import.meta.url));
const webSrc = join(here, "..");

const EXEMPT: Record<string, { rules: Rule[]; reason: string }> = {
  "components/EditColumnDefinitionDialog.component.tsx": {
    rules: ["K1", "K2"],
    reason:
      "edit form: an existing key never follows its label, so the label-first order a create form needs doesn't apply",
  },
  "components/EditFieldMappingDialog.component.tsx": {
    rules: ["K1"],
    reason: "edit form: an existing key never follows",
  },
  "modules/RegionEditor/BindingEditorPopover.component.tsx": {
    rules: ["K1"],
    reason:
      "binding key: a column binding's key is an override of its source column's default, and a pivot or cell-value key is read-only, derived from its name, since it has nowhere to store an override",
  },
  "components/RegisterToolpackDialog.component.tsx": {
    rules: ["K3"],
    reason: "slugs a tab label into a data-testid, not a platform key",
  },
};

const KEY_LABEL = /^(?:[A-Za-z]+ )?key$/i;
const NAME_LABEL = /^(?:[A-Za-z]+ )?(?:label|name)$/i;
const HAND_ROLLED_KEY = ".replace(/[^a-z0-9]+/g";

interface FieldLabel {
  kind: "key" | "label";
  pos: number;
}

/** Whether a node sits inside a JSX `{…}` expression. */
function insideJsx(node: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isJsxExpression(n)) return true;
  }
  return false;
}

/**
 * The field label a string literal renders: the value of a JSX `label`
 * attribute, or a capitalised argument to a call made inside JSX (a field
 * helper such as `field("key", "Entity key")`). A call outside JSX passes a
 * schema's message label (`keyField("Normalized key")`) or a field id
 * (`onChange("key", …)`), which renders nothing.
 */
function fieldLabelText(node: ts.Node): string | null {
  if (!ts.isStringLiteral(node) && !ts.isNoSubstitutionTemplateLiteral(node)) {
    return null;
  }
  const parent = node.parent;
  if (ts.isCallExpression(parent) && parent.arguments.includes(node as never)) {
    return /^[A-Z]/.test(node.text) && insideJsx(parent) ? node.text : null;
  }
  const attr = ts.isJsxExpression(parent) ? parent.parent : parent;
  if (ts.isJsxAttribute(attr) && attr.name.getText() === "label") {
    return node.text;
  }
  return null;
}

function classify(text: string): FieldLabel["kind"] | null {
  const trimmed = text.trim();
  if (KEY_LABEL.test(trimmed)) return "key";
  if (NAME_LABEL.test(trimmed) || /^source field$/i.test(trimmed)) {
    return "label";
  }
  return null;
}

/** The rules a file's source breaks, ignoring exemptions. */
function labelKeyViolations(source: string, fileName: string): Rule[] {
  const violations: Rule[] = [];
  if (source.includes(HAND_ROLLED_KEY)) violations.push("K3");
  if (!fileName.endsWith(".tsx")) return violations;

  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const labels: FieldLabel[] = [];
  let callsHook = false;
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "useLabelKey"
    ) {
      callsHook = true;
    }
    const text = fieldLabelText(node);
    const kind = text === null ? null : classify(text);
    if (kind) labels.push({ kind, pos: node.getStart(file) });
    ts.forEachChild(node, visit);
  };
  visit(file);

  const firstKey = labels.find((l) => l.kind === "key");
  if (!firstKey) return violations;
  if (!callsHook) violations.push("K1");
  const firstLabel = labels.find((l) => l.kind === "label");
  if (firstLabel && firstLabel.pos > firstKey.pos) violations.push("K2");
  return violations;
}

const files = sourceFiles(webSrc);
const found = new Map<string, Rule[]>(
  files.map((path) => [
    relative(webSrc, path),
    labelKeyViolations(readFileSync(path, "utf8"), path),
  ])
);

describe("label-key-form guard (#1481)", () => {
  it("scans the web source tree", () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it("every label + key form follows the label, label first, with no hand-rolled key", () => {
    const offenders = [...found].flatMap(([path, rules]) =>
      rules
        .filter((rule) => !EXEMPT[path]?.rules.includes(rule))
        .map((rule) => `${rule} ${path}`)
    );
    expect(offenders).toEqual([]);
  });

  it("every exemption still trips the rule it skips", () => {
    const stale = Object.entries(EXEMPT).flatMap(([path, { rules }]) =>
      rules
        .filter((rule) => !found.get(path)?.includes(rule))
        .map((rule) => `${rule} ${path}`)
    );
    expect(stale).toEqual([]);
  });

  it("every exemption gives a reason", () => {
    for (const { reason } of Object.values(EXEMPT)) {
      expect(reason.trim().length).toBeGreaterThan(10);
    }
  });

  it.each([
    [
      "a key field with no hook",
      `export const F = () => <TextField label="Key" />;`,
      ["K1"],
    ],
    [
      "a key field passed to a field helper, with no hook",
      `export const F = () => <>{field("key", "Entity key")}{field("label", "Entity label")}</>;`,
      ["K1", "K2"],
    ],
    [
      "the key before the label",
      `export const F = () => { useLabelKey({ resetToken: 1 }); return <><TextField label="Key" /><TextField label="Label" /></>; };`,
      ["K2"],
    ],
    [
      "a hand-rolled key derivation",
      `const k = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_");`,
      ["K3"],
    ],
  ])("catches %s", (_name, source, rules) => {
    expect(labelKeyViolations(source, "Sample.component.tsx")).toEqual(rules);
  });

  it.each([
    [
      "a form that follows the label",
      `export const F = () => { useLabelKey({ resetToken: 1 }); return <><TextField label="Label" /><TextField label={"Key"} /></>; };`,
    ],
    [
      "a form with only a name",
      `export const F = () => <TextField label="Name" />;`,
    ],
    [
      "a schema message label and a field id outside JSX",
      `const S = z.object({ key: keyField("Entity key") }); const f = () => onChange("key", "x");`,
    ],
    [
      "a key word that isn't a field label",
      `export const F = () => <Typography title="Key">Key</Typography>;`,
    ],
  ])("ignores %s", (_name, source) => {
    expect(labelKeyViolations(source, "Sample.component.tsx")).toEqual([]);
  });
});
