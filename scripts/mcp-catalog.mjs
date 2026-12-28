// Only count the declarations in the schema builders, never the dispatch or test code.
function countTools(block) {
  const names = [...block.matchAll(/"name"\s*:\s*"[a-z0-9_]+"/g)];
  const calls = [...block.matchAll(/\b[a-z_]+::schema\(\)/g)];
  return names.length + calls.length;
}

export function mcpToolCounts(server, context) {
  const schemas = server.match(/\bfn schemas_for\([^\n]*\{([\s\S]*?)^\}/m)?.[1];
  const blocks = schemas?.match(/let mut tools = json!\(\[([\s\S]*?)\]\);\s*if access == Access::ReadOnly[\s\S]*?let mut writes = json!\(\[([\s\S]*?)\]\);/);
  const reads = blocks && countTools(blocks[1]);
  const writes = blocks && countTools(blocks[2]);
  if (!reads || !writes || !schemas.includes('tool["name"] != "save_fig_document"')) {
    throw new Error("src-tauri/src/mcp_server/mod.rs — esperava schemas_for com os catálogos tools e writes e o filtro de save_fig_document para Canvas.");
  }
  const stdio = server.match(/\bfn stdio_schemas\([^\n]*\{([\s\S]*?)^\}/m)?.[1];
  if (!stdio?.includes("code_context::schemas()") || !/"name"\s*:\s*COMPARE_PREVIEW\b/.test(stdio)) {
    throw new Error("src-tauri/src/mcp_server/mod.rs — esperava stdio_schemas com code_context::schemas() e COMPARE_PREVIEW.");
  }
  const extra = context.match(/\bfn schemas\(\)[^\n]*\{([\s\S]*?)^\}/m)?.[1];
  if (!extra || !countTools(extra)) {
    throw new Error("src-tauri/src/mcp_server/code_context.rs — esperava schemas() com as ferramentas adicionais de Code.");
  }
  // Code offers a fixed list, and the tests in Rust confirm that each of its names has a schema.
  const list = server.match(/\bconst CODE_TOOLS: \[&str; (\d+)\] = \[/)?.[1];
  if (!list) {
    throw new Error("src-tauri/src/mcp_server/mod.rs — esperava CODE_TOOLS com as ferramentas de Code.");
  }
  return { canvasCount: reads + writes - 1, codeCount: Number(list) };
}
