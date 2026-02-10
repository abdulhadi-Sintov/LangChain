import { db } from "./Database.js";
import { ChatOllama } from "@langchain/ollama";
import { pool } from "./Database.js";
import sql from "mssql";
import { pipeline } from "@xenova/transformers";

// --------------------
// 1. Setup Ollama LLM
// --------------------
const llm = new ChatOllama({
  model: "llama3.1",
  temperature: 0,
  streaming: false,
  numCtx: 16384,
});

const CANONICAL_QUESTIONS: string[] = [];
let embedder: any = null;
function addRuntimeQuestions(original: string, rephrased: string) {
  // Clear previous runtime questions
  CANONICAL_QUESTIONS.length = 0;

  // Add original and rephrased
  CANONICAL_QUESTIONS.push(original, rephrased);
}
async function getEmbedder() {
  if (!embedder) {
    embedder = await pipeline(
      "feature-extraction",
      "Xenova/all-MiniLM-L6-v2"
    );
  }
  return embedder;
}
const SIMILARITY_THRESHOLD = 0.9; // adjust as needed

async function normalizeQuestion(userQuestion: string): Promise<string> {
  const embedder = await getEmbedder();
  const userEmbedding = await embedder(userQuestion, { pooling: "mean", normalize: true });

  let bestMatch = "";
  let bestScore = -Infinity;
console.log(CANONICAL_QUESTIONS)
  for (const canonical of CANONICAL_QUESTIONS) {
    const canonicalEmbedding = await embedder(canonical, { pooling: "mean", normalize: true });
    const score = userEmbedding.data.reduce(
      (sum: number, v: number, i: number) => sum + v * canonicalEmbedding.data[i],
      0
    );

    if (score > bestScore) {
      bestScore = score;
      bestMatch = canonical;
    }
    console.log(score);
console.log(canonical);
  }
console.log(bestMatch);
console.log(userEmbedding);
  // only return canonical if similarity is high
  if (bestScore >= SIMILARITY_THRESHOLD) return bestMatch;
  return userQuestion;
}

async function getSchemaDescription(): Promise<string> {
  // Tables
  const tablesResult = await pool.request().query(`
    SELECT TABLE_NAME
    FROM INFORMATION_SCHEMA.TABLES
    WHERE TABLE_TYPE = 'BASE TABLE'
  `);

  let schema = "Tables:\n";

  for (const row of tablesResult.recordset) {
    const table = row.TABLE_NAME;

    const columnsResult = await pool.request()
      .input("table", sql.NVarChar, table)
      .query(`
        SELECT COLUMN_NAME
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_NAME = @table
      `);

    schema += `- ${table} (${columnsResult.recordset
      .map((c: any) => c.COLUMN_NAME)
      .join(", ")})\n`;
  }

  // Relationships
  schema += "\nRelationships:\n";

  const fkResult = await pool.request().query(`
    SELECT
      OBJECT_NAME(fk.parent_object_id) AS table_name,
      c1.name AS column_name,
      OBJECT_NAME(fk.referenced_object_id) AS ref_table,
      c2.name AS ref_column
    FROM sys.foreign_keys fk
    JOIN sys.foreign_key_columns fkc
      ON fk.object_id = fkc.constraint_object_id
    JOIN sys.columns c1
      ON fkc.parent_object_id = c1.object_id
     AND fkc.parent_column_id = c1.column_id
    JOIN sys.columns c2
      ON fkc.referenced_object_id = c2.object_id
     AND fkc.referenced_column_id = c2.column_id
  `);

  for (const fk of fkResult.recordset) {
    schema += `- ${fk.table_name}.${fk.column_name} → ${fk.ref_table}.${fk.ref_column}\n`;
  }

  return schema;
}
function extractText(content: any): string {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((c) => (typeof c.text === "string" ? c.text : ""))
      .join("");
  }

  return "";
}
function normalizeSQL(sql: string): string {
  return sql
    .replace(/```sql/gi, "")
    .replace(/```/g, "")
    .trim()
    .replace(/;$/, ""); // optional: remove trailing semicolon
}
async function rephraseQuestion(question: string): Promise<string> {
  const prompt = `
You rewrite user questions into clear, explicit, neutral English.

Rules:
- Preserve original intent
- Remove ambiguity
- Do NOT assume schema
- Do NOT add meaning
- Output ONLY the rewritten question

Input:
${question}
`;

  const response = await llm.invoke(prompt);
  return extractText(response.content).trim();
}

export async function askDatabase(question: string, maxRetries: number = 2) {
  let attempt = 0;
  let sqlQuery = "";
  const rephrasedQuestion = await rephraseQuestion(question);
  addRuntimeQuestions(question, rephrasedQuestion);

  console.log("\nUSER QUESTION:", question);
  console.log("REPHRASED QUESTION:", rephrasedQuestion);
const normalizedIntent = await normalizeQuestion(rephrasedQuestion);
console.log("\INTENT ENGLISH HERE:\n", normalizedIntent);
  while (attempt <= maxRetries) {
    const prompt = `
You are a senior SQL Server (MSSQL) expert. Generate ONLY one valid SELECT query based on the question and schema. Follow these rules strictly:

- Use ONLY the provided schema. Do not assume columns or tables not listed.
- Use correct column names and MSSQL syntax ONLY.
- For questions about "lists", "names", or multiple items, use SELECT with appropriate columns (e.g., SELECT name FROM ...).
- For questions implying a single item (e.g., "which", "top"), use TOP 1 with ORDER BY if needed.
- Treat synonyms like "expert in", "knows", "proficient in" as equivalent to checking a proficiency or skill level (e.g., WHERE proficiency = 'expert' or similar).
- Always use JOINs for relationships if needed (based on schema foreign keys).
- Output ONLY the SQL query. No explanations, no markdown, no extra text.

Schema:
${await getSchemaDescription()}



 user question:
${normalizedIntent}
`;

    try {
      // Generate SQL
      const response = await llm.invoke(prompt);
      const rawSQL = extractText(response.content);
      sqlQuery = normalizeSQL(rawSQL);

      if (!/^select\b/i.test(sqlQuery)) {
        throw new Error("Generated query is not a SELECT statement.");
      }

      console.log(`\nAttempt ${attempt + 1} - GENERATED SQL:\n`, sqlQuery);

      // Execute the query
      const result = await pool.request().query(sqlQuery);
      console.log("\nResult:\n", result.recordset);

      return result.recordset;
    } catch (error) {
      console.error(`Attempt ${attempt + 1} failed:`, error);
      attempt++;
      if (attempt > maxRetries) {
        if (error instanceof Error) {throw new Error(`Failed to generate valid SQL after ${maxRetries + 1} attempts. Last error: ${error.message}`);}
        else {
    console.error(String(error));
  }
      }
      // On retry, the prompt remains the same, but you could refine it further if needed (e.g., append error details).
    }
  }
}
// --------------------
// 5. Example Call
// --------------------
askDatabase("how many staff members we have?");

//***********ASKED QUESTIONS############# */

//which employee knows sql
//how many Skills have expert ?
//name of Skills are expert?
//name of employees are expert in sql?
//name of employees are not expert in sql
//List of employees who are expert in SQL?
//How many employees are expert ?
//name of employees are expert ?
//How many people we have?
//give me list of all people names
//i want list of all names of people we have?
//is hamza added in our DB ?