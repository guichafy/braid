import { forgetProjectValue, readProjectValue, saveProjectValue } from "../lib/projectMemory.ts";
import type { AppRoute } from "../types";

export interface BrowserDiagnostic {
  id: number;
  kind: string;
  line?: number | null;
  column?: number | null;
}

export interface BrowserFrame {
  diagnostics?: BrowserDiagnostic[];
  url: string;
  image: string;
  width: number;
  height: number;
  canBack: boolean;
  canForward: boolean;
}

export interface OpenBrowser {
  id: string;
  devtools: boolean;
  frame: BrowserFrame;
}

export interface InspectedElementRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InspectedElementStyles {
  display?: string | null;
  position?: string | null;
  color?: string | null;
  backgroundColor?: string | null;
  fontFamily?: string | null;
  fontSize?: string | null;
  fontWeight?: string | null;
  lineHeight?: string | null;
  padding?: string | null;
  margin?: string | null;
  gap?: string | null;
  borderRadius?: string | null;
}

export interface InspectedElement {
  tag: string;
  id: string | null;
  classes: string[];
  selector: string;
  role: string | null;
  ariaLabel: string | null;
  testId: string | null;
  textPreview: string | null;
  componentName: string | null;
  componentStack: string[];
  sourceLocation: string | null;
  rect: InspectedElementRect;
  styles: InspectedElementStyles;
  ancestorDepth: number;
  hasParent: boolean;
  pageUrl: string;
}

export interface ElementOverlayBox {
  leftPct: number;
  topPct: number;
  widthPct: number;
  heightPct: number;
}

export type BrowserAction =
  | { kind: "freezePicker"; enabled: boolean }
  | { kind: "diagnostics"; include: boolean; clear: boolean }
  | { kind: "frame" | "capture" | "reload" | "back" | "forward" }
  | { kind: "navigate"; url: string }
  | { kind: "resize"; width: number; height: number }
  | {
      kind: "mouse";
      event: "mouseMoved" | "mousePressed" | "mouseReleased" | "mouseWheel";
      x: number;
      y: number;
      deltaX?: number;
      deltaY?: number;
      buttons?: number;
      clickCount?: number;
    }
  | {
      kind: "key";
      event: "keyDown" | "keyUp";
      key: string;
      code: string;
      modifiers: number;
      keyCode: number;
      text: string;
    }
  | { kind: "insert"; text: string };

export function pagePoint(
  rect: Pick<DOMRect, "left" | "top" | "width" | "height">,
  frame: Pick<BrowserFrame, "width" | "height">,
  clientX: number,
  clientY: number,
) {
  return {
    x: Math.max(0, Math.min(frame.width - 1, ((clientX - rect.left) * frame.width) / rect.width)),
    y: Math.max(0, Math.min(frame.height - 1, ((clientY - rect.top) * frame.height) / rect.height)),
  };
}

// A CDP round trip can take longer than one pointer event. Discard redundant
// frames and coalesce adjacent motion without reordering clicks or keystrokes.
export function queueAction(queue: BrowserAction[], action: BrowserAction) {
  const last = queue.at(-1);
  if (action.kind === "mouse" && last?.kind === "mouse" && last.event === action.event) {
    if (action.event === "mouseMoved") queue.pop();
    if (action.event === "mouseWheel") {
      queue.pop();
      action = {
        ...action,
        deltaX: (last.deltaX ?? 0) + (action.deltaX ?? 0),
        deltaY: (last.deltaY ?? 0) + (action.deltaY ?? 0),
      };
    }
  }
  if (last?.kind === "frame") queue.pop();
  queue.push(action);
}

export function formatElementLabel(element: Pick<InspectedElement, "componentName" | "selector" | "tag">): string {
  const target = element.selector || element.tag;
  if (element.componentName) {
    return `${element.componentName} · ${target}`;
  }
  return target;
}

export function elementOverlayBox(
  rect: InspectedElementRect,
  frame: Pick<BrowserFrame, "width" | "height">,
): ElementOverlayBox | null {
  if (frame.width <= 0 || frame.height <= 0 || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const left = Math.max(0, Math.min(frame.width, rect.x));
  const top = Math.max(0, Math.min(frame.height, rect.y));
  const right = Math.max(0, Math.min(frame.width, rect.x + rect.width));
  const bottom = Math.max(0, Math.min(frame.height, rect.y + rect.height));
  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;
  return {
    leftPct: (left / frame.width) * 100,
    topPct: (top / frame.height) * 100,
    widthPct: (width / frame.width) * 100,
    heightPct: (height / frame.height) * 100,
  };
}

function summarizeStyles(styles: InspectedElementStyles): string[] {
  const entries: [string, string | null | undefined][] = [
    ["display", styles.display],
    ["position", styles.position && styles.position !== "static" ? styles.position : null],
    ["color", styles.color],
    ["background", styles.backgroundColor],
    ["font", [styles.fontSize, styles.fontWeight, styles.fontFamily].filter(Boolean).join(" ") || null],
    ["line-height", styles.lineHeight],
    ["padding", styles.padding && styles.padding !== "0px" ? styles.padding : null],
    ["margin", styles.margin && styles.margin !== "0px" ? styles.margin : null],
    ["gap", styles.gap && styles.gap !== "normal" && styles.gap !== "0px" ? styles.gap : null],
    ["border-radius", styles.borderRadius && styles.borderRadius !== "0px" ? styles.borderRadius : null],
  ];
  return entries.flatMap(([key, value]) => (value ? [`${key}: ${value}`] : []));
}

export function compactElementContext(element: InspectedElement): string {
  const classes = element.classes.slice(0, 6).join(" ").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const tag = `<${element.tag}${classes ? ` class="${classes}"` : ""}>`;
  const component = element.componentName ? ` em ${element.componentName}` : "";
  const source = element.sourceLocation ? ` (${element.sourceLocation})` : "";
  return `${tag}${component}${source} · ${element.selector}`;
}

export function buildInspectPrompt(options: {
  measure: boolean;
  element?: InspectedElement | null;
}): string {
  const { measure, element } = options;
  if (!element) {
    return [
      "Inspecione a página aberta com o Chrome DevTools MCP. Compare o layout com a seleção do Figma, se anexada.",
      "Corrija apenas diferenças visuais estáveis e confirmadas. Ignore variações causadas por rolagem e animações.",
      "Se a medição for suspensa, interrompa os ajustes e informe o motivo. Preserve os componentes do Code Connect.",
      "Após cada ajuste, aguarde o Fast Refresh ou a atualização automática. Confirme a mudança na mesma aba pelo MCP, preservando a rolagem e as animações.",
      "Se não conseguir confirmar, suspenda as correções e peça autorização antes de recarregar.",
      ...(measure ? ["Use compare_preview_to_figma após confirmar cada atualização."] : []),
      "Verifique o console e a rede e informe o resultado antes e depois.",
    ].join(" ");
  }

  const instructions = [
    "Inspecione e corrija o elemento selecionado na página aberta com o Chrome DevTools MCP.",
    "Compare com a seleção do Figma, se anexada, mantendo foco neste elemento e no seu contexto imediato.",
    "Corrija apenas diferenças visuais estáveis e confirmadas. Ignore variações causadas por rolagem e animações.",
    "Se a medição for suspensa, interrompa os ajustes e informe o motivo. Preserve os componentes do Code Connect.",
    "Após cada ajuste, aguarde o Fast Refresh ou a atualização automática. Confirme a mudança na mesma aba pelo MCP, preservando a rolagem e as animações.",
    "Se não conseguir confirmar, suspenda as correções e peça autorização antes de recarregar.",
    ...(measure ? ["Use compare_preview_to_figma após confirmar cada atualização."] : []),
    "Verifique o console e a rede e informe o resultado antes e depois.",
  ].join(" ");

  const lines: string[] = ["Contexto do elemento selecionado:", compactElementContext(element)];
  if (element.componentName) {
    const stack =
      element.componentStack.length > 1
        ? ` (árvore: ${[...element.componentStack].reverse().join(" > ")})`
        : "";
    lines.push(`- Componente React: ${element.componentName}${stack}`);
  }
  if (element.sourceLocation) {
    lines.push(`- Origem: ${element.sourceLocation}`);
  }
  const attrs = [
    element.id ? `#${element.id}` : null,
    element.testId ? `data-testid="${element.testId}"` : null,
    element.role ? `role="${element.role}"` : null,
    element.ariaLabel ? `aria-label="${element.ariaLabel}"` : null,
  ].filter(Boolean);
  lines.push(
    `- Elemento DOM: <${element.tag}> · seletor \`${element.selector}\`${attrs.length ? ` (${attrs.join(", ")})` : ""}`,
  );
  if (element.classes.length) {
    lines.push(`- Classes: ${element.classes.join(" ")}`);
  }
  if (element.textPreview) {
    lines.push(`- Texto visível: "${element.textPreview}"`);
  }
  lines.push(
    `- Dimensões na tela: ${Math.round(element.rect.width)} × ${Math.round(element.rect.height)} px em (${Math.round(element.rect.x)}, ${Math.round(element.rect.y)})`,
  );
  const styles = summarizeStyles(element.styles);
  if (styles.length) {
    lines.push(`- Estilos computados: ${styles.join("; ")}`);
  }
  if (element.pageUrl) {
    lines.push(`- Página: ${element.pageUrl}`);
  }

  return `${instructions}\n\n${lines.join("\n")}`;
}

// Compares addresses only. A page that failed to load keeps the address that was asked for, so
// the same origin does not mean that the app is on screen.
export function sameOrigin(page: string, url: string): boolean {
  try {
    return new URL(page).origin === new URL(url).origin;
  } catch {
    return false;
  }
}

/** The address of a page of the app, whose pages come after `#`. */
export function routeUrl(appUrl: string, path: string): string {
  const url = new URL(appUrl);
  url.hash = path;
  return url.href;
}

/** Whether the address is the one of the page at `/`, with or without `#`, or an anchor, such as `#precos`. */
function isHome(pageUrl: string, appUrl: string): boolean {
  const { hash, pathname } = new URL(pageUrl);
  return hash.startsWith("#/") ? hash === "#/" : pathname === new URL(appUrl).pathname;
}

/** The route on screen, or `null` for a page that is not in the list, not of the app or not known. */
export function currentRoute(pageUrl: string, routes: AppRoute[], appUrl: string): AppRoute | null {
  if (!sameOrigin(pageUrl, appUrl)) return null;
  const { hash } = new URL(pageUrl);
  // The app stays in the screen that has the anchor, and the address does not tell which one it is.
  if (hash && !hash.startsWith("#/")) return null;
  const address = isHome(pageUrl, appUrl) ? "#/" : hash;
  // Compared once both went through the same encoding.
  return routes.find((route) => new URL(routeUrl(appUrl, route.path)).hash === address) ?? null;
}

/** What to call the page on screen, or `null` when it is not of the app. */
export function screenName(pageUrl: string, routes: AppRoute[], appUrl: string): string | null {
  if (!sameOrigin(pageUrl, appUrl)) return null;
  const route = currentRoute(pageUrl, routes, appUrl);
  if (route) return route.name;
  if (isHome(pageUrl, appUrl)) return "Página inicial";
  const { hash, pathname } = new URL(pageUrl);
  return readable(hash.startsWith("#/") ? hash.slice(1) : pathname);
}

function readable(path: string): string {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

const sharingKey = "figmify.browser-sharing";

/** Whether the person shares the page of this folder with the agent, or `null` before choosing. */
export function savedSharing(repoPath: string | null): boolean | null {
  const shared = repoPath && readProjectValue(sharingKey, repoPath);
  return typeof shared === "boolean" ? shared : null;
}

export const rememberSharing = (repoPath: string, shared: boolean) => saveProjectValue(sharingKey, repoPath, shared);
export const forgetSharing = (repoPath: string) => forgetProjectValue(sharingKey, repoPath);

/** Another project may be in this folder now. Forgetting is not enough: a click shares by default. The
 *  first page of a created project was shared without a choice. */
export function endSharing(repoPath: string, createdByFigmify: boolean) {
  if (sharesQuietly(savedSharing(repoPath), createdByFigmify)) rememberSharing(repoPath, false);
}

/** The page of a repository that came from elsewhere is only shared by a choice of the person. */
export const sharesQuietly = (saved: boolean | null, createdByFigmify: boolean): boolean => saved ?? createdByFigmify;

/** Whether a page that opens without a click is shared with the agent. A connected session is never ended. */
export const opensShared = ({ saved, createdByFigmify, localAgent, connected }: {
  saved: boolean | null;
  createdByFigmify: boolean;
  localAgent: boolean;
  connected: boolean;
}): boolean => localAgent && !connected && sharesQuietly(saved, createdByFigmify);
