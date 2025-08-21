// server/llm_chat.js
import OpenAI from "openai";
import {
  fixBuild,
  fixParse,
  fixValidate,
  fixLookup,
  fixExplain
} from "../chat/tools.js";

// ---- DEBUG SNAPSHOT (exported) ----
export const llmDebug = {
  lastToolCalls: [],
  lastMessagesWindow: 0,
  lastModel: null
};

function sanitizeText(s) {
  if (!s || typeof s !== "string") return "";
  const t = s.trim();
  if (t.startsWith("{") || t.startsWith("[")) {
    try {
      const j = JSON.parse(t);
      if (typeof j === "string") return j;
      if (j.text && typeof j.text === "string") return j.text;
      if (j.message && typeof j.message === "string") return j.message;
      return JSON.stringify(j, null, 2);
    } catch (_) { /* fallthrough */ }
  }
  return t.replace(/^```[a-zA-Z]*\n?/, "").replace(/```$/, "").trim();
}

async function safeCall(fn, args) {
  try { const out = await fn(args); return { ok: true, data: out }; }
  catch (err) { return { ok: false, error: String(err?.message || err) }; }
}

// Tool map
const TOOL_IMPL = {
  lookup_tag: async ({ query }) => safeCall(fixLookup, query),
  explain_type: async ({ raw_fix }) => safeCall(fixExplain, raw_fix),
  build_fix: async (args) => safeCall(fixBuild, args),
  parse_fix: async ({ raw_fix, delimiter = "|" }) => safeCall(fixParse, raw_fix),
  validate_fix: async ({ raw_fix }) => safeCall(fixValidate, raw_fix),
};

// Tool schemas for OpenAI
export const TOOLS = [
  {
    type: "function",
    function: {
      name: "lookup_tag",
      description: "Get canonical info about a FIX tag or field from the local knowledge base.",
      parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] }
    }
  },
  {
    type: "function",
    function: {
      name: "explain_type",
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
      name: "build_fix",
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
      name: "parse_fix",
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
      name: "validate_fix",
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

export const SYSTEM_PROMPT = `
You are a FIX Knowledge Assistant.
- Prefer calling tools for facts and FIX operations (lookup, explain type, build, parse, validate).
- Do NOT invent facts that should come from the tools.
- If inputs are incomplete, say what's missing in one sentence and suggest next step.
- Final reply MUST be concise PLAIN ENGLISH ONLY (no JSON, no code fences).
`;

function getClient() {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error("Missing OPENAI_API_KEY");
  llmDebug.lastModel = process.env.OPENAI_MODEL || "gpt-4o-mini";
  return new OpenAI({ apiKey: key, timeout: 30000 });
}

async function withRetries(fn, { attempts=3, initialDelayMs=400 } = {}) {
  let lastErr;
  for (let i=0; i<attempts; i++) {
    try { return await fn(); } catch (err) {
      lastErr = err;
      const status = err?.status || err?.response?.status;
      if (status && status < 500 && status !== 429) break;
      await new Promise(r => setTimeout(r, initialDelayMs * (2**i)));
    }
  }
  throw lastErr;
}

export async function runToolChat(messages) {
  const client = getClient();
  const trimmed = messages.slice(-10);
  llmDebug.lastMessagesWindow = trimmed.length;
  llmDebug.lastToolCalls = []; // reset

  const first = await withRetries(() => client.chat.completions.create({
    model: llmDebug.lastModel,
    temperature: 0.2,
    messages: [{ role:"system", content: SYSTEM_PROMPT }, ...trimmed],
    tools: TOOLS,
    tool_choice: "auto"
  }));

  let convo = [{ role:"system", content: SYSTEM_PROMPT }, ...trimmed];
  const m1 = first.choices?.[0]?.message;
  if (!m1) return { text: "I couldn't compose a response.", data: { error: "empty_completion" } };
  convo.push(m1);

  if (m1.tool_calls?.length) {
    for (const call of m1.tool_calls) {
      const { name, arguments: argstr } = call.function || {};
      let args = {};
      try { args = argstr ? JSON.parse(argstr) : {}; } catch {}
      llmDebug.lastToolCalls.push({ name, args }); // ---- record
      const impl = TOOL_IMPL[name];
      const result = impl ? await impl(args) : { ok:false, error:`Unknown tool: ${name}` };
      convo.push({ role:"tool", tool_call_id: call.id, name, content: JSON.stringify(result) });
    }
    const second = await withRetries(() => client.chat.completions.create({
      model: llmDebug.lastModel,
      temperature: 0.2,
      messages: convo
    }));
    const finalRaw = second.choices?.[0]?.message?.content || "";
    return { text: sanitizeText(finalRaw), data: extractLastToolData(convo) };
  }

  // optional strictness: if FIX-y query but no tools used, annotate in data
  const finalRaw = m1.content || "";
  return {
    text: sanitizeText(finalRaw),
    data: /tag|35=|ClOrdID|NewOrder|parse|validate|order/i.test(finalRaw) ? { note: "no_tool_called" } : undefined
  };
}

function extractLastToolData(msgs) {
  const t = msgs.filter(x => x.role === "tool");
  if (!t.length) return undefined;
  try { return JSON.parse(t[t.length - 1].content); } catch { return undefined; }
}
