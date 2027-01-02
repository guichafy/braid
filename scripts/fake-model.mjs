// A model on this computer for the agents, in the formats of Claude and of OpenAI. It does what the last text of the
// person says: `RUN:` a command, `SLOW:` seconds of text, `SAY:` a text, `FIND:` tells whether the conversation has a
// text, `IMAGES:` counts them, `ASK:` a question and `LIMIT:` refuses the request. It ends with its input.
import { createServer } from "node:http";

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const INSTRUCTION = /(RUN|SLOW|SAY|FIND|IMAGES|ASK|LIMIT): ?([^\n"\\<]*)/g;
const instruction = (content) => {
  const [, name, value] = [...JSON.stringify(content ?? "").matchAll(INSTRUCTION)].at(-1) ?? [];
  return { name, value: value?.trim() };
};
const inTwoHours = () => Math.floor(Date.now() / 1000) + 7200;
const QUESTION = {
  questions: [{
    question: "Qual cor usar?", header: "Cor", multiSelect: false,
    options: [{ label: "Azul", description: "A atual" }, { label: "Verde", description: "A nova" }],
  }],
};

/** What the model writes, a piece at a time. */
async function* answer({ name, value }, earlier, images, closed) {
  for (let i = 0; name === "SLOW" && i < Number(value) * 4 && !closed(); i++) {
    yield "… ";
    await sleep(250);
  }
  yield name === "SAY" ? value : name === "FIND" ? (earlier.includes(value) ? "found" : "missing") : name === "IMAGES" ? `${images} images` : "done";
}

function stream(response) {
  response.writeHead(200, { "content-type": "text/event-stream" });
  return (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
}

function refuse(response, headers, body) {
  response.writeHead(429, { "content-type": "application/json", ...headers });
  response.end(JSON.stringify(body));
}

async function claude(body, response) {
  const last = body.messages.slice(body.messages.findLastIndex((it) => it.role === "assistant") + 1);
  const blocks = last.flatMap((it) => Array.isArray(it.content) ? it.content : [{ type: "text", text: it.content }]);
  const order = instruction(blocks.slice(blocks.findLastIndex((it) => it.type === "tool_result") + 1));
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const message = { id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model: body.model, stop_sequence: null, usage };
  if (!body.stream) {
    response.writeHead(200, { "content-type": "application/json" });
    return response.end(JSON.stringify({ ...message, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }));
  }
  if (order.name === "LIMIT") {
    const reset = String(inTwoHours());
    return refuse(response, {
      "x-should-retry": "false",
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-reset": reset,
      "anthropic-ratelimit-unified-representative-claim": "five_hour",
      "anthropic-ratelimit-unified-5h-status": "rejected",
      "anthropic-ratelimit-unified-5h-reset": reset,
      "anthropic-ratelimit-unified-5h-utilization": "1",
    }, { type: "error", error: { type: "rate_limit_error", message: "RAW-LIMIT" } });
  }
  const send = stream(response);
  send("message_start", { message: { ...message, content: [], stop_reason: null } });
  const tool = { RUN: ["Bash", { command: order.value, description: "Contract" }], ASK: ["AskUserQuestion", QUESTION] }[order.name];
  const uses = tool && body.tools?.some((it) => it.name === tool[0]);
  if (uses) {
    send("content_block_start", { index: 0, content_block: { type: "tool_use", id: `toolu_${crypto.randomUUID()}`, name: tool[0], input: {} } });
    send("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(tool[1]) } });
  } else {
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    const images = blocks.filter((it) => it.type === "image").length;
    const earlier = JSON.stringify(body.messages.slice(0, -last.length));
    for await (const text of answer(order, earlier, images, () => response.destroyed)) {
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text } });
    }
  }
  send("content_block_stop", { index: 0 });
  send("message_delta", { delta: { stop_reason: uses ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
  send("message_stop", {});
  response.end();
}

async function openai(body, response) {
  const last = body.input.at(-1);
  const order = instruction(last.content);
  if (order.name === "LIMIT") {
    const error = { type: "usage_limit_reached", message: "RAW-LIMIT", plan_type: "plus", resets_at: inTwoHours() };
    return refuse(response, {}, { error });
  }
  const id = crypto.randomUUID();
  const send = stream(response);
  send("response.created", { response: { id } });
  const shell = body.tools?.map((it) => it.name).find((it) => ["exec_command", "shell_command"].includes(it));
  if (order.name === "RUN" && shell) {
    const given = shell === "exec_command" ? { cmd: order.value, yield_time_ms: 30_000 } : { command: order.value };
    const item = { type: "function_call", id: `fc_${id}`, call_id: `call_${id}`, name: shell, arguments: JSON.stringify(given) };
    send("response.output_item.done", { output_index: 0, item });
  } else {
    const item = { type: "message", id: `msg_${id}`, role: "assistant", content: [] };
    send("response.output_item.added", { output_index: 0, item });
    const images = last.content?.filter?.((it) => it.type === "input_image").length;
    const earlier = JSON.stringify(body.input.slice(0, -1));
    let text = "";
    for await (const delta of answer(order, earlier, images, () => response.destroyed)) {
      text += delta;
      send("response.output_text.delta", { item_id: item.id, output_index: 0, content_index: 0, delta });
    }
    send("response.output_item.done", { output_index: 0, item: { ...item, content: [{ type: "output_text", text, annotations: [] }] } });
  }
  const usage = {
    input_tokens: 10, input_tokens_details: { cached_tokens: 0 },
    output_tokens: 5, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15,
  };
  send("response.completed", { response: { id, usage } });
  response.end();
}

const server = createServer(async (request, response) => {
  const path = request.url.split("?")[0];
  let text = "";
  for await (const part of request) text += part;
  if (path.endsWith("/messages")) return claude(JSON.parse(text), response);
  if (path.endsWith("/responses")) return openai(JSON.parse(text), response);
  const tokens = path.endsWith("/count_tokens");
  response.writeHead(tokens ? 200 : 404, { "content-type": "application/json" });
  response.end(tokens ? '{"input_tokens":10}' : '{"error":{"message":"none"}}');
});
server.listen(0, "127.0.0.1", () => console.log(`http://127.0.0.1:${server.address().port}`));
process.stdin.resume().on("end", () => process.exit(0));
