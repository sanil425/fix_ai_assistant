// server/llm_chat.js
import OpenAI from "openai";

// ---- INTERNAL TOOL EXECUTORS (thin wrappers over your existing helpers) ----
// We rely on your existing flows in chat/flows.js per prior structure.
import {
  fixBuild,
  fixParse,
  fixValidate,
  fixLookup,
  fixExplain
} from "../chat/tools.js";

// Defensive wrapper to prevent crashes propagating to LLM loop
async function safeCall(fn, args) {
  try {
    const out = await fn(args);
    return { ok: true, data: out };
  } catch (err) {
    return { ok: false, error: String(err?.message || err) };
  }
}

// Tool map
const TOOL_IMPL = {
  kb_lookup_tag: async ({ query }) => safeCall(fixLookup, query),
  kb_explain_type: async ({ raw_fix }) => safeCall(fixExplain, raw_fix),
  fix_build: async (args) => safeCall(fixBuild, args),
  fix_parse: async ({ raw_fix, delimiter = "|" }) => safeCall(fixParse, raw_fix),
  fix_validate: async ({ raw_fix }) => safeCall(fixValidate, raw_fix),
};

// Tool schemas for OpenAI
export const TOOLS = [
  {
    type: "function",
    function: {
      name: "kb_lookup_tag",
      description: "Get canonical info about a FIX tag or field from the local knowledge base.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }
    }
  },
  {
    type: "function",
    function: {
      name: "kb_explain_type",
      description: "Explain a FIX message type (e.g., 35=8) and common fields.",
      parameters: {
        type: "object",
        properties: { raw_fix: { type: "string" } },
        required: ["raw_fix"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fix_build",
      description: "Build a FIX message (e.g., NewOrderSingle) from args.",
      parameters: {
        type: "object",
        properties: {
          side: { type: "string", enum: ["Buy","Sell","1","2"] },
          symbol: { type: "string" },
          qty: { type: "number" },
          ordType: { type: "string" },   // e.g., "Limit","Market","1","2"
          price: { type: "number" },
          tif: { type: "string" },       // e.g., "Day","GTC","0","1"
          clOrdID: { type: "string" },
          fix_version: { type: "string" }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fix_parse",
      description: "Parse a raw FIX string into fields.",
      parameters: {
        type: "object",
        properties: {
          raw_fix: { type: "string" },
          delimiter: { type: "string" }
        },
        required: ["raw_fix"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "fix_validate",
      description: "Validate a FIX message (raw string) against specs and cross-field rules.",
      parameters: {
        type: "object",
        properties: {
          raw_fix: { type: "string" }
        },
        required: ["raw_fix"]
      }
    }
  }
];

// Conservative system prompt: prefer tools; keep answers plain English
export const SYSTEM_PROMPT = `
You are a FIX Knowledge Assistant.
- Prefer calling tools for facts and FIX operations (lookup, explain type, build, parse, validate).
- Do NOT invent facts that should come from the tools. If a tool returns an error or missing info, relay that succinctly and suggest the next step.
- If inputs are incomplete (e.g., Limit without Price), state what's missing plainly.
- Final user-facing reply MUST be concise PLAIN ENGLISH ONLY (no JSON, no code fences).
- Keep responses short and useful; if helpful, add a one-line suggestion for next step or correction.
`;

// Guard: never log or expose API key
function getClient() {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    throw new Error("Missing OPENAI_API_KEY. Add it to .env or server/.env.secrets (not committed).");
  }
  return new OpenAI({ apiKey: key, timeout: 30000 }); // 30s client timeout
}

// Basic retry wrapper for transient errors (429/5xx)
async function withRetries(fn, { attempts = 3, initialDelayMs = 400 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try { return await fn(); } catch (err) {
      lastErr = err;
      const status = err?.status || err?.response?.status;
      if (status && status < 500 && status !== 429) break; // don't retry 4xx except 429
      await new Promise(r => setTimeout(r, initialDelayMs * Math.pow(2, i)));
    }
  }
  throw lastErr;
}

export async function runToolChat(messages) {
  const client = getClient();

  // we keep the windowed history to avoid overlong prompts
  const HISTORY_MAX = 10;
  const trimmed = messages.slice(-HISTORY_MAX);

  // 1st round: let the model decide to call tools
  const first = await withRetries(() =>
    client.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      temperature: 0.2,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        ...trimmed
      ],
      tools: TOOLS,
      tool_choice: "auto"
    })
  );

  let allMessages = [
    { role: "system", content: SYSTEM_PROMPT },
    ...trimmed
  ];

  const firstMsg = first.choices?.[0]?.message;
  if (!firstMsg) {
    return {
      text: "I couldn't compose a response. If this keeps happening, check your model and network settings.",
      data: { error: "empty_completion" }
    };
  }
  allMessages.push(firstMsg);

  // If the assistant decided to call tools, execute them and feed results back
  if (firstMsg.tool_calls && firstMsg.tool_calls.length > 0) {
    for (const call of firstMsg.tool_calls) {
      const { name, arguments: argsStr } = call.function || {};
      if (!name) continue;
      let args = {};
      try { args = argsStr ? JSON.parse(argsStr) : {}; } catch { args = {}; }

      const impl = TOOL_IMPL[name];
      let toolResult = { ok: false, error: `Unknown tool ${name}` };
      if (impl) toolResult = await impl(args);

      // Append tool result to conversation
      allMessages.push({
        role: "tool",
        tool_call_id: call.id,
        name,
        content: JSON.stringify(toolResult) // model can read this to craft final answer
      });
    }

    // Let the model produce the final plain-English answer
    const second = await withRetries(() =>
      client.chat.completions.create({
        model: process.env.OPENAI_MODEL || "gpt-4o-mini",
        temperature: 0.2,
        messages: allMessages
      })
    );

    const finalText = second.choices?.[0]?.message?.content?.trim();
    return {
      text: finalText || "I ran the requested action. Want me to tweak or fix anything?",
      // Optional: expose last tool result as details when ok=false (errors) or when parse/validate/build was used.
      data: extractLastToolData(allMessages)
    };
  }

  // No tools used; just return the model's plain text
  const plainText = firstMsg.content?.trim();
  return { text: plainText || "How can I help with FIX today?" };
}

function extractLastToolData(msgs) {
  const tools = msgs.filter(m => m.role === "tool");
  if (tools.length === 0) return undefined;
  try {
    return JSON.parse(tools[tools.length - 1].content);
  } catch {
    return undefined;
  }
}
