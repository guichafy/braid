import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/tauri";
import { projectScope } from "./useAgentSetup";

/**
 * Whether Desenvolvedor receives Braid's own server in the open project, for what is said before connecting.
 * `of` changes with the project and the profile. While nobody knows, it is what a new project has.
 */
export function useBraidSwitch(of: string, hasRepo: boolean) {
  const [known, setKnown] = useState({ of: "", on: true });
  const setOn = useCallback((on: boolean) => setKnown({ of, on }), [of]);
  useEffect(() => {
    if (!hasRepo) return;
    let active = true;
    void api.getAgentSetup(projectScope).then(
      // What **Plugins** told meanwhile is newer.
      ({ braid }) => { if (active) setKnown((current) => current.of === of ? current : { of, on: braid }); },
      // **Plugins** says what is wrong.
      () => {},
    );
    return () => { active = false; };
  }, [hasRepo, of]);
  return [known.of === of ? known.on : true, setOn] as const;
}
