import { useLayoutEffect, useRef, type ReactNode } from "react";
import type { FigNode } from "../types";

/** Figma's absolute layers share the scroll offset without re-rendering the scene on each wheel event. */
export function PrototypeScroll({ node, rootScale, children }: { node: FigNode; rootScale?: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const horizontal = node.scrollDirection === "HORIZONTAL" || node.scrollDirection === "BOTH";
  const vertical = node.scrollDirection === "VERTICAL" || node.scrollDirection === "BOTH";
  const pinned = node.children.some((child) => child.scrollBehavior && child.scrollBehavior !== "SCROLLS");

  useLayoutEffect(() => {
    const offset = node.scrollOffset;
    if (offset) ref.current!.scrollTo(horizontal ? offset.x : 0, vertical ? offset.y : 0);
  }, [node.id, horizontal, vertical, node.scrollOffset?.x, node.scrollOffset?.y]);

  useLayoutEffect(() => {
    if (!pinned) return;
    const area = ref.current!;
    const stage = rootScale ? area.closest<HTMLElement>("[data-prototype-stage]") : null;
    const sync = () => {
      const x = area.scrollLeft + (stage && rootScale ? stage.scrollLeft / rootScale : 0);
      const y = area.scrollTop + (stage && rootScale ? stage.scrollTop / rootScale : 0);
      area.style.setProperty("--scroll-x", `${x}px`);
      area.style.setProperty("--scroll-y", `${y}px`);
    };
    sync();
    area.addEventListener("scroll", sync);
    stage?.addEventListener("scroll", sync);
    return () => {
      area.removeEventListener("scroll", sync);
      stage?.removeEventListener("scroll", sync);
    };
  }, [pinned, rootScale, node]);

  return (
    <div ref={ref} data-prototype-scroll={horizontal || vertical ? node.id : undefined}
      style={{ position: "absolute", inset: 0, borderRadius: "inherit", scrollbarWidth: "none",
        overflowX: horizontal ? "auto" : vertical ? "hidden" : "visible",
        overflowY: vertical ? "auto" : horizontal ? "hidden" : "visible" }}>
      {children}
    </div>
  );
}
