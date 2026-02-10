import { DatabaseSync } from "node:sqlite";
import sql from "mssql";

export const db = new DatabaseSync("employee.db");

// ***********Initialize the database with a sample table and data*************

// db.exec(`
//     DROP TABLE IF EXISTS employees;
// CREATE TABLE employees (
// id INTEGER PRIMARY KEY AUTOINCREMENT,
// name TEXT NOT NULL,
// department TEXT NOT NULL,
// salary INTEGER NOT NULL
// );
//     `);

//     db.prepare(`
// INSERT INTO employees (name, department, salary)
// VALUES ('Ali', 'Engineering', 90000),
//        ('Nouman', 'Marketing', 75000),
//        ('Hadi', 'Sales', 80000);
//     `).run();






// 1. Turn off FKs temporarily so we can drop tables safely
// db.exec("PRAGMA foreign_keys = OFF;");

// db.exec(`
//   DROP TABLE IF EXISTS salaries;
//   DROP TABLE IF EXISTS employees;
//   DROP TABLE IF EXISTS departments;

//   CREATE TABLE departments (
//     DepartmentId INTEGER PRIMARY KEY AUTOINCREMENT,
//     DepartmentName TEXT NOT NULL
//   );

//   CREATE TABLE employees (
//     EmployeeId INTEGER PRIMARY KEY AUTOINCREMENT,
//     Name TEXT NOT NULL,
//     Email TEXT NOT NULL,
//     DepartmentId INTEGER,
//     IsActive INTEGER DEFAULT 1,
//     FOREIGN KEY (DepartmentId) REFERENCES departments(DepartmentId)
//   );

//   CREATE TABLE salaries (
//     SalaryId INTEGER PRIMARY KEY AUTOINCREMENT,
//     EmployeeId INTEGER,
//     Amount INTEGER NOT NULL,
//     EffectiveDate TEXT NOT NULL,
//     FOREIGN KEY (EmployeeId) REFERENCES employees(EmployeeId)
//   );
// `);

// // 2. Turn FKs back on
// db.exec("PRAGMA foreign_keys = ON;");

// // 3. Insert Seed Data
// db.exec(`
//   INSERT INTO departments (DepartmentName) VALUES ('Engineering'), ('Marketing'), ('Sales');

//   INSERT INTO employees (Name, Email, DepartmentId, IsActive) VALUES
//   ('Ali', 'ali@company.com', 1, 1),
//   ('Nouman', 'nouman@company.com', 2, 1),
//   ('Hadi', 'hadi@company.com', 3, 0),
//   ('Sara', 'sara@company.com', 1, 1);

//   INSERT INTO salaries (EmployeeId, Amount, EffectiveDate) VALUES
//   (1, 90000, '2024-01-01'),
//   (2, 75000, '2024-01-01'),
//   (3, 80000, '2024-01-01'),
//   (4, 95000, '2024-01-01');
// `);
// console.log("✅ Local database initialized");




// NEW AND MORE COMPLEX RELATIONSHIPS

// db.exec("PRAGMA foreign_keys = OFF;");

// db.exec(`
//   DROP TABLE IF EXISTS employee_projects;
//   DROP TABLE IF EXISTS attendance;
//   DROP TABLE IF EXISTS salaries;
//   DROP TABLE IF EXISTS employees;
//   DROP TABLE IF EXISTS projects;
//   DROP TABLE IF EXISTS roles;
//   DROP TABLE IF EXISTS departments;

//   -- =====================
//   -- Departments (1 → Many)
//   -- =====================
//   CREATE TABLE departments (
//     DepartmentId INTEGER PRIMARY KEY AUTOINCREMENT,
//     DepartmentName TEXT NOT NULL
//   );

//   -- =====================
//   -- Roles
//   -- =====================
//   CREATE TABLE roles (
//     RoleId INTEGER PRIMARY KEY AUTOINCREMENT,
//     RoleName TEXT NOT NULL
//   );

//   -- =====================
//   -- Employees (Self-Join + Many → One)
//   -- =====================
//   CREATE TABLE employees (
//     EmployeeId INTEGER PRIMARY KEY AUTOINCREMENT,
//     Name TEXT NOT NULL,
//     Email TEXT NOT NULL,
//     DepartmentId INTEGER,
//     ManagerId INTEGER,
//     RoleId INTEGER,
//     IsActive INTEGER DEFAULT 1,

//     FOREIGN KEY (DepartmentId) REFERENCES departments(DepartmentId),
//     FOREIGN KEY (ManagerId) REFERENCES employees(EmployeeId),
//     FOREIGN KEY (RoleId) REFERENCES roles(RoleId)
//   );

//   -- =====================
//   -- Salaries (1 → Many)
//   -- =====================
//   CREATE TABLE salaries (
//     SalaryId INTEGER PRIMARY KEY AUTOINCREMENT,
//     EmployeeId INTEGER NOT NULL,
//     Amount INTEGER NOT NULL,
//     EffectiveDate TEXT NOT NULL,

//     FOREIGN KEY (EmployeeId) REFERENCES employees(EmployeeId)
//   );

//   -- =====================
//   -- Projects
//   -- =====================
//   CREATE TABLE projects (
//     ProjectId INTEGER PRIMARY KEY AUTOINCREMENT,
//     ProjectName TEXT NOT NULL,
//     Budget INTEGER NOT NULL
//   );

//   -- =====================
//   -- Employee ↔ Project (Many ↔ Many)
//   -- =====================
//   CREATE TABLE employee_projects (
//     EmployeeId INTEGER,
//     ProjectId INTEGER,
//     AssignedDate TEXT NOT NULL,

//     PRIMARY KEY (EmployeeId, ProjectId),
//     FOREIGN KEY (EmployeeId) REFERENCES employees(EmployeeId),
//     FOREIGN KEY (ProjectId) REFERENCES projects(ProjectId)
//   );

//   -- =====================
//   -- Attendance (1 → Many)
//   -- =====================
//   CREATE TABLE attendance (
//     AttendanceId INTEGER PRIMARY KEY AUTOINCREMENT,
//     EmployeeId INTEGER NOT NULL,
//     Date TEXT NOT NULL,
//     Status TEXT CHECK(Status IN ('Present','Absent','Leave')),

//     FOREIGN KEY (EmployeeId) REFERENCES employees(EmployeeId)
//   );
// `);

// db.exec("PRAGMA foreign_keys = ON;");

// db.exec(`
//   -- Departments
//   INSERT INTO departments (DepartmentName)
//   VALUES ('Engineering'), ('Marketing'), ('Sales');

//   -- Roles
//   INSERT INTO roles (RoleName)
//   VALUES ('Developer'), ('Manager'), ('QA'), ('Sales Executive');

//   -- Employees
//   INSERT INTO employees (Name, Email, DepartmentId, ManagerId, RoleId, IsActive)
//   VALUES
//   ('Ali', 'ali@company.com', 1, 4, 2, 1),     -- Manager
//   ('Sara', 'sara@company.com', 1, 4, 4, 1),      -- Developer
//   ('Nouman', 'nouman@company.com', 2, 4, 3, 1),  -- QA
//   ('Hadi', 'hadi@company.com', 3, NULL, 4, 1);      -- Inactive Sales

//   -- Salaries
//   INSERT INTO salaries (EmployeeId, Amount, EffectiveDate)
//   VALUES
//   (1, 120000, '2023-01-01'),
//   (2, 95000, '2024-01-01'),
//   (3, 75000, '2024-01-01'),
//   (4, 80000, '2024-01-01');

//   -- Projects
//   INSERT INTO projects (ProjectName, Budget)
//   VALUES
//   ('AI Platform', 500000),
//   ('Marketing Website', 150000),
//   ('Sales CRM', 200000);

//   -- Employee ↔ Projects
//   INSERT INTO employee_projects (EmployeeId, ProjectId, AssignedDate)
//   VALUES
//   (, 1, '2023-01-10'),
//   (2, 1, '2024-02-01'),
//   (2, 2, '2024-03-01'),
//   (3, 2, '2024-01-15'),
//   (4, 3, '2023-12-01');

//   -- Attendance
//   INSERT INTO attendance (EmployeeId, Date, Status)
//   VALUES
//   (1, '2024-04-01', 'Present'),
//   (2, '2024-04-01', 'Present'),
//   (3, '2024-04-01', 'Absent'),
//   (4, '2024-04-01', 'Leave');
// `);

// console.log("✅ Complex relational database initialized");









// ************MSSQL Server connection pool******************

export const pool = await sql.connect({
  user: "agent_user", // or your SQL user
  password: "LocalDatabase@123",
  server: "DESKTOP-E9OG4C9",
  port: 1433,     // or IP
  database: "RecordsManager",
  options: {
    encrypt: false,
    trustServerCertificate: true,
  },
});
