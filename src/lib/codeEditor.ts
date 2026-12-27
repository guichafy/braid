export type CodeEditor = "vscode" | "cursor" | "zed" | "webstorm";

/** A file of the project, by its relative path. Lines and columns start at one. */
export interface EditorTarget {
  path: string;
  line?: number;
  column?: number;
}

export const CODE_EDITORS: readonly { id: CodeEditor; name: string }[] = [
  { id: "vscode", name: "VS Code" },
  { id: "cursor", name: "Cursor" },
  { id: "zed", name: "Zed" },
  { id: "webstorm", name: "WebStorm" },
];

export const editorName = (editor: CodeEditor): string => CODE_EDITORS.find(({ id }) => id === editor)!.name;

const KEY = "figmify.editor";

/** The editor chosen on this computer, for every project. */
export function savedEditor(): CodeEditor | null {
  try {
    const saved = localStorage.getItem(KEY);
    return CODE_EDITORS.find(({ id }) => id === saved)?.id ?? null;
  } catch {
    return null;
  }
}

export function rememberEditor(editor: CodeEditor) {
  try {
    localStorage.setItem(KEY, editor);
  } catch {
    // The next opening asks again.
  }
}

const position = (digits: string | undefined) => {
  const number = Number(digits);
  // The backend takes 32 bits.
  return number >= 1 && number <= 0xffffffff ? number : undefined;
};

/** Reads `src/Buy.tsx:4:7`, the location of an inspected element. */
export function parseSourceLocation(text: string): EditorTarget | null {
  const match = /^([^:].*?)(?::(\d+))?(?::(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const line = position(match[2]);
  const column = line && position(match[3]);
  return { path: match[1], ...(line && { line }), ...(column && { column }) };
}

/** For the person to open the file by hand. */
export function absolutePath(folder: string, relative: string): string {
  const windows = /^([a-z]:|\\\\)/i.test(folder);
  const separator = windows ? "\\" : "/";
  const root = folder.replace(/^\\\\\?\\/, "").replace(/[\\/]+$/, "");
  return [root, ...relative.split("/").filter((part) => part && part !== ".")].join(separator);
}

// As in `AppError::ProjectFileMissing`.
const FILE_MISSING = "O arquivo não foi encontrado neste projeto.";

/** What to say when nothing opened. The text of the system is never shown, as it has the path. */
export function openFailure(error: unknown, editor: CodeEditor): { text: string; copyPath: boolean } {
  return String(error) === FILE_MISSING
    ? { text: FILE_MISSING, copyPath: false }
    : { text: `Não foi possível abrir o ${editorName(editor)}.`, copyPath: true };
}
