import type { LocalGroup } from "./componentLibrary.ts";
import { isolatedProps, type RenderProps } from "./componentWorkbench.ts";
import { providerKey } from "./previewContext.ts";
import type { ComponentPropSpec } from "../types/index.ts";

export interface ExampleNode {
  exportKey: string;
  props: RenderProps;
  children: (string | ExampleNode)[];
}

export function simpleExampleProp(spec: ComponentPropSpec) {
  const type = spec.propType?.replace(/\s*\|\s*(undefined|null)\b/g, "").trim();
  return !!spec.options?.length || /^(string|boolean|number|(React\.)?ReactNode)$/.test(type);
}

// A shared name alone does not imply the compound API of a shadcn module.
export function exampleRecipe({ root, parts }: LocalGroup) {
  return parts.length || ["Badge", "Button", "Label", "Progress"].includes(root.name) ? root.name : "";
}

export function buildExample(group: LocalGroup, values: Record<string, string>): { tree: ExampleNode } | { issue: string } {
  const { root, parts } = group;
  const { name } = root;
  const text = (key: string, fallback: string) => values[key] || fallback;
  const list = ["first", "second", "third"];
  let issue = "";
  function node(suffix: string, props: RenderProps, ...children: ExampleNode["children"]): ExampleNode {
    const entry = suffix ? parts.find(item => item.name === name + suffix && item.filePath === root.filePath) : root;
    if (!entry) issue ||= `Falta a parte ${name}${suffix} no módulo.`;
    const childSpec = entry?.props.find(spec => spec.name === "children");
    if (children.length && childSpec && !simpleExampleProp(childSpec)) {
      issue ||= "O componente exige uma composição especial para os filhos.";
    }
    const missing = entry?.props.find(spec => spec.required &&
      !(spec.name === "children" ? children.length : Object.hasOwn(props, spec.name)));
    if (missing) issue ||= simpleExampleProp(missing) ? `Preencha a propriedade ${missing.name}.` :
      `A propriedade ${missing.name} exige dados complexos.`;
    return { exportKey: entry ? providerKey(entry) : "", props, children };
  }
  const inputs: Record<string, string> = Object.create(null);
  for (const spec of root.props) {
    if (spec.name === "children" || !Object.hasOwn(values, spec.name) || values[spec.name] === "") continue;
    if (!simpleExampleProp(spec)) return { issue: `A propriedade ${spec.name} exige dados complexos.` };
    inputs[spec.name] = values[spec.name];
  }
  // Recipes can satisfy required props, so check presence only on the final tree.
  const props = isolatedProps(inputs, [], root.props.map(spec => ({ ...spec, required: false })));
  if (!props) return { issue: "Confira os valores das propriedades." };
  const content = text("children", "");
  function compose(attrs: RenderProps): ExampleNode {
    switch (exampleRecipe(group)) {
      case "Accordion":
        return node("", group.base === "radix" ? { type: "single", collapsible: true, ...attrs } : attrs, node("Item", { value: "first" },
          node("Trigger", {}, text("title", "Informações gerais")),
          node("Content", {}, text("description", content || "Detalhes do projeto."))));
      case "Avatar":
        return node("", attrs, node("Fallback", {}, text("fallback", content || "LM")));
      case "Alert":
        return node("", attrs, node("Title", {}, text("title", "Atenção")),
          node("Description", {}, text("description", content || "Revise os detalhes.")));
      case "Card":
        return node("", attrs, node("Header", {}, node("Title", {}, text("title", "Resumo"))),
          node("Content", {}, content || "Detalhes"));
      case "Select":
        return node("", attrs, node("Trigger", {}, node("Value", { placeholder: text("placeholder", "Selecione uma opção") })),
          node("Content", {}, ...list.map((value, i) => node("Item", { value }, "Opção " + (i + 1)))));
      case "Tabs":
        return node("", { defaultValue: "first", ...attrs }, node("List", {}, ...list.map((value, i) =>
          node("Trigger", { value }, text("tab" + (i + 1), "Aba " + (i + 1))))));
      case "Table":
        return node("", attrs, node("Header", {}, node("Row", {}, ...list.map((_, i) =>
          node("Head", {}, text("header" + (i + 1), "Coluna " + (i + 1)))))),
          node("Body", {}, node("Row", {}, ...list.map(() => node("Cell", {}, "Item")))));
      case "Dialog":
        return node("", attrs, node("Trigger", {}, "Abrir"), node("Content", {},
          node("Title", {}, text("title", "Título")), node("Description", {}, text("description", content || "Descrição"))));
      case "DropdownMenu":
        return node("", attrs, node("Trigger", {}, "Menu"), node("Content", {}, ...list.map((_, i) =>
          node("Item", {}, text("item" + (i + 1), "Item " + (i + 1))))));
      case "Tooltip":
        return node("Provider", {}, node("", attrs, node("Trigger", {}, "Passe o mouse"), node("Content", {}, text("text", "Dica"))));
      case "Progress":
        return node("", { value: 60, ...attrs });
      case "Button": case "Badge": case "Label":
        return node("", attrs, content || (name === "Button" ? "Continuar" : name === "Label" ? "Nome" : "Novo"));
      default:
        if (parts.length && !content) issue = "Composição indisponível para este componente.";
        return node("", attrs, ...(content ? [content] : []));
    }
  }
  const tree = compose(props);
  return issue ? { issue } : { tree };
}
