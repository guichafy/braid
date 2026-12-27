import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { ChevronDown, PanelTop } from "lucide-react";
import type { AppRoute } from "../types";

interface Props {
  routes: AppRoute[];
  /** What the button calls the page on screen. */
  label: string;
  /** The listed route on screen, `/` for the home page, or `null` for an unlisted one. */
  current: string | null;
  active: boolean;
  disabled: boolean;
  buttonRef: Ref<HTMLButtonElement>;
  onOpen: () => void;
  onRoute: (path: string) => void;
  onType: () => void;
  /** The picker left the bar while it had the focus. */
  onGone: () => void;
}

const HOME = { path: "/", name: "Página inicial" };

export function ScreenPicker({
  routes, label, current, active, disabled, buttonRef, onOpen, onRoute, onType, onGone,
}: Props) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const items = () => Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? []);
  const gone = useRef(onGone);
  gone.current = onGone;

  useLayoutEffect(() => {
    const element = root.current;
    return () => {
      if (element?.contains(document.activeElement)) gone.current();
    };
  }, []);

  useEffect(() => {
    // While disabled, a screen chosen from the menu could replace the Chrome of a running agent.
    if (!active || disabled) setOpen(false);
  }, [active, disabled]);

  // WKWebView does not focus a button that is clicked, so the focus is always placed by hand.
  // A list read again while the menu is open may remove the item that had it.
  useLayoutEffect(() => {
    if (!open || menu.current?.contains(document.activeElement)) return;
    const all = items();
    (all.find((item) => item.getAttribute("aria-current")) ?? all[0])?.focus();
  }, [open, routes]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  function show() {
    onOpen();
    setOpen(true);
  }

  function hide() {
    setOpen(false);
    trigger.current?.focus();
  }

  function keyDown(event: KeyboardEvent) {
    if (!open) {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      show();
      return;
    }
    if (event.key === "Tab") return setOpen(false);
    const all = items();
    const index = all.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "ArrowDown" ? (index + 1) % all.length
      : event.key === "ArrowUp" ? (index <= 0 ? all.length : index) - 1
      : event.key === "Home" ? 0
      : event.key === "End" ? all.length - 1
      : null;
    if (next === null && event.key !== "Escape") return;
    event.preventDefault();
    // Escape must not also leave the element selector of the page.
    event.stopPropagation();
    if (next === null) hide();
    else all[next]?.focus();
  }

  // The app opens the first route of an address, also when an agent lists it twice.
  const home = routes.find((route) => route.path === HOME.path) ?? HOME;
  const item = "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-xs text-body hover:bg-surface focus:bg-surface focus:text-ink focus:outline-none aria-[current]:text-accent";

  return (
    <div ref={root} data-plain className="relative flex min-w-44 flex-1" onKeyDown={keyDown}>
      <button
        type="button"
        ref={(element) => {
          trigger.current = element;
          if (typeof buttonRef === "function") buttonRef(element);
          else if (buttonRef) buttonRef.current = element;
        }}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Tela do app: ${label}`}
        className="flex min-h-8.5 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md bg-surface px-3 text-body focus-visible:ring-1 focus-visible:ring-accent disabled:cursor-default disabled:opacity-45"
        onClick={() => (open ? hide() : show())}
      >
        <PanelTop size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-left text-ink">{label}</span>
        <ChevronDown size={14} className="shrink-0" aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label="Telas do app"
          className="absolute top-full left-0 z-50 mt-1 max-h-[60vh] w-full max-w-96 min-w-80 overflow-y-auto rounded-xl border border-line bg-panel p-1.5 shadow-popover"
        >
          {[home, ...routes.filter((route) => route.path !== HOME.path)].map((route, index) => (
            // An agent may list an address twice.
            <button
              key={`${index}:${route.path}`}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-current={route.path === current ? "page" : undefined}
              className={item}
              onClick={() => {
                hide();
                onRoute(route.path);
              }}
            >
              <span className="min-w-0 flex-1 truncate font-medium">{route.name}</span>
              <code className="max-w-2/5 shrink-0 truncate font-mono text-[10px] text-muted">{route.path}</code>
            </button>
          ))}
          <div role="separator" className="my-1 border-t border-line" />
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={item}
            onClick={() => {
              setOpen(false);
              onType();
            }}
          >
            Digitar endereço
          </button>
        </div>
      )}
    </div>
  );
}
