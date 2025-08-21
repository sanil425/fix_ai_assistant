#!/usr/bin/env node

/**
 * Chat service HTTP server
 * Exposes POST /chat endpoint using existing chat modules
 */

// MUST be first so process.env is ready for all subsequent imports
import "./boot/env.js";
import express from 'express';
import cors from 'cors';
import { runToolChat, llmDebug } from './llm_chat.js';

const app = express();
const PORT = process.env.CHAT_PORT || 8787;

function toStr(x) {
  if (x == null) return "";
  if (typeof x === "string") return x;
  if (typeof x === "number" || typeof x === "boolean") return String(x);
  if (typeof x === "object") {
    if (typeof x.content === "string") return x.content;
    if (typeof x.text === "string") return x.text;
    if (typeof x.message === "string") return x.message;
    if (x.content && typeof x.content.text === "string") return x.content.text;
    try { return JSON.stringify(x); } catch { return ""; }
  }
  return "";
}

function normalizeMessages(raw = []) {
  console.log("normalizeMessages input:", JSON.stringify(raw));
  const out = [];
  for (const m of raw) {
    console.log("processing message:", JSON.stringify(m));
    const role = ["system","user","assistant"].includes(m?.role) ? m.role :
                 (["user","assistant"].includes(m?.author) ? m.author : undefined);
    console.log("role:", role);
    const content = toStr(m?.content ?? m?.text ?? m?.message);
    console.log("content:", content);
    if (!role || !content?.trim()) {
      console.log("skipping message - no role or content");
      continue;
    }
    out.push({ role, content: content.trim() });
  }
  console.log("normalizeMessages output:", JSON.stringify(out));
  return out.slice(-10);
}



// CORS configuration - allow frontend origin or all origins
// TODO: Tighten CORS for production by setting FRONTEND_ORIGIN
const corsOptions = {
    origin: process.env.FRONTEND_ORIGIN || '*',
    methods: ['GET', 'POST'],
    allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));

// JSON body parsing with 200kb limit
app.use(express.json({ limit: '200kb' }));

// Request logging middleware
app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
        const duration = Date.now() - start;
        console.log(`${req.method} ${req.path} ${res.statusCode} ${duration}ms`);
    });
    next();
});

/**
 * Generate a simple session ID (timestamp + random)
 * @returns {string} Session ID
 */
// Simple session ID generator for legacy format support
function generateSessionId() {
    return `sess_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

// Legacy processChatMessage function removed - now using unified tool-calling

// health
app.get("/healthz", (_, res) => res.status(200).send("ok"));

// echo to verify frontend payload shape
app.post("/echo", (req, res) => {
  res.set("X-Chat-Handler", "echo");
  res.json({ received: req.body });
});

// --- unified tool-calling chat ---
app.post("/chat", async (req, res) => {
  try {
    // Handle both legacy format { message: "..." } and new format { messages: [...] }
    let messages = req.body?.messages || [];
    if (!Array.isArray(messages) && req.body?.message) {
      // Legacy format: convert to new format
      messages = [{ role: "user", content: req.body.message }];
    }
    
    console.log("[/chat] input messages:", JSON.stringify(messages));
    const normalizedMessages = normalizeMessages(messages);
    console.log("[/chat] normalized messages:", JSON.stringify(normalizedMessages));
    
    if (!normalizedMessages.length) {
      res.set("X-Chat-Handler", "tool-calling");
      return res.json({ text: "I didn't receive a valid message.", data: { error: "empty_messages" } });
    }
    const out = await runToolChat(normalizedMessages);

    // visible proof in Network tab
    res.set("X-Chat-Handler", "tool-calling");
    res.set("X-Tool-Calls", String(llmDebug.lastToolCalls.length));
    res.set("X-Model", String(llmDebug.lastModel || ""));

    const DEBUG = process.env.DEBUG_CHAT === "1";
    return res.json({
      text: typeof out.text === "string" ? out.text : "Here's what I found.",
      data: out.data || null,
      meta: DEBUG ? {
        toolCalls: llmDebug.lastToolCalls,
        messagesWindow: llmDebug.lastMessagesWindow,
        model: llmDebug.lastModel
      } : undefined
    });
  } catch (err) {
    console.error("[/chat] error", String(err?.message || err));
    res.set("X-Chat-Handler", "tool-calling");
    return res.json({
      text: "I hit an error calling the model/tools.",
      data: { error: String(err?.message || err) }
    });
  }
});



// 404 handler
app.use('*', (req, res) => {
    res.status(404).json({
        error: {
            code: 'NOT_FOUND',
            message: 'Endpoint not found'
        }
    });
});

// Global error handler
app.use((error, req, res, next) => {
    console.error('Unhandled error:', error.message);
    
    res.status(500).json({
        error: {
            code: 'INTERNAL_ERROR',
            message: 'An unexpected error occurred'
        }
    });
});

// Start server
app.listen(PORT, () => {
    console.log(`🚀 Chat service running on port ${PORT}`);
    console.log(`🔍 LLM Mode: ${process.env.LLM_MODE || 'off'}`);
    console.log(`🌐 CORS Origin: ${process.env.FRONTEND_ORIGIN || '*'}`);
    console.log(`📊 Health check: http://localhost:${PORT}/healthz`);
});
