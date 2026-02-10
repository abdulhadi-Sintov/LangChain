import { tool } from "@langchain/core/tools";
import { z } from "zod";
import { db } from "./Database.js";
import { pool } from "./Database.js";
import sql from "mssql";

// SQL Query Tool - only allows SELECT queries

export const queryDB = tool(
  async ({ query }: { query: string }) => {
    if (!query.toLowerCase().startsWith("select")) {
      throw new Error("Only SELECT queries are allowed.");
    }
    console.log("query", query);
    return db.prepare(query).all();
    // const result = await pool.request().query(query);
    // return result.recordset;
  },
  {
    name: "query_database",
    description:
      "Run SELECT SQL queries on the employee database. Only SELECT queries are allowed.",
    schema: z.object({
      query: z.string(),
    }),
  }
);

// // Get the current local time

// export const getCurrentTime = tool(
//   async () => new Date().toLocaleTimeString(),
//   {
//     name: "get_current_time",
//     description: "Returns the current local time",
//     schema: z.object({}),
//   }
// );

// // List all tables in the database

// export const listTables = tool(
//   async () => {
//     return pool
//       .request()
//       .query(
//         `
//       SELECT TABLE_NAME
//       FROM INFORMATION_SCHEMA.TABLES
//       WHERE TABLE_TYPE = 'BASE TABLE'
//     `
//       )
//       .then((result) => result.recordset.map((row: any) => row.TABLE_NAME));
//   },
//   {
//     name: "list_tables",
//     description: "List all tables in the database",
//     schema: z.object({}),
//   }
// );

export const listTables = tool(
  async () => {
    const tables = db
      .prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
      `)
      .all();

    // ⬇️ SAME OUTPUT SHAPE AS MSSQL VERSION
    return tables.map((t: any) => t.name);
  },
  {
    name: "list_tables",
    description: "List all tables in the database",
    schema: z.object({}),
  }
);



// Describe a table

// export const describeTable = tool(
//   async ({ table }: { table: string }): Promise<{ COLUMN_NAME: string; DATA_TYPE: string }[]> => {
//     const result = await pool
//       .request()
//       .input("tableName", sql.NVarChar, table)
//       .query(`
//         SELECT COLUMN_NAME, DATA_TYPE
//         FROM INFORMATION_SCHEMA.COLUMNS
//         WHERE TABLE_NAME = @tableName
//       `);

//     return result.recordset;
//   },
//   {
//     name: "describe_table",
//     description: "Get column names and types for a table",
//     schema: z.object({
//       table: z.string(),
//     }),
//   }
// );

export const describeTable = tool(
  async ({ table }: { table: string }): Promise<
    { COLUMN_NAME: string; DATA_TYPE: string }[]
  > => {
    const columns = db
      .prepare(`PRAGMA table_info(${table})`)
      .all();

    // ⬇️ SAME SHAPE AS MSSQL TOOL
    return columns.map((c: any) => ({
      COLUMN_NAME: c.name,
      DATA_TYPE: c.type,
    }));
  },
  {
    name: "describe_table",
    description: "Get column names and types for a table",
    schema: z.object({
      table: z.string(),
    }),
  }
);


// const describe_foreign_keys = tool(
//   async ({ table }) => {
//     const query = `
//       SELECT 
//         cp.name AS column_name,
//         tr.name AS referenced_table,
//         cr.name AS referenced_column
//       FROM sys.foreign_keys fk
//       INNER JOIN sys.tables tp ON fk.parent_object_id = tp.object_id
//       INNER JOIN sys.tables tr ON fk.referenced_object_id = tr.object_id
//       INNER JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
//       INNER JOIN sys.columns cp ON fkc.parent_column_id = cp.column_id AND fkc.parent_object_id = cp.object_id
//       INNER JOIN sys.columns cr ON fkc.referenced_column_id = cr.column_id AND fkc.referenced_object_id = cr.object_id
//       WHERE tp.name = '${table}';
//     `;
//     console.log("FK QUERY:", query);  // Debug: Log the query to verify
//     try {
//   const result = await sql.query(query);
//   return result.recordset;
// } catch (error) {
//   console.error("FK FETCH ERROR:", error);
//   return [];  // Safe fallback
// }
//   },
//   {
//     name: "describe_foreign_keys",
//     description: "Get foreign key relationships for a table. Input: { table: string }. Output: Array of { column_name, referenced_table, referenced_column }.",
//     schema: {
//       type: "object",
//       properties: {
//         table: { type: "string" },
//       },
//       required: ["table"],
//     },
//   }
// );

export const describe_foreign_keys = tool(
  async ({ table }: { table: string }) => {
    // 1. Use the pool, not the global sql object
    const result = await pool
      .request()
      // 2. Use input parameters to prevent SQL Injection
      .input("tableName", sql.NVarChar, table)
      .query(`
        SELECT 
          fk.name AS constraint_name,
          tp.name AS table_name,
          cp.name AS column_name,
          tr.name AS referenced_table,
          cr.name AS referenced_column
        FROM sys.foreign_keys fk
        INNER JOIN sys.tables tp ON fk.parent_object_id = tp.object_id
        INNER JOIN sys.tables tr ON fk.referenced_object_id = tr.object_id
        INNER JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
        INNER JOIN sys.columns cp ON fkc.parent_column_id = cp.column_id AND fkc.parent_object_id = cp.object_id
        INNER JOIN sys.columns cr ON fkc.referenced_column_id = cr.column_id AND fkc.referenced_object_id = cr.object_id
        WHERE tp.name = @tableName; 
      `);

    return result.recordset;
  },
  {
    name: "describe_foreign_keys",
    description: "Get foreign key relationships for a specific table. Returns the column name, referenced table, and referenced column.",
    // 3. Use Zod for consistency
    schema: z.object({
      table: z.string().describe("The name of the table to look up foreign keys for"),
    }),
  }
);

export const getAllTableRelations = tool(
  async () => {
    const result = await pool.request().query(`
      SELECT 
        tp.name + '.' + cp.name + ' -> ' + tr.name + '.' + cr.name AS relationship
      FROM sys.foreign_keys fk
      INNER JOIN sys.tables tp ON fk.parent_object_id = tp.object_id
      INNER JOIN sys.tables tr ON fk.referenced_object_id = tr.object_id
      INNER JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
      INNER JOIN sys.columns cp ON fkc.parent_column_id = cp.column_id AND fkc.parent_object_id = cp.object_id
      INNER JOIN sys.columns cr ON fkc.referenced_column_id = cr.column_id AND fkc.referenced_object_id = cr.object_id
    `);

    // Returns a simple list like: ["Orders.CustomerID -> Customers.CustomerID", ...]
    return result.recordset.map((row: any) => row.relationship);
  },
  {
    name: "get_all_table_relations",
    description: "Get a list of ALL foreign key relationships in the entire database. Use this to understand how tables connect to each other.",
    schema: z.object({}),
  }
);
// 1. SEARCH TABLES (The "Semantic Compass")
// Helps the agent find tables by keyword without reading all 80 names every time.
// export const searchTables = tool(
//   async ({ query }: { query: string }) => {
//     const res = await pool.request().query("SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES");
//     const tables = res.recordset.map((r: any) => r.TABLE_NAME);
    
//     // Simple filter: Return tables that contain the user's keywords
//     return tables.filter((t: string) => 
//       t.toLowerCase().includes(query.toLowerCase())
//     ).slice(0, 10); 
//   },
//   {
//     name: "search_relevant_tables",
//     description: "Search for table names based on keywords. Use this first if you aren't sure which table to use.",
//     schema: z.object({ query: z.string() }),
//   }
// );

// 2. GET SAMPLE DATA (The "Data Inspector")
// Prevents the agent from guessing values like 'Male' vs 'M' or 'Active' vs 1.
// Tools.ts - Update your getSampleData (get_table_context) tool
export const getTableContext = tool(
  async ({ table }: { table: string }) => {
    try {
      const columns = db.prepare(`PRAGMA table_info("${table}")`).all();
      const fks = db.prepare(`PRAGMA foreign_key_list("${table}")`).all();
      const sample = db.prepare(`SELECT * FROM "${table}" LIMIT 3`).all();

      return JSON.stringify({
        tableName: table,
        columns: columns.map((c: any) => ({ name: c.name, type: c.type })),
        foreignKeys: fks.map((f: any) => ({ 
          from_column: f.from, 
          to_table: f.table, 
          to_key: f.to 
        })),
        sampleRows: sample
      });
    } catch (err) {
      return `Error fetching context for ${table}: ${err}`;
    }
  },
  {
    name: "get_table_context",
    description: "Examine table schema, foreign keys, and sample data. Required before JOINing.",
    schema: z.object({ table: z.string() }),
  }
);

// 2. Search Tables
export const searchTables = tool(
  async ({ query }: { query: string }) => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
    return JSON.stringify(tables.map((t: any) => t.name));
  },
  {
    name: "search_relevant_tables",
    description: "List all tables available in the database.",
    schema: z.object({ query: z.string() }),
  }
);



// Export all tools
 export const tools = {
   list_tables: listTables,
   describe_table: describeTable,
   query_database: queryDB,
//   get_current_time: getCurrentTime,
//   describe_foreign_keys:describe_foreign_keys,
//   get_all_table_relations: getAllTableRelations,
//   search_relevant_tables: searchTables,
//   get_table_context: getSampleData,
 };
