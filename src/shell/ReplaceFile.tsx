import { useCallback, useState } from "react";
import { QuestionDialog } from "./QuestionDialog";

type Answer = "saveAs" | "replace" | "cancel";

interface Question {
  file: string;
  answer: (chosen: Answer) => void;
}

/** Asks what to do with a `.fig` that changed on disk since this app opened or saved it. */
export function useReplaceFile() {
  const [question, setQuestion] = useState<Question | null>(null);

  const ask = useCallback(async (file: string) => {
    const chosen = await new Promise<Answer>((answer) => setQuestion({ file, answer }));
    setQuestion(null);
    return chosen;
  }, []);

  return {
    ask,
    dialog: question && (
      <QuestionDialog
        title={`${question.file} mudou no disco`}
        onCancel={() => question.answer("cancel")}
        actions={[
          { label: "Substituir", choose: () => question.answer("replace") },
          { label: "Salvar como…", choose: () => question.answer("saveAs") },
        ]}
      >
        O arquivo mudou depois que o Figmify o abriu ou salvou. Salvar agora substitui a versão mais nova.
        Para manter as duas, use <strong className="font-medium text-ink">Salvar como…</strong>.
      </QuestionDialog>
    ),
  };
}
