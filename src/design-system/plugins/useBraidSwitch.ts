import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../lib/tauri";
import { projectScope } from "./useAgentSetup";

/**
 * Whether Desenvolvedor receives Braid's own server in the open project, for what is said before connecting.
 * `of` changes with the project and the profile, and `revision` with the defaults, which have the first value of a
 * project. While nobody knows, it is what a new project has.
 */
export function useBraidSwitch(of: string, hasRepo: boolean, revision: number) {
  const [known, setKnown] = useState({ of: "", on: true });
  const told = useRef(0);
  const setOn = useCallback((on: boolean) => {
    told.current++;
    setKnown({ of, on });
  }, [of]);
  useEffect(() => {
    if (!hasRepo) return;
    let active = true;
    const before = told.current;
    void api.getAgentSetup(projectScope).then(
      // What **Plugins** told meanwhile is newer.
      ({ braid }) => { if (active && told.current === before) setKnown({ of, on: braid }); },
      // **Plugins** says what is wrong.
      () => {},
    );
    return () => { active = false; };
  }, [hasRepo, of, revision]);
  return [known.of === of ? known.on : true, setOn] as const;
}
