#!/usr/bin/env node

/**
 * Chat service HTTP server
 * Exposes POST /chat endpoint using existing chat modules
 */

// MUST be first so process.env is ready for all subsequent imports
import "./boot/env.js";
import express from 'express';
import cors from 'cors';
import { runToolChat } from './llm_chat.js';

const app = express();
const PORT = process.env.CHAT_PORT || 8787;
let llmStatus = null; // Track LLM status for health endpoint

// Import environment diagnostics
import { loadedEnvFiles, readEnv, mask } from "./boot/env.js";
import { API_KEY, MODEL, keyStatus } from "./llm/openai_client.js";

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

// Health check endpoint
app.get('/healthz', (req, res) => {
    res.json({
        ok: true,
        mode: process.env.LLM_MODE || 'fallback',
        llm: { ready: keyStatus.ok, reason: keyStatus.reason || null, model: MODEL },
        envfiles: loadedEnvFiles, // helpful to verify the right files are read
    });
});

// Unified chat endpoint using tool-calling
app.post('/chat', async (req, res) => {
    try {
        const { messages = [] } = req.body || {};
        
        // If messages is a single message (legacy format), convert to array
        if (req.body.message && !Array.isArray(messages)) {
            const message = req.body.message;
            const sessionId = req.body.session_id || generateSessionId();
            messages.push({ role: 'user', content: message });
        }
        
        const out = await runToolChat(messages);
        return res.json({ text: out.text, data: out.data });
    } catch (err) {
        console.error("[/chat] error", err?.status || "", String(err?.message || err));
        return res.json({
            text: "I hit an error calling the model or tools. Check your API key and network. Want me to retry?",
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
app.listen(PORT, async () => {
    console.log(`🚀 Chat service running on port ${PORT}`);
    console.log(`🔍 LLM Mode: ${process.env.LLM_MODE || 'off'}`);
    console.log(`🌐 CORS Origin: ${process.env.FRONTEND_ORIGIN || '*'}`);
    console.log(`📊 Health check: http://localhost:${PORT}/healthz`);
    
    // Environment diagnostics
    console.log("[env] loaded:", loadedEnvFiles);
    console.log(`[llm] model=${MODEL} key=${mask(API_KEY)} status=${keyStatus.reason || "ok"}`);
    
    // Set LLM status for health endpoint
    llmStatus = keyStatus;
});
