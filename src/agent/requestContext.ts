import type { FigNode, WorkspaceSnapshot } from "../types/index.ts";
import { fileIn } from "../lib/tasks.ts";
import { findNodeWithParent } from "../lib/layerTree.ts";

export type ContextSource =
  | { kind: "file"; path: string }
  | { kind: "layer"; docId: string; nodeId: string }
  | { kind: "message"; text: string };

export interface Attachment {
  source: ContextSource;
  key: string;
  label: string;
  version: "attach" | "send";
  digest: string;
  content: string;
}

type Workspace = Pick<WorkspaceSnapshot, "targetRepoPath" | "documents">;
type ReadFile = (path: string) => Promise<string>;
export type Prepared = { request: string; privateContext?: string };

export const CONTEXT_HEADER = "\n\nContexto anexado ao pedido\n";
export const messageOnly = (request: string) => request.split(CONTEXT_HEADER)[0];

const unavailable = "Contexto indisponível. Confira a origem ou retire o anexo.";
const encoder = new TextEncoder();

function layerData(node: FigNode) {
  const { id, name, nodeType, x, y, width, height, componentKey } = node;
  return { id, name, nodeType, x, y, width, height, componentKey, text: node.text?.characters };
}

async function resolveSource(source: ContextSource, { targetRepoPath, documents }: Workspace, read: ReadFile) {
  if (source.kind === "message") {
    return { label: "Mensagem", content: source.text };
  }
  if (source.kind === "layer") {
    const doc = documents.find(doc => doc.id === source.docId);
    for (const page of doc?.pages ?? []) {
      const node = findNodeWithParent(page, source.nodeId)?.node;
      if (node) {
        return {
          label: `${node.name} · ${doc?.name} · ${page.name}`,
          content: JSON.stringify({ ...layerData(node), children: node.children.map(layerData) }),
        };
      }
    }
    throw new Error(unavailable);
  }
  const path = source.path;
  if (!targetRepoPath || /[\\:\x00-\x1f]/.test(path) || path.split("/").some(part => !part || part.startsWith(".")) ||
      /(^|\/)(credentials|secrets?|id_(?:rsa|ed25519|ecdsa)|[^/]+\.(?:pem|pfx|key|p12))(\.|$)/i.test(path)) {
    throw new Error(unavailable);
  }
  if (/\.fig$/i.test(path)) {
    const doc = documents.find(doc => doc.filePath && fileIn(targetRepoPath, doc.filePath) === path);
    if (!doc) throw new Error(unavailable);
    const pages = doc.pages.map(page => ({ name: page.name, frames: page.children.map(layerData) }));
    return { label: path, content: JSON.stringify({ pages }) };
  }
  try {
    return { label: path, content: await read(path) };
  } catch {
    // An IPC error may contain absolute paths and details of the reader.
    throw new Error(unavailable);
  }
}

export async function captureContext(source: ContextSource, workspace: Workspace, read: ReadFile): Promise<Attachment> {
  const { label, content } = await resolveSource(source, workspace, read);
  const bytes = encoder.encode(content);
  if (bytes.length > 64 * 1024) throw new Error("Anexo maior que 64 KB. Escolha um trecho menor.");
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const digest = Array.from(new Uint8Array(hash).slice(0, 6), byte => byte.toString(16).padStart(2, "0")).join("");
  const key = source.kind === "message" ? "message:" + digest
    : source.kind === "file" ? "file:" + source.path : JSON.stringify([source.docId, source.nodeId]);
  return { source, key, version: "attach", label, content, digest };
}

export function addContext(items: Attachment[], item: Attachment) {
  return items.some(prev => prev.key === item.key) ? items : [...items, item];
}

/** Only the receipt belongs in the stored turn. Keep the chosen bytes in memory for the agent handling it. */
export async function prepareContext(request: string, items: Attachment[], workspace: Workspace, read: ReadFile): Promise<Prepared> {
  if (!items.length) return { request };
  const selected = await Promise.all(items.map(item =>
    item.version === "attach" ? item : captureContext(item.source, workspace, read)));
  const lines = selected.map(({ label, digest, source }, index) => {
    const type = source.kind === "message" ? "Mensagem anexada" : source.kind === "file" ? "Arquivo anexado" : "Camada anexada";
    const version = items[index].version === "send" ? "ao enviar" : "ao anexar";
    return `${type} · ${label} · ${digest} (${version})`;
  });
  const privateContext = JSON.stringify(selected.map(({ label, content }) => ({ label, content })));
  if (encoder.encode(privateContext).length > 128 * 1024) throw new Error("Os anexos excedem 128 KB. Retire um item para enviar.");
  return { request: request + CONTEXT_HEADER + lines.join("\n"), privateContext };
}
