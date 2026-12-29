import { useLayoutEffect, useRef, useState } from "react";

/** How many rows of a long list are on the screen. After asking for more, the focus goes to the first new one, because
 *  the button moves away or leaves. Give `list` to what has the rows as children. */
export function useReveal<T extends HTMLElement>(first: number, step = Infinity) {
  const list = useRef<T>(null);
  const [count, setCount] = useState(first);
  const from = useRef<number>(undefined);
  useLayoutEffect(() => {
    const row = from.current === undefined ? null : list.current?.children[from.current];
    from.current = undefined;
    if (!(row instanceof HTMLElement)) return;
    row.tabIndex = -1;
    row.focus();
  }, [count]);
  return {
    list,
    count,
    more: () => {
      from.current = count;
      setCount(count + step);
    },
    reset: () => setCount(first),
  };
}
