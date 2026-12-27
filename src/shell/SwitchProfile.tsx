import { useLayoutEffect, useRef, useState } from "react";
import { missingComponents } from "../lib/projects";
import { api } from "../lib/tauri";
import type { DesignSystemProfile } from "../types";
import { QuestionDialog } from "./QuestionDialog";

interface Question {
  text: string;
  answer: (accepted: boolean) => void;
}

const UNVERIFIED = "Não foi possível verificar se os componentes existem neste projeto.";

/**
 * Asks before switching to a Design System whose components the project does not have. Nothing may
 * change before `allow` answers. Only the last profile chosen in the open project can be allowed.
 */
export function useProfileSwitch(projectScope: string) {
  const [question, setQuestion] = useState<Question | null>(null);
  const scope = useRef(projectScope);
  useLayoutEffect(() => { scope.current = projectScope; }, [projectScope]);
  const last = useRef(0);

  // `warning` is what the person has to know when the switch goes on without that check.
  async function allow(profile: DesignSystemProfile): Promise<{ allowed: boolean; warning: string }> {
    const attempt = ++last.current;
    const current = () => attempt === last.current && scope.current === projectScope;
    let missing: string[];
    try {
      missing = await api.unresolvedProfileImports(profile.id);
    } catch {
      return { allowed: current(), warning: UNVERIFIED };
    }
    if (!current() || !missing.length) return { allowed: current(), warning: "" };
    const accepted = await new Promise<boolean>((answer) => {
      setQuestion({ text: `${missingComponents(profile, missing)}, e nada será convertido.`, answer });
    });
    setQuestion(null);
    return { allowed: accepted && current(), warning: "" };
  }

  // The active profile was chosen, again or by creating another one, or a profile was deleted. A
  // switch still being checked is no longer what the person wants.
  const keep = () => { last.current++; };

  // What to say about a profile that is already active, or nothing.
  async function lacks(profile: DesignSystemProfile): Promise<string> {
    try {
      const missing = await api.unresolvedProfileImports(profile.id);
      return missing.length ? `${missingComponents(profile, missing)}.` : "";
    } catch {
      return UNVERIFIED;
    }
  }

  return {
    allow, keep, lacks,
    dialog: question && (
      <QuestionDialog
        title="Trocar o Design System?"
        onCancel={() => question.answer(false)}
        actions={[{ label: "Trocar mesmo assim", choose: () => question.answer(true) }]}
      >
        {question.text}
      </QuestionDialog>
    ),
  };
}
