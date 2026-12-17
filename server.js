require("dotenv").config();

const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const Database = require("better-sqlite3");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(
session({
secret: process.env.SESSION_SECRET || "development-only-secret",
resave: false,
saveUninitialized: false,
cookie: {
httpOnly: true,
sameSite: "lax",
secure: process.env.NODE_ENV === "production"
}
})
);

const db = new Database(process.env.DATABASE_FILE || "./deenet.db");

db.pragma("journal_mode = WAL");

db.exec(`
CREATE TABLE IF NOT EXISTS packages (
id INTEGER PRIMARY KEY AUTOINCREMENT,
name TEXT NOT NULL,
price REAL NOT NULL,
duration_minutes INTEGER NOT NULL,
active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS customers (
id INTEGER PRIMARY KEY AUTOINCREMENT,
phone TEXT UNIQUE,
created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS payments (
id INTEGER PRIMARY KEY AUTOINCREMENT,
customer_id INTEGER,
package_id INTEGER,
amount REAL NOT NULL,
method TEXT NOT NULL,
status TEXT DEFAULT 'pending',
checkout_request_id TEXT,
created_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS subscriptions (
id INTEGER PRIMARY KEY AUTOINCREMENT,
customer_id INTEGER NOT NULL,
package_id INTEGER NOT NULL,
starts_at TEXT NOT NULL,
expires_at TEXT NOT NULL,
status TEXT DEFAULT 'active'
);

CREATE TABLE IF NOT EXISTS vouchers (
id INTEGER PRIMARY KEY AUTOINCREMENT,
code TEXT UNIQUE NOT NULL,
package_id INTEGER NOT NULL,
status TEXT DEFAULT 'unused'
);
`);

const packageCount = db.prepare(
"SELECT COUNT(*) AS total FROM packages"
).get().total;

if (packageCount === 0) {
const insert = db.prepare("INSERT INTO packages (name, price, duration_minutes) VALUES (?, ?, ?)");

insert.run("1 Hour", 10, 60);
insert.run("3 Hours", 20, 180);
insert.run("12 Hours", 30, 720);
insert.run("24 Hours", 50, 1440);
insert.run("7 Days", 250, 10080);
}

app.use(express.static(path.join(__dirname, "public")));

app.get("/api/health", (req, res) => {
res.json({
status: "online",
service: "DEENET",
time: new Date().toISOString()
});
});

app.get("/api/packages", (req, res) => {
const packages = db.prepare("SELECT id, name, price, duration_minutes FROM packages WHERE active = 1 ORDER BY price ASC").all();

res.json(packages);
});

app.listen(PORT, "0.0.0.0", () => {
console.log("DEENET running on port ${PORT}");
});
