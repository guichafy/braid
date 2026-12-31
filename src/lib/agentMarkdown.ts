import { TOKEN_PROPOSAL_FENCE } from "./tokenConfig.ts";

/** Read with `lastBlock`, or as it does: the message of the commit of a task, in the backend, and the layers that
 * the agent suggests for its context, in `contextSuggestions`. */
const TASK_FENCES = ["braid-commit", "braid-context"];
const HIDDEN_FENCES = [TOKEN_PROPOSAL_FENCE, ...TASK_FENCES];

interface MarkdownNode {
  type: string;
  lang?: string | null;
  position?: { start: { offset?: number }; end: { offset?: number } };
  children?: MarkdownNode[];
}

/**
 * The last closed block `fence` of an answer, and where it starts. As `commit_block` in `turn.rs`, it reads the
 * fences from the start, so that a block quoted inside a longer one is not taken.
 */
export function lastBlock(answer: string, fence: string): { at: number; text: string } | null {
  let open: { marks: string; at: number; bare: boolean; content: number | null } | null = null;
  let block: { at: number; text: string } | null = null;
  let next = 0;
  for (const line of answer.split("\n")) {
    const start = next;
    next += line.length + 1;
    const [, marks, rest] = /^(`{3,}|~{3,})([^]*)$/.exec(line.trim()) ?? [];
    // With another backtick in the line, it is inline code.
    if (!marks || (marks[0] === "`" && rest.includes("`"))) continue;
    const info = rest.trim();
    if (!open) {
      open = { marks, at: start + line.indexOf(marks), bare: !info, content: info === fence ? next : null };
    } else if (!info && marks[0] === open.marks[0] && marks.length >= open.marks.length) {
      if (open.content !== null) block = { at: open.at, text: answer.slice(open.content, start) };
      open = null;
    } else if (open.bare && info === fence && marks[0] === open.marks[0] && marks.length >= open.marks.length) {
      // What looked like an opening closes a block that starts on the line of a list item, which is not read as one.
      open = { marks, at: start + line.indexOf(marks), bare: false, content: next };
    }
  }
  return block;
}

/**
 * Remark plugin that hides what an ACP answer should not show:
 * - The internal blocks of `HIDDEN_FENCES`, even when the agent did not close them.
 * - While the answer is still arriving, a last block that was not closed yet, so that partial code
 *   does not flash. A finished answer shows it: hiding it would lose what the agent wrote.
 *
 * It reads the parsed tree because fences also open in list items and quotes, which a line-by-line
 * reading gets wrong.
 */
export function agentFences({ streaming = false }: { streaming?: boolean } = {}) {
  return (tree: MarkdownNode, file: { value: unknown }) => {
    const source = String(file.value);
    const read = TASK_FENCES.map((fence) => lastBlock(source, fence)?.at);
    // More indented than a fence can be, a block that was read is another kind of code.
    const startsRead = ({ position }: MarkdownNode) => read.some((at) =>
      at !== undefined && position?.start.offset !== undefined && at >= position.start.offset
      && !source.slice(position.start.offset, at).trim());
    const hidden = (node: MarkdownNode) => {
      if (["code", "inlineCode"].includes(node.type) && startsRead(node)) return true;
      if (node.type !== "code") return false;
      const language = (node.lang ?? "").toLowerCase();
      if (HIDDEN_FENCES.includes(language)) return true;
      const end = node.position?.end.offset ?? source.length;
      if (source.slice(end).trim() || !isUnclosedFence(source.slice(node.position?.start.offset ?? 0, end))) {
        return false;
      }
      // The answer can end in the middle of the name of the internal block.
      return streaming || (language.startsWith("braid-") && HIDDEN_FENCES.some((fence) => fence.startsWith(language)));
    };
    const prune = (node: MarkdownNode) => {
      if (!node.children) return;
      node.children = node.children.filter((child) => !hidden(child));
      node.children.forEach(prune);
    };
    prune(tree);
  };
}

function isUnclosedFence(block: string): boolean {
  const lines = block.split(/\r\n?|\n/);
  const open = /^\s*(`{3,}|~{3,})/.exec(lines[0])?.[1];
  // Indented code has no fence to close.
  if (!open) return false;
  // The closing line keeps the marks of the quotes that contain the block.
  const close = lines.length > 1 && /^[\s>]*(`{3,}|~{3,})\s*$/.exec(lines[lines.length - 1])?.[1];
  return !close || close[0] !== open[0] || close.length < open.length;
}

/**
 * Only allow external web or mailto links from untrusted agent output.
 * Blocks `javascript:`, `data:`, `file:`, and in-app relative navigation.
 */
export function safeMarkdownHref(href?: string): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:") {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}
