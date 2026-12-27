/** One value per project on this computer, for each `key`. */
interface Entry {
  project: string;
  value: unknown;
}

function entries(key: string): Entry[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(saved) ? saved.filter((item) => typeof item?.project === "string") : [];
  } catch {
    return [];
  }
}

export const readProjectValue = (key: string, project: string): unknown =>
  entries(key).find((item) => item.project === project)?.value;

export function forgetProjectValue(key: string, project: string) {
  try {
    localStorage.setItem(key, JSON.stringify(entries(key).filter((item) => item.project !== project)));
  } catch {
    // What cannot be written may stay.
  }
}

export function saveProjectValue(key: string, project: string, value: string | boolean) {
  try {
    const others = entries(key).filter((item) => item.project !== project);
    localStorage.setItem(key, JSON.stringify([{ project, value }, ...others].slice(0, 100)));
  } catch {
    // The next opening starts without it.
  }
}
