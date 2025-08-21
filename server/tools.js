/**
 * Tool schemas for OpenAI function calling API
 */

export const tools = [
  {
    type: "function",
    function: {
      name: "lookup_tag",
      description: "Get information about a FIX tag from the knowledge base",
      parameters: {
        type: "object",
        properties: {
          tag: {
            type: "number",
            description: "The FIX tag number to look up"
          }
        },
        required: ["tag"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "parse_fix",
      description: "Parse a raw FIX string into individual fields",
      parameters: {
        type: "object",
        properties: {
          raw_fix: {
            type: "string",
            description: "The raw FIX message string to parse"
          }
        },
        required: ["raw_fix"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "validate_fix",
      description: "Validate a FIX message against specifications and rules",
      parameters: {
        type: "object",
        properties: {
          raw_fix: {
            type: "string",
            description: "The raw FIX message string to validate"
          }
        },
        required: ["raw_fix"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "build_fix",
      description: "Build a FIX message from individual field values",
      parameters: {
        type: "object",
        properties: {
          symbol: {
            type: "string",
            description: "The trading symbol (e.g., AAPL)"
          },
          side: {
            type: "string",
            enum: ["buy", "sell"],
            description: "Buy or sell side"
          },
          qty: {
            type: "number",
            description: "Quantity of shares"
          },
          ordType: {
            type: "string",
            enum: ["market", "limit"],
            description: "Order type"
          },
          price: {
            type: "number",
            description: "Limit price (required for limit orders)"
          }
        },
        required: ["symbol", "side", "qty", "ordType"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "explain_exec_report",
      description: "Explain an execution report message in human terms",
      parameters: {
        type: "object",
        properties: {
          raw_fix: {
            type: "string",
            description: "The raw FIX execution report to explain"
          }
        },
        required: ["raw_fix"]
      }
    }
  }
];
