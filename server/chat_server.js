/**
 * LLM-First MVP: Single-pass tool-calling chat server
 * Frontend POSTs to /chat with {message}, gets plain text back
 */

import express from 'express';
import cors from 'cors';
import OpenAI from 'openai';
import { tools } from './tools.js';
import * as fixEngine from './call_fix_engine.js';
import 'dotenv/config';

const app = express();
const PORT = process.env.PORT || 3001;

// Initialize OpenAI client
const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

// CORS configuration
const corsOptions = {
  origin: process.env.FRONTEND_ORIGIN || '*',
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));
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

// Root route
app.get("/", (req, res) => {
  res.json({ ok: true, msg: "Chat server running" });
});

// Health check
app.get("/health", (_, res) => {
  res.json({ ok: true });
});

// Main chat endpoint - LLM-first single-pass
app.post("/chat", async (req, res) => {
  try {
    const { message } = req.body;
    
    if (!message || typeof message !== 'string') {
      return res.status(400).json({ 
        text: "Please provide a message to continue." 
      });
    }

    console.log(`[/chat] Processing: "${message}"`);

    // Create the initial messages array
    const messages = [
      {
        role: "system",
        content: `You are a FIX trading assistant. Single-pass, tool-first.
Goals:
- Choose tools when useful (parse_fix, build_fix, validate_fix, lookup_tag, explain_exec_report).
- If inputs are missing for a tool (e.g., price for limit), ask ONE clarifying question.
- If a tool fails, briefly explain and ask for the minimum next input.
- Final output to the user must be plain English, no JSON, no code fences unless showing FIX string.
- Be concise and domain-correct. Do not invent fields.

Formatting:
- For FIX strings, show them in a single inline code block when helpful.
- Otherwise, keep answers to 2–6 short sentences.`
      },
      {
        role: "user",
        content: message
      }
    ];

    // Make the initial LLM call with tools
    const completion = await openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      messages,
      tools,
      tool_choice: "auto"
    });

    const responseMessage = completion.choices[0].message;
    
    // If no tools were called, return the response directly
    if (!responseMessage.tool_calls || responseMessage.tool_calls.length === 0) {
      return res.json({ text: responseMessage.content });
    }

    // Execute tool calls and collect results
    const toolResults = [];
    
    for (const toolCall of responseMessage.tool_calls) {
      try {
        const functionName = toolCall.function.name;
        const functionArgs = JSON.parse(toolCall.function.arguments);
        
        console.log(`[/chat] Executing tool: ${functionName}`, functionArgs);
        
        let result;
        
        switch (functionName) {
          case 'lookup_tag':
            result = await fixEngine.lookupTag(functionArgs.tag);
            break;
          case 'parse_fix':
            result = await fixEngine.parseFix(functionArgs.raw_fix);
            break;
          case 'validate_fix':
            result = await fixEngine.validateFix(functionArgs.raw_fix);
            break;
          case 'build_fix':
            result = await fixEngine.buildFix(functionArgs);
            break;
          case 'explain_exec_report':
            result = await fixEngine.explainExecReport(functionArgs.raw_fix);
            break;
          default:
            throw new Error(`Unknown tool: ${functionName}`);
        }
        
        toolResults.push({
          tool_call_id: toolCall.id,
          role: "tool",
          content: JSON.stringify(result)
        });
        
      } catch (error) {
        console.error(`[/chat] Tool execution failed:`, error);
        
        // Add error result to let LLM handle it gracefully
        toolResults.push({
          tool_call_id: toolCall.id,
          role: "tool",
          content: JSON.stringify({ 
            error: `Tool execution failed: ${error.message}` 
          })
        });
      }
    }

    // Add tool results to messages and get final response
    const finalMessages = [
      ...messages,
      responseMessage,
      ...toolResults
    ];

    const finalCompletion = await openai.chat.completions.create({
      model: process.env.OPENAI_MODEL || "gpt-4o-mini",
      messages: finalMessages
    });

    const finalText = finalCompletion.choices[0].message.content;
    
    console.log(`[/chat] Final response: "${finalText}"`);
    
    // Return only the plain text to the frontend
    res.json({ text: finalText });

  } catch (error) {
    console.error("[/chat] Error:", error);
    
    // Return a user-friendly error message
    res.status(500).json({ 
      text: "Sorry, I hit an error. Try again in a moment." 
    });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 LLM-First MVP chat server running on port ${PORT}`);
  console.log(`📊 Health check: http://localhost:${PORT}/health`);
  console.log(`🔧 FIX Engine URL: ${process.env.FIX_ENGINE_URL || 'http://localhost:8000'}`);
});
