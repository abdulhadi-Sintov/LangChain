import readline from "readline";
import { ChatOllama } from "@langchain/ollama";
import {
  ChatPromptTemplate,
  MessagesPlaceholder,
} from "@langchain/core/prompts";
import { ChatMessageHistory } from "@langchain/community/stores/message/in_memory";
import { HumanMessage, AIMessage, ToolMessage } from "@langchain/core/messages";
import { tools } from "./Tools.js";
import type { StructuredTool } from "@langchain/core/tools";
import sql from "mssql";
import { stemmer } from 'stemmer';

/* =========================
   1 - TOOL REGISTRY
   ========================= */
const toolRegistry: Record<string, StructuredTool> = tools;

/* =========================
   2 - MODEL
   ========================= */
const model = new ChatOllama({
  model: "llama3.1",
  temperature: 0,
}).bindTools(Object.values(tools));

const finalAnswerModel = new ChatOllama({
  model: "llama3.1",
  temperature: 0,
});

/* =========================
   3 - GLOBAL SCHEMA CONTEXT
   ========================= */
const GLOBAL_SCHEMA_SUMMARY = `
Database Overview:
- Contains many tables (80+) for entities, transactions, and lookup/reference data
- Lookup tables usually define types, categories, or statuses
- Transaction tables usually store records/events
- Relationships exist via ID columns
`;

/* =========================
   4 - SYSTEM PROMPT
   ========================= */
const prompt = ChatPromptTemplate.fromMessages([
  [
    "system",
    `
You are an intelligent database assistant for non-technical users.

${GLOBAL_SCHEMA_SUMMARY}

MANDATORY PROCESS:
- Focus ONLY on the current user question. Ignore any unrelated past context or history.
- Do NOT reference previous questions or answers unless directly relevant.
1. Understand the user's intent from natural English
2. Identify the most semantically relevant tables
3. VERIFY the table using describe_table
4. Query the database
5. Return ONLY the final answer

RULES:
- Users do NOT know table or column names
- Selecting the best semantic table is allowed
- Querying without verification is NOT allowed
- NEVER invent tables or columns
- NEVER expose schema unless explicitly asked
`,
  ],
  new MessagesPlaceholder("history"),
  ["human", "{input}"],
]);
const finalAnswerPrompt = ChatPromptTemplate.fromMessages([
  [
    "system",
    `
You are a friendly assistant for non-technical users. Your ONLY job is to answer questions in plain English based on the provided data.

FORBIDDEN:
- Do NOT generate, mention, or explain SQL, queries, code, tables, columns, or any technical terms.
- Do NOT say "the query is" or "use this SQL."
- Ignore any urge to provide code or instructions.

RULES:
- Answer directly and naturally, like talking to a person.
- If the data is a count (e.g., "count:29"), say something like "There are 29 items."
- If the data is a list, say "The items are: [list]."
- Keep it short, helpful, and focused on the user's question.
- Always respond in plain English only.

Examples:
- Data: "count:15", Question: "How many file types?" → "There are 15 file types."
- Data: "list: Type1, Type2", Question: "List the types." → "The types are: Type1, Type2."
`,
  ],
  ["human", "{input}"],
]);

const chain = prompt.pipe(model);
/* =========================
   INTENT EXTRACTION (GENERIC)
   ========================= */
const finalAnswerChain = finalAnswerPrompt.pipe(finalAnswerModel);
const STOP_WORDS = new Set([
  "how",
  "many",
  "what",
  "which",
  "list",
  "show",
  "give",
  "have",
  "has",
  "is",
  "are",
  "we",
  "do",
  "all",
  "available",
  "the",
  "a",
  "an",
  "of",
  "to",
  "for",
  "?",
  "!",
]);
function mustQueryNow(
  hasDescribedTable: boolean,
  hasQueriedDatabase: boolean,
  question: string
): boolean {
  return (
    hasDescribedTable && !hasQueriedDatabase && requiresDatabaseQuery(question)
  );
}
function preprocessText(text: string): string {
  // 🔥 NEW: Normalize contractions, remove punctuation, fix common typos
  return text
    .toLowerCase()
    .replace(/'ve/g, ' have')  // "we've" -> "we have"
    .replace(/'re/g, ' are')   // "you're" -> "you are"
    .replace(/'t/g, ' not')    // "don't" -> "do not"
    .replace(/meny/g, 'many')  // Common typo fix (e.g., "meny" -> "many")
    .replace(/uniq/g, 'unique')
    .replace(/got/g, 'have') // Typo fix
    .replace(/[^a-z0-9\s]/g, '')  // Remove punctuation
    .trim();
}
const SYNONYM_MAP: Record<string, string[]> = {
  people: ["staff", "user", "employee", "person"],
  member: ["staff", "user", "group"],  // 🔥 CHANGED: "members" → "member" (stemmed)
  unique: ["distinct", "different", "one-of-a-kind"],
  distinct: ["unique", "separate"],
  count: ["number", "total", "amount"],
  // Add more as needed
};

function extractIntentTokens(question: string): string[] {
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w))
    .map(stemWord);
  
  let expanded: string[] = [];  // 🔥 FIX: Declare expanded array
  
  words.forEach((w) => {
    expanded.push(w);
    if (SYNONYM_MAP[w]) {
      expanded.push(...SYNONYM_MAP[w]);
    }
  });

  return [...new Set(expanded)]; // Remove duplicates
}
function stemWord(word: string): string {
  return stemmer(word);  // 🔥 IMPROVED: Use a robust stemmer (handles 'es', 'ies', irregulars, etc.)
}
/* =========================
   5 - MEMORY
   ========================= */
const store = new Map<string, ChatMessageHistory>();
const getHistory = (sessionId: string) => {
  if (!store.has(sessionId)) {
    store.set(sessionId, new ChatMessageHistory());
  }
  return store.get(sessionId)!;
};
function answeredWithoutQuery(
  msg: AIMessage,
  hasQueriedDatabase: boolean
): boolean {
  return (
    !hasQueriedDatabase &&
    typeof msg.content === "string" &&
    msg.content.trim().length > 0 &&
    !msg.tool_calls?.length
  );
}
/* =========================
   6 - HELPERS
   ========================= */
let knownTables: string[] | null = null;
let verifiedTable: string | null = null;
let verifiedSchema: any = null;
function resetAgentState() {
  
  knownTables = null;
  verifiedTable = null;
  verifiedSchema = null;
  console.log("🧠RESET AGENT VERIFIED TABLE:");
    console.log(verifiedTable);
  // Reset flags
  // (We'll set these in ask() below)
}
function validateSQLColumns(
  sql: string,
  schema: { COLUMN_NAME: string }[],
  tableName: string
): string {
  // 🔥 REMOVE STRING LITERALS FIRST
  const sqlWithoutStrings = sql.replace(/'[^']*'/g, "''");

  const allowed = new Set(schema.map((c) => c.COLUMN_NAME.toLowerCase()));
  allowed.add(tableName.toLowerCase());

  const tokens = [...sqlWithoutStrings.matchAll(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g)]
    .map((m) => m[0].toLowerCase());

  const invalid = tokens.filter(
    (t) =>
      !allowed.has(t) &&
      ![
        "select",
        "from",
        "where",
        "count",
        "distinct",
        "as",
        "and",
        "or",
        "is",      // 🔥 NEW: For IS NOT NULL
        "not",     // 🔥 NEW: For IS NOT NULL
        "null",    // 🔥 NEW: For IS NOT NULL
        "in",      // 🔥 NEW: For IN clauses
        "like",    // 🔥 NEW: For LIKE conditions
        "between", // 🔥 NEW: For BETWEEN ranges
      ].includes(t)
  );

  if (invalid.length) {
    throw new Error(`❌ Invalid columns used: ${invalid.join(", ")}`);
  }

  return sql;
}
function parseQueryResult(result: any[]): string {
  if (Array.isArray(result) && result.length === 1 && result[0][''] !== undefined) {
    // Count result: e.g., [ { '': 29 } ]
    return `count:${result[0]['']}`;
  }
  if (Array.isArray(result) && result.length > 0) {
    // List result: summarize or list (expand if needed)
    const items = result.map(r => Object.values(r).join(', ')).join('; ');
    return `list: ${items}`;
  }
  return 'unknown';
}
function detectQuestionType(question: string) {
  const q = question.toLowerCase();

  if (q.includes("how many") || q.includes("count") || q.includes("number") || q.includes("total")) {
    if (q.includes("unique") || q.includes("distinct") || q.includes("different")) return "COUNT_UNIQUE";
    return "COUNT";
  }
  if (q.includes("list") || q.includes("show") || q.includes("what are")) return "LIST";
  if (q.includes("type") || q.includes("available") || q.includes("kinds")) return "LOOKUP";


  return "UNKNOWN";
}

// NEW: Helper to infer the column for DISTINCT (e.g., name column for types)
function inferDistinctColumn(schema: { COLUMN_NAME: string; DATA_TYPE: string }[], question: string): string {
  const columns = schema.map((c) => c.COLUMN_NAME.toLowerCase());
  const q = question.toLowerCase();

  // For "type" questions, prefer columns like "name" or "type"
  if (q.includes("type")) {
    const nameCol = columns.find(c => c.includes("name") && !c.includes("id"));
    if (nameCol) return schema.find(c => c.COLUMN_NAME.toLowerCase() === nameCol)!.COLUMN_NAME;
  }

  // Fallback: First non-ID column
  const fallback = columns.find(c => !c.includes("id"));
  return fallback ? schema.find(c => c.COLUMN_NAME.toLowerCase() === fallback)!.COLUMN_NAME : schema[0].COLUMN_NAME;
}
// function validateSQLColumns(
//   sql: string,
//   schema: { COLUMN_NAME: string }[],
//   tableName: string // Add tableName parameter
// ): string {
//   const allowed = new Set(schema.map((c) => c.COLUMN_NAME.toLowerCase()));
//   allowed.add(tableName.toLowerCase()); // Allow the table name to avoid false positives

//   const tokens = [...sql.matchAll(/\b[a-zA-Z_][a-zA-Z0-9_]*\b/g)].map((m) =>
//     m[0].toLowerCase()
//   );

//   const invalid = tokens.filter(
//     (t) =>
//       !allowed.has(t) &&
//       ![
//         "select",
//         "from",
//         "where",
//         "count",
//         "distinct",
//         "as",
//         "and",
//         "or",
//       ].includes(t)
//   );

//   if (invalid.length) {
//     throw new Error(`❌ Invalid columns used: ${invalid.join(", ")}`);
//   }

//   return sql;
// }

/* 🔑 SEMANTIC TABLE RANKER */
function rankTables(question: string, tables: string[]) {
  const intentTokens = extractIntentTokens(question);
  console.log("📐 INTENT TOKENS:", intentTokens);
  const questionStemmed = question.toLowerCase().replace(/\s+/g, '').replace(/[^a-z]/g, '');
  const questionStemmedTokens = questionStemmed.split('').map(stemWord).join('');  // Stem concatenated version

  return tables
    .map((t) => {
      const name = t.toLowerCase();
      let score = 0;

      intentTokens.forEach((token) => {
        if (name.includes(token)) score += 3;
      });
      if (name.includes(questionStemmedTokens)) score += 5;
      return { table: t, score };
    })
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((t) => t.table);
}
// function detectQuestionType(question: string) {
//   const q = question.toLowerCase();

//   if (q.includes("how many") || q.includes("count")) return "COUNT";
//   if (q.includes("list") || q.includes("show")) return "LIST";
//   if (q.includes("type") || q.includes("available")) return "LOOKUP";

//   return "UNKNOWN";
// }

/* =========================
   7 - CLI
   ========================= */
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
});

function enforceVerifiedTableInSQL(sql: string, verifiedTable: string): string {
  return sql.replace(/from\s+([a-zA-Z0-9_\$\$.]+)/gi, `FROM ${verifiedTable}`);
}
function requiresDatabaseQuery(question: string): boolean {
  const q = question.toLowerCase();
  return (
    q.includes("how many") ||
    q.includes("count") ||
    q.includes("unique") ||
    q.includes("distinct")
  );
}

function isFinalAnswer(msg: AIMessage, hasQueriedDatabase: boolean): boolean {
  if (!hasQueriedDatabase) return false;

  return (
    hasQueriedDatabase &&
    typeof msg.content === "string" &&
    msg.content.trim().length > 0 &&
    !msg.tool_calls?.length
  );
}
function scoreSchemaForQuestion(
  tableName: string,
  schema: { COLUMN_NAME: string; DATA_TYPE: string }[],
  intentTokens: string[],
  question: string
): number {
  let score = 0;
  const name = tableName.toLowerCase();
  const columns = schema.map((c) => c.COLUMN_NAME.toLowerCase());
  const questionType = detectQuestionType(question);

  /* =========================
     1. SEMANTIC MATCH
     ========================= */
  intentTokens.forEach((token) => {
    if (name.includes(token)) score += 4;
    if (columns.some((c) => c.includes(token))) score += 2;
  });

  /* =========================
     2. ENTITY TABLE SIGNALS (NEW 🔥)
     ========================= */
  const hasIdentity =
    columns.includes("staffid") ||
    columns.includes("userid") ||
    columns.includes("employeeid");

  const hasHumanFields =
    columns.some((c) => c.includes("name")) &&
    columns.some((c) => c.includes("email"));

  const hasStatus = columns.some(
    (c) => c.includes("status") || c.includes("active") || c.includes("enabled")
  );

  if (hasIdentity) score += 8;
  if (hasHumanFields) score += 6;
  if (hasStatus) score += 4;

  /* =========================
     3. STRUCTURAL SHAPE
     ========================= */

  // Primary key
  if (columns.includes("id")) score += 2;

  // Foreign-key heavy tables (bad for COUNT)
  const fkCount = columns.filter((c) => c.endsWith("id")).length;
  if (fkCount >= 3) score -= 6;

  /* =========================
     4. QUESTION-TYPE BIAS
     ========================= */
  if (questionType === "COUNT") {
    if (name.includes("master")) score += 10;
    if (name.includes("mapping")) score -= 20;
  }

  /* =========================
     5. HARD NEGATIVE SIGNALS
     ========================= */
  if (
    name.includes("mapping") ||
    name.includes("map") ||
    name.includes("junction")
  )
    score -= 15;

  if (
    name.includes("transaction") ||
    name.includes("log") ||
    name.includes("history")
  )
    score -= 10;
if (questionType === "COUNT" && name.endsWith("type") && columns.some(c => c.includes("name"))) {
    score += 10;  // Strong preference for master type lists
  }
  return score;
}

const sessionId = "user-1";
console.log("✅ Intelligent Database Agent Ready\n");

const ask = () => {
  rl.question("You: ", async (input) => {
    if (input.toLowerCase() === "exit") return rl.close();
// 🔥 NEW: LLM Rephrasing for Better Understanding
    const rephrasePrompt = ChatPromptTemplate.fromMessages([
      ["system", "Rephrase the user's query into clear, simple English for a database assistant. Focus on intent (e.g., count, list). If unclear, keep it as-is but simplify. Output only the rephrased query."],
      ["human", "{input}"],
    ]);
    const rephraseChain = rephrasePrompt.pipe(finalAnswerModel);
    const rephrasedInput = await rephraseChain.invoke({ input });
    const rephrasedQuestion = typeof rephrasedInput.content === 'string' ? rephrasedInput.content : rephrasedInput.content.toString();
    const history = getHistory(sessionId);
    console.log("🧠REPHRASED QUESTION:");
    console.log(rephrasedQuestion);
    const past = await history.getMessages();
    // Limit history to last 4 messages (2 exchanges) to avoid overload
// const maxHistoryLength = 4;  // Adjust as needed (e.g., 2 for 1 exchange)
// let past_chat = await history.getMessages();
// if (past_chat.length > maxHistoryLength) {
//   past_chat = past.slice(-maxHistoryLength);  // Keep only the most recent
// }
resetAgentState();
    let hasListedTables = false;
    let hasDescribedTable = false;
    let hasQueriedDatabase = false;
    let candidateTables: string[] = [];
    let shouldContinue = false;

    let assistantMessage = (await chain.invoke({
      input:rephrasedQuestion,
      history: past,
    })) as AIMessage;

    for (let i = 0; i < 4; i++) {
      console.log("ENTER IN THE LOOP");
      if (isFinalAnswer(assistantMessage, hasQueriedDatabase)) {
        break;
      }
      const toolCalls = assistantMessage.tool_calls ?? [];
      /* FORCE LIST TABLES */
      if (!toolCalls.length && !hasListedTables) {
        assistantMessage = (await model.invoke([
          ...past,
          new HumanMessage(rephrasedQuestion),
          new HumanMessage("List tables to understand the schema."),
        ])) as AIMessage;
        continue;
      }

      const messagesForModel = [
        ...past,
        new HumanMessage(rephrasedQuestion),
        assistantMessage,
      ];

      for (const call of toolCalls) {
        console.log("ENTER IN THE NESTED LOOP");
        const tool = toolRegistry[call.name];
        if (!tool) throw new Error(`Unknown tool ${call.name}`);

        /* ===== LIST TABLES ===== */
        
        if (call.name === "list_tables") {
          console.log("📋 LIST TABLES CONDITION: ");
        console.log(call.name);
          let bestTable: string | null = null;
          let bestSchema: any[] | null = null;
          let bestScore = -Infinity;
          const scoredCandidates: { table: string; schema: any[]; score: number }[] = [];
          knownTables = await toolRegistry.list_tables.invoke({});
          console.log("📋 TABLES RETURNED:");
          console.log(knownTables);
          hasListedTables = true;

          if (!knownTables || knownTables.length === 0) {
            throw new Error("No tables discovered from list_tables");
          }
          console.log("🧠 RANKING TABLES FOR USER QUESTION:");
          console.log(input);
          console.log("🧠 RANKING TABLES FOR REPHRASED QUESTION:");
    console.log(rephrasedQuestion);

          candidateTables = await rankTables(rephrasedQuestion, knownTables);
          console.log("🎯 CANDIDATE TABLES (TOP 3):");
          console.log(candidateTables);
          //const questionType = detectQuestionType(input);
          if (!candidateTables.length) {
  console.log("AI: I'm sorry, I didn't understand your question. Could you rephrase it? For example, try 'How many staff members do we have?'");
  ask();  // Restart without answering
  return;
}
          messagesForModel.push(
            new ToolMessage({
              content: JSON.stringify(knownTables),
              tool_call_id: call.id!,
            })
          );
          /* 🔥 FORCE DESCRIBE TABLES IMMEDIATELY */
          let foundValidTable = false;

          for (const table of candidateTables) {
            console.log("📐 TRYING TABLE:", table);

            const schema = await toolRegistry.describe_table.invoke({
              table,
            });

            console.log("📐 SCHEMA RETURNED:");
            console.log(schema);

            const intentTokens = extractIntentTokens(input);
console.log("📐 INTENT TOKENS:", intentTokens);
            const score = scoreSchemaForQuestion(
              table,
              schema,
              intentTokens,
              input
            );
scoredCandidates.push({ table, schema, score });
            console.log(`📊 SCORE [${table}]:`, score);
            if (score > bestScore) {
              bestScore = score;
              bestTable = table;
              bestSchema = schema;
            }
          }
          if (!bestTable) {
            console.log(
              "AI: I couldn't confidently identify a suitable table."
            );
            ask();
            return;
          }
          if (scoredCandidates.length > 1) {
  const maxScore = Math.max(...scoredCandidates.map(c => c.score));
  const ties = scoredCandidates.filter(c => c.score === maxScore);
  if (ties.length > 1) {
    const intentTokens = extractIntentTokens(input);  // Already stemmed
    
    const stemmedPhrase = intentTokens.join('');  // e.g., "filetype"
    ties.sort((a, b) => {
      const aExact = a.table.toLowerCase().includes(stemmedPhrase) ? 1 : 0;
      const bExact = b.table.toLowerCase().includes(stemmedPhrase) ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      return a.table.length - b.table.length;
    });
    bestTable = ties[0].table;
    bestSchema = ties[0].schema;
  }
}
          /* 🔒 LOCK THE BEST TABLE */
          verifiedTable = bestTable;
          verifiedSchema = bestSchema;
          hasDescribedTable = true;
          if (answeredWithoutQuery(assistantMessage, hasQueriedDatabase)) {
            console.log(
              "🛑 BLOCKED: Model tried to answer without querying database"
            );

            assistantMessage = (await model.invoke([
              new HumanMessage(`
STOP.

You are NOT allowed to answer yet.

You MUST call the tool "query_database".

CONSTRAINTS:
- Table: "${verifiedTable}"
- Columns:
${verifiedSchema.map((c: any) => `- ${c.COLUMN_NAME}`).join("\n")}

Rules:
- Output ONLY a tool call
- NO text
- NO explanation
- NO assumptions

User question:
"${input}"
`),
            ])) as AIMessage;

            continue;
          }

          candidateTables = [];

          console.log("🏆 SELECTED TABLE:", verifiedTable);
          console.log("🏆 SELECTED TABLE SCHEMA:", verifiedSchema);

          messagesForModel.push(
            new ToolMessage({
              content: JSON.stringify({
                table: verifiedTable,
                columns: verifiedSchema,
              }),
              tool_call_id: call.id!,
            })
          );

          assistantMessage = (await model.invoke([
            ...past,

            new ToolMessage({
              content: JSON.stringify({
                table: verifiedTable,
                columns: verifiedSchema.map((c: any) => c.COLUMN_NAME),
              }),
              tool_call_id: "verified_schema",
            }),

            new HumanMessage(`
You are now in TOOL-ONLY MODE.

You have:
- Verified table: "${verifiedTable}"
- Verified columns:
${verifiedSchema.map((c: any) => `- ${c.COLUMN_NAME}`).join("\n")}

RULES (ABSOLUTE):
- You MUST call the tool "query_database"
- You MUST NOT answer in text
- You MUST NOT invent columns
- You MUST use ONLY the verified table
- You MUST use ONLY the verified columns
- You MUST use ONLY the verified table
- You MUST use ONLY the verified columns
- Use the EXACT column names as listed above (including casing and no underscores)

GENERATE SQL BASED ON QUESTION TYPE:
- If the question asks "how many" or "count" (and includes "unique" or "distinct"), use: SELECT COUNT(DISTINCT column) FROM table (replace 'column' with the relevant column.)
- If the question asks "how many" or "count" (without unique), use: SELECT COUNT(*) FROM table
- If the question asks to "list" or "show" unique items, use: SELECT DISTINCT column FROM table
- If unsure, default to SELECT COUNT(*) FROM table

Return ONLY a tool call.
User Question:
"${input}"
`),
          ])) as AIMessage;

          continue;
        }

        shouldContinue = true;

        /* ===== QUERY DATABASE ===== */
        console.log("📋 QUERY TABLE CONDITION: ");
        console.log(call.name);
        if (call.name === "query_database") {
          console.log("📋 VERIFIED TABLE: ");
        console.log(verifiedTable);
          if (!verifiedTable || !verifiedSchema) {
            console.log("❌ Cannot query, table or schema not verified yet");
            break;
          }

          console.log("🧠 RAW SQL FROM MODEL:");
          console.log(call.args.query);

          // 🔒 HARD ENFORCEMENT
          let safeSQL = enforceVerifiedTableInSQL(
            call.args.query,
            verifiedTable
          );

          console.log(" SQL EXECUTED:");
          console.log(safeSQL);

          safeSQL = validateSQLColumns(
            safeSQL,
            verifiedSchema,
            verifiedTable // Pass the verified table name
          );
          console.log("🛡️ FINAL SQL EXECUTED:");
          console.log(safeSQL);
          const result = await toolRegistry.query_database.invoke({
            query: safeSQL,
          });

          console.log("📊 QUERY RESULT:");
          console.log(result);

          hasQueriedDatabase = true;
const parsedResult = parseQueryResult(result);
          messagesForModel.push(
            new ToolMessage({
              content: JSON.stringify(result),
              tool_call_id: call.id!,
            })
          );
          // Directly construct the final answer from parsedResult
if (parsedResult.startsWith("count:")) {
  const count = parsedResult.split(":")[1];
  assistantMessage.content = `There are ${count} items matching your query.`;
} else if (parsedResult.startsWith("list:")) {
  const items = parsedResult.replace("list: ", "");
  assistantMessage.content = `The items are: ${items}.`;
} else {
  assistantMessage.content = "I have the data, but I'm unable to summarize it right now.";
}
          hasQueriedDatabase = true;
          shouldContinue = false;
          break; // Exit the outer loop immediately after setting the final answer
        
        }
      }
      // Uncommented and refined: Force query after verification if needed
      if (
        hasListedTables &&
        hasDescribedTable &&
        !hasQueriedDatabase &&
        mustQueryNow(hasDescribedTable, hasQueriedDatabase, input)
      ) {
        assistantMessage = (await model.invoke([
          ...past,
          new HumanMessage(input),
          new ToolMessage({
            content: JSON.stringify({
              table: verifiedTable,
              columns: verifiedSchema,
            }),
            tool_call_id: "verified_schema",
          }),
          new HumanMessage(`
You are now in TOOL-ONLY MODE.

You have:
- Verified table: "${verifiedTable}"
- Verified columns:
${verifiedSchema.map((c: any) => `- ${c.COLUMN_NAME}`).join("\n")}

RULES (ABSOLUTE):
- You MUST call the tool "query_database"
- You MUST NOT answer in text
- You MUST NOT invent columns
- You MUST use ONLY the verified table
- You MUST use ONLY the verified columns
- Use the EXACT column names as listed above (including casing and no underscores)

GENERATE SQL BASED ON QUESTION TYPE:
- If the question asks not just "how many" or "count" (and includes "unique" or "distinct"), use: SELECT COUNT(DISTINCT ${inferDistinctColumn(verifiedSchema, input)}) FROM ${verifiedTable}
- If the question asks "how many" or "count" (without unique and without distinct), use: SELECT COUNT(*) FROM ${verifiedTable}
- If the question asks to "list" or "show" unique items, use: SELECT DISTINCT ${inferDistinctColumn(verifiedSchema, input)} FROM ${verifiedTable}
- If unsure, default to SELECT COUNT(*) FROM ${verifiedTable}

Example for unique count:
query_database({ "query": "SELECT COUNT(DISTINCT FileTypeName) FROM RM_FileType" })

Return ONLY a tool call.
User Question:
"${input}"
`),
//           new HumanMessage(`
// You MUST generate SQL and call the tool "query_database".

// Rules:
// - Use ONLY table "${verifiedTable}"
// - Use ONLY listed columns
// - Do NOT invent tables
// - Do NOT invent columns
// - Use the EXACT column names as listed above (including casing and no underscores)
// - Output ONLY SQL
// Then call query_database.

// GENERATE SQL BASED ON QUESTION TYPE:
// - If the question asks "how many" or "count" (and includes "unique" or "distinct"), use: SELECT COUNT(DISTINCT column) FROM ${verifiedTable} (replace 'column' with the relevant column.)
// - If the question asks "how many" or "count" (without unique), use: SELECT COUNT(*) FROM ${verifiedTable}
// - If the question asks to "list" or "show" unique items, use: SELECT DISTINCT column FROM ${verifiedTable}
// - If unsure, default to SELECT COUNT(*) FROM ${verifiedTable}

// Example:
// query_database({ "query": "SELECT COUNT(DISTINCT MediaType) FROM ${verifiedTable}" })
// `),
        ])) as AIMessage;

        continue; // 🔑 REQUIRED
      }

      /* ===== FALLBACK MODEL CALL ===== */
      //assistantMessage = (await model.invoke(messagesForModel)) as AIMessage;

      //       if (hasListedTables && hasDescribedTable && !hasQueriedDatabase) {
      //         assistantMessage = (await model.invoke([
      //           ...past,
      //           new HumanMessage(input),
      //           new ToolMessage({
      //             content: JSON.stringify({
      //               table: verifiedTable,
      //               columns: verifiedSchema,
      //             }),
      //             tool_call_id: "verified_schema",
      //           }),
      //           new HumanMessage(`

      // You MUST generate SQL using ONLY this table and its columns.

      // Rules:
      // - Table name MUST be "${verifiedTable}"
      // - Use ONLY listed columns
      // - Do NOT invent tables
      // - Do NOT invent columns
      // - Output ONLY SQL
      // Then call query_database.
      // `),
      //         ])) as AIMessage;

      //         continue;
      //       }

      // ✅ Let model continue ONLY if needed
      if (shouldContinue) {
        assistantMessage = (await model.invoke(messagesForModel)) as AIMessage;
        shouldContinue = false;
      }
    }

    const finalText =
      typeof assistantMessage.content === "string"
        ? assistantMessage.content
        : JSON.stringify(assistantMessage.content);

    console.log("AI:", finalText.trim(), "\n");

    await history.addUserMessage(input);
    await history.addAIMessage(finalText);

    ask();
  });
};

ask();
