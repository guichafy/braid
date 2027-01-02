import { useId, useRef, useState } from "react";
import { MessageCircleQuestion } from "lucide-react";
import type { AcpUiEvent, QuestionAnswer, QuestionField } from "../types";

type Question = Extract<AcpUiEvent, { eventType: "question" }>;

/** What the adapters write around the questions, which says nothing else. */
const PLAIN_MESSAGES = ["Please answer the following questions.", "Codex needs your input to continue."];

/** Only what the person answered. */
function answers(fields: QuestionField[], data: FormData): { answer: QuestionAnswer; empty: boolean } {
  const answer: QuestionAnswer = {};
  let empty = true;
  for (const { key, kind } of fields) {
    const text = String(data.get(key) ?? "");
    if (kind === "boolean") answer[key] = data.has(key);
    else if (kind === "many") {
      const chosen = data.getAll(key).map(String);
      if (chosen.length) answer[key] = chosen;
    } else if (text.trim()) answer[key] = kind === "number" || kind === "integer" ? Number(text) : text;
    if (kind === "boolean" ? answer[key] : key in answer) empty = false;
  }
  // Without anything else, an unticked box is the answer.
  return { answer, empty: empty && fields.some((field) => field.kind !== "boolean") };
}

function Options({ field }: { field: QuestionField }) {
  const id = useId();
  const picked = useRef<HTMLInputElement | null>(null);
  return field.options.map((option, index) => (
    <label key={option.value} className="flex items-start gap-2 py-0.5">
      <input
        className="mt-0.5"
        type={field.kind === "many" ? "checkbox" : "radio"}
        name={field.key}
        value={option.value}
        aria-describedby={option.description ? `${id}-${index}` : undefined}
        // A second click takes the choice back: the free answer alone is an answer too.
        onClick={(event) => {
          if (field.kind !== "one") return;
          const radio = event.currentTarget;
          if (picked.current === radio) radio.checked = false;
          picked.current = radio.checked ? radio : null;
        }}
      />
      <span>
        <span>{option.title}</span>
        {option.description && <small id={`${id}-${index}`} aria-hidden="true">{option.description}</small>}
      </span>
    </label>
  ));
}

function Field({ field }: { field: QuestionField }) {
  const name = field.note ? "Outra resposta (opcional)" : field.title ?? field.description ?? field.key;
  const description = field.title && !field.note ? field.description : null;
  if (field.options.length) {
    return (
      <fieldset className="my-2">
        <legend className="font-medium">{name}</legend>
        {description && <p>{description}</p>}
        <Options field={field} />
      </fieldset>
    );
  }
  if (field.kind === "boolean") {
    return (
      <label className="my-2 flex items-start gap-2">
        <input className="mt-0.5" type="checkbox" name={field.key} />
        <span>{name}{description && <small>{description}</small>}</span>
      </label>
    );
  }
  const number = field.kind === "number" || field.kind === "integer";
  return (
    <label className="my-2 block">
      <span className={field.note ? "text-xs text-muted" : "font-medium"}>{name}</span>
      {description && <p>{description}</p>}
      <input
        className="mt-1 min-h-8 w-full rounded-md border border-line bg-panel px-2 text-ink"
        type={field.secret ? "password" : number ? "number" : "text"}
        step={field.kind === "number" ? "any" : undefined}
        name={field.key}
        autoComplete="off"
      />
    </label>
  );
}

export function QuestionCard({ question, answer }: {
  question: Question;
  /** `null` goes on without an answer. */
  answer: (value: QuestionAnswer | null) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const [missing, setMissing] = useState(false);
  const { message, fields } = question;
  const send = async (value: QuestionAnswer | null) => {
    if (pending) return;
    setPending(true);
    try {
      await answer(value);
    } finally {
      setPending(false);
    }
  };
  return (
    <form
      aria-label="Pergunta do agente"
      className="text-body"
      onSubmit={(event) => {
        event.preventDefault();
        const { answer, empty } = answers(fields, new FormData(event.currentTarget));
        setMissing(empty);
        if (!empty) void send(answer);
      }}
    >
      <strong className="flex items-center gap-2 text-warning">
        <MessageCircleQuestion />
        {PLAIN_MESSAGES.includes(message) ? "O agente precisa da sua resposta" : message}
      </strong>
      {fields.map((field) => <Field key={field.key} field={field} />)}
      {missing && <p role="alert" className="text-warning">Responda a uma pergunta ou pule.</p>}
      <div className="agent-answers flex flex-wrap gap-1 py-1.5">
        <button type="submit" className="primary" disabled={pending}>Responder</button>
        <button type="button" disabled={pending} onClick={() => void send(null)}>Pular</button>
      </div>
    </form>
  );
}
