require("dotenv").config();

const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const path = require("path");
const createConfigStore = require("./config-store");
const createConfigRouter = require("./config-routes");

const app = express();
const PORT = process.env.PORT || 3000;

app.use(helmet());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(
session({
secret: process.env.SESSION_SECRET,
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
const customerColumns = db.pragma("table_info(customers)");

if (!customerColumns.some(column => column.name === "session_id")) {
  db.exec("ALTER TABLE customers ADD COLUMN session_id TEXT");
}

db.exec(`
  CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_session
  ON customers(session_id)
`);

const voucherColumns = db.pragma("table_info(vouchers)");

if (!voucherColumns.some(column => column.name === "redeemed_at")) {
  db.exec("ALTER TABLE vouchers ADD COLUMN redeemed_at TEXT");
}

if (!voucherColumns.some(column => column.name === "customer_id")) {
  db.exec("ALTER TABLE vouchers ADD COLUMN customer_id INTEGER");
}
const configStore = createConfigStore(
  db,
  process.env.CONFIG_ENCRYPTION_KEY
);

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


app.use((req, res, next) => {
  if (req.path === "/admin.html" &&
      req.session.adminAuthenticated !== true) {
    return res.redirect("/admin-login.html");
  }

  next();
});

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

// ========================================
// DEENET M-PESA STK PUSH API
// ========================================

function normalizeMpesaPhone(phone) {
let number = String(phone).replace(/[\s+-]/g, "");

if (number.startsWith("0")) {
number = "254" + number.slice(1);
}

if (!/^254(7|1)\d{8}$/.test(number)) {
throw new Error("Invalid Kenyan phone number");
}

return number;
}

function getDarajaTimestamp() {
const parts = new Intl.DateTimeFormat("en-GB", {
timeZone: "Africa/Nairobi",
year: "numeric",
month: "2-digit",
day: "2-digit",
hour: "2-digit",
minute: "2-digit",
second: "2-digit",
hourCycle: "h23"
}).formatToParts(new Date());

const values = {};
parts.forEach(part => {
values[part.type] = part.value;
});

return values.year + values.month + values.day +
values.hour + values.minute + values.second;
}

async function getDarajaToken() {
const production =
process.env.DARAJA_ENV === "production";

const baseUrl = production
? "https://api.safaricom.co.ke"
: "https://sandbox.safaricom.co.ke";

const credentials = Buffer.from(
process.env.DARAJA_CONSUMER_KEY + ":" +
process.env.DARAJA_CONSUMER_SECRET
).toString("base64");

const response = await fetch(
baseUrl + "/oauth/v1/generate?grant_type=client_credentials",
{
headers: {
Authorization: "Basic " + credentials
}
}
);

const data = await response.json();

if (!response.ok || !data.access_token) {
throw new Error("Daraja authentication failed");
}

return { token: data.access_token, baseUrl };
}

// Request an STK Push
app.post("/api/payments/stkpush", async (req, res) => {
try {
if (process.env.DARAJA_ENABLED !== "true") {
return res.status(503).json({
error: "M-PESA payments are currently disabled."
});
}

const { packageId, phone } = req.body;

const plan = db.prepare(`
  SELECT id, name, price, duration_minutes
  FROM packages
  WHERE id = ? AND active = 1
`).get(Number(packageId));

if (!plan) {
  return res.status(404).json({
    error: "Package not found."
  });
}

const amount = Number(plan.price);

if (!Number.isSafeInteger(amount) || amount < 1) {
  return res.status(400).json({
    error: "Package price must be a whole KSh amount."
  });
}

const mpesaPhone = normalizeMpesaPhone(phone);

const required = [
  "DARAJA_CONSUMER_KEY",
  "DARAJA_CONSUMER_SECRET",
  "DARAJA_SHORTCODE",
  "DARAJA_PASSKEY",
  "DARAJA_CALLBACK_URL"
];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error("Missing Daraja configuration: " + key);
  }
}

if (!process.env.DARAJA_CALLBACK_URL.startsWith("https://")) {
  throw new Error("Daraja callback must use HTTPS.");
}

const customerResult = db.prepare(`
  INSERT INTO customers (phone)
  VALUES (?)
  ON CONFLICT(phone) DO NOTHING
`).run(mpesaPhone);

const customer = db.prepare(
  "SELECT id FROM customers WHERE phone = ?"
).get(mpesaPhone);

const paymentResult = db.prepare(`
  INSERT INTO payments
  (customer_id, package_id, amount, method, status, session_id)
  VALUES (?, ?, ?, 'mpesa', 'pending', ?)
`).run(customer.id, plan.id, amount, req.sessionID);

const paymentId = paymentResult.lastInsertRowid;

const { token, baseUrl } = await getDarajaToken();

const timestamp = getDarajaTimestamp();

const shortcode = process.env.DARAJA_SHORTCODE;

const password = Buffer.from(
  shortcode + process.env.DARAJA_PASSKEY + timestamp
).toString("base64");

const stkResponse = await fetch(
  baseUrl + "/mpesa/stkpush/v1/processrequest",
  {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType:
        process.env.DARAJA_TRANSACTION_TYPE ||
        "CustomerBuyGoodsOnline",
      Amount: amount,
      PartyA: mpesaPhone,
      PartyB: shortcode,
      PhoneNumber: mpesaPhone,
      CallBackURL: process.env.DARAJA_CALLBACK_URL,
      AccountReference: "DEENET-" + paymentId,
      TransactionDesc: "DEENET Internet Package"
    })
  }
);

const result = await stkResponse.json();

if (!stkResponse.ok || result.ResponseCode !== "0") {
  db.prepare(
    "UPDATE payments SET status = 'failed' WHERE id = ?"
  ).run(paymentId);

  throw new Error(
    result.errorMessage ||
    result.ResponseDescription ||
    "STK Push request failed"
  );
}

db.prepare(`
  UPDATE payments
  SET checkout_request_id = ?
  WHERE id = ?
`).run(result.CheckoutRequestID, paymentId);

res.json({
  success: true,
  message: "STK Push request submitted.",
  paymentId,
  checkoutRequestId: result.CheckoutRequestID
});

} catch (error) {
console.error("STK Push error:", error.message);

res.status(400).json({
  error: error.message || "Unable to start payment."
});

}
});

// ========================================
// DEENET PAYMENT CALLBACK VALIDATION
// ========================================

// Add fields for Safaricom transaction details.
// These checks make the migration safe to run again.
const paymentColumns = db.pragma("table_info(payments)");
const existingColumns = paymentColumns.map(column => column.name);

if (!existingColumns.includes("mpesa_receipt")) {
db.exec("ALTER TABLE payments ADD COLUMN mpesa_receipt TEXT");
}

if (!existingColumns.includes("mpesa_transaction_date")) {
db.exec("ALTER TABLE payments ADD COLUMN mpesa_transaction_date TEXT");
}

if (!existingColumns.includes("callback_phone")) {
db.exec("ALTER TABLE payments ADD COLUMN callback_phone TEXT");
}
if (!existingColumns.includes("session_id")) {
  db.exec("ALTER TABLE payments ADD COLUMN session_id TEXT");
}

app.post("/api/payments/callback", (req, res) => {
try {
const callback = req.body?.Body?.stkCallback;

if (!callback || !callback.CheckoutRequestID) {
  return res.status(400).json({
    ResultCode: 1,
    ResultDesc: "Invalid callback"
  });
}

const payment = db.prepare(`
  SELECT
    payments.id,
    payments.amount,
    payments.status,
    customers.phone
  FROM payments
  JOIN customers
    ON customers.id = payments.customer_id
  WHERE payments.checkout_request_id = ?
`).get(callback.CheckoutRequestID);

if (!payment) {
  console.warn("Unknown DEENET payment callback");
  return res.json({
    ResultCode: 0,
    ResultDesc: "Callback received"
  });
}

// Do not process an already-handled payment again.
if (payment.status !== "pending") {
  return res.json({
    ResultCode: 0,
    ResultDesc: "Callback already processed"
  });
}

if (Number(callback.ResultCode) !== 0) {
  db.prepare(`
    UPDATE payments
    SET status = 'failed'
    WHERE id = ? AND status = 'pending'
  `).run(payment.id);

  return res.json({
    ResultCode: 0,
    ResultDesc: "Payment failure recorded"
  });
}

const items = callback.CallbackMetadata?.Item || [];

const metadata = Object.fromEntries(
  items.map(item => [item.Name, item.Value])
);

const receivedAmount = Number(metadata.Amount);
const receivedPhone = String(metadata.PhoneNumber || "");
const receipt = String(metadata.MpesaReceiptNumber || "");
const transactionDate = String(metadata.TransactionDate || "");

const expectedPhone = String(payment.phone);

// Check the callback details against the original order.
if (
  !receipt ||
  !Number.isFinite(receivedAmount) ||
  receivedAmount !== Number(payment.amount) ||
  receivedPhone !== expectedPhone
) {
  db.prepare(`
    UPDATE payments
    SET status = 'review',
        mpesa_receipt = ?,
        callback_phone = ?
    WHERE id = ? AND status = 'pending'
  `).run(receipt || null, receivedPhone || null, payment.id);

  console.warn("DEENET payment requires manual review:", payment.id);

  return res.json({
    ResultCode: 0,
    ResultDesc: "Payment referred for review"
  });
}

// Record the callback, but do not activate internet yet.
db.prepare(`
  UPDATE payments
  SET status = 'callback_received',
      mpesa_receipt = ?,
      mpesa_transaction_date = ?,
      callback_phone = ?
  WHERE id = ? AND status = 'pending'
`).run(
  receipt,
  transactionDate,
  receivedPhone,
  payment.id
);

console.log("DEENET callback recorded for payment:", payment.id);

res.json({
  ResultCode: 0,
  ResultDesc: "Callback received successfully"
});

} catch (error) {
console.error("Callback processing error:", error.message);

res.status(500).json({
  ResultCode: 1,
  ResultDesc: "Callback processing failed"
});

}
});

// ========================================
// DEENET PAYMENT STATUS API
// ========================================

app.get("/api/payments/:id/status", (req, res) => {
const paymentId = Number(req.params.id);

if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
return res.status(400).json({
error: "Invalid payment reference."
});
}

const payment = db.prepare("SELECT id, amount, status, created_at,session_id FROM payments WHERE id = ?").get(paymentId);

if (!payment) {
return res.status(404).json({
error: "Payment not found."
});
}
  if (
  !payment.session_id ||
  payment.session_id !== req.sessionID
) {
  return res.status(403).json({
    error: "You are not authorized to view this payment."
  });
  }

res.json({
paymentId: payment.id,
amount: payment.amount,
status: payment.status,
createdAt: payment.created_at
});
});

// ========================================
// DEENET: VERIFY PAYMENT AND ACTIVATE PLAN
// ========================================

app.post("/api/payments/:id/verify", async (req, res) => {
try {
if (process.env.DARAJA_ENABLED !== "true") {
return res.status(503).json({
error: "M-PESA verification is disabled."
});
}

const paymentId = Number(req.params.id);

if (!Number.isSafeInteger(paymentId) || paymentId < 1) {
  return res.status(400).json({
    error: "Invalid payment reference."
  });
}

const payment = db.prepare(`
  SELECT
    p.id,
    p.amount,
    p.status,
    p.checkout_request_id,
    p.mpesa_receipt,
    p.customer_id,
    p.package_id,
    p.callback_phone,
    p.session_id,
    c.phone,
    pkg.duration_minutes
  FROM payments p
  JOIN customers c ON c.id = p.customer_id
  JOIN packages pkg ON pkg.id = p.package_id
  WHERE p.id = ?
`).get(paymentId);

if (!payment) {
  return res.status(404).json({
    error: "Payment not found."
  });
}
  if (
  !payment.session_id ||
  payment.session_id !== req.sessionID
) {
  return res.status(403).json({
    error: "You are not authorized to verify this payment."
  });
  }

if (payment.status === "paid") {
  return res.json({
    success: true,
    status: "paid",
    message: "Payment already verified."
  });
}

if (payment.status === "review") {
  return res.status(409).json({
    error: "Payment requires administrator review."
  });
}

if (!["pending", "callback_received"].includes(payment.status)) {
  return res.status(409).json({
    error: "This payment cannot be verified."
  });
}

if (!payment.checkout_request_id) {
  return res.status(409).json({
    error: "No Safaricom checkout reference exists."
  });
}

const { token, baseUrl } = await getDarajaToken();

const timestamp = getDarajaTimestamp();
const shortcode = process.env.DARAJA_SHORTCODE;

const password = Buffer.from(
  shortcode + process.env.DARAJA_PASSKEY + timestamp
).toString("base64");

const queryResponse = await fetch(
  baseUrl + "/mpesa/stkpushquery/v1/query",
  {
    method: "POST",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      BusinessShortCode: shortcode,
      Password: password,
      Timestamp: timestamp,
      CheckoutRequestID: payment.checkout_request_id
    })
  }
);

const result = await queryResponse.json();

if (!queryResponse.ok) {
  throw new Error(
    result.errorMessage || "Safaricom verification unavailable."
  );
}

if (String(result.ResultCode) !== "0") {
  if (String(result.ResultCode) === "1032" ||
      String(result.ResultCode) === "1037") {
    db.prepare(`
      UPDATE payments
      SET status = 'failed'
      WHERE id = ? AND status IN ('pending', 'callback_received')
    `).run(paymentId);

    return res.json({
      success: false,
      status: "failed",
      message: "Payment was cancelled or timed out."
    });
  }

  if (result.ResultCode !== undefined) {
    db.prepare(`
      UPDATE payments
      SET status = 'failed'
      WHERE id = ? AND status IN ('pending', 'callback_received')
    `).run(paymentId);

    return res.json({
      success: false,
      status: "failed",
      message: result.ResultDesc || "Payment was not successful."
    });
  }

  return res.status(502).json({
    error: result.errorMessage ||
      result.ResponseDescription ||
      "Safaricom has not confirmed the result yet."
  });
}

// Do not activate a transaction whose callback details
// were previously flagged as mismatched.
const freshPayment = db.prepare(
  "SELECT * FROM payments WHERE id = ?"
).get(paymentId);

if (freshPayment.status === "review") {
  return res.status(409).json({
    error: "Payment requires administrator review."
  });
}


const activate = db.transaction(() => {
  const current = db.prepare(`
    SELECT status, mpesa_receipt
    FROM payments
    WHERE id = ?
  `).get(paymentId);

  if (!current) return "not_eligible";

  if (current.status === "paid") {
    return "already_paid";
  }

  if (!["pending", "callback_received"].includes(current.status)) {
    return "not_eligible";
  }

  if (current.mpesa_receipt) {
    const duplicate = db.prepare(`
      SELECT id
      FROM payments
      WHERE mpesa_receipt = ?
        AND id != ?
    `).get(current.mpesa_receipt, paymentId);

    if (duplicate) {
      db.prepare(`
        UPDATE payments
        SET status = 'review'
        WHERE id = ?
      `).run(paymentId);

      return "review";
    }
  }

  const claim = db.prepare(`
    UPDATE payments
    SET status = 'paid'
    WHERE id = ?
      AND status IN ('pending', 'callback_received')
  `).run(paymentId);

  if (claim.changes !== 1) {
    return "not_eligible";
  }

  const now = new Date();
  const expiry = new Date(
    now.getTime() + payment.duration_minutes * 60000
  );

  db.prepare(`
    INSERT INTO subscriptions
    (customer_id, package_id, starts_at, expires_at, status)
    VALUES (?, ?, ?, ?, 'active')
  `).run(
    payment.customer_id,
    payment.package_id,
    now.toISOString(),
    expiry.toISOString()
  );

  return "activated";
});

const activationResult = activate();

if (activationResult === "review") {
  return res.status(409).json({
    status: "review",
    error: "Duplicate M-PESA receipt detected. Administrator review required."
  });
}

if (activationResult === "not_eligible") {
  return res.status(409).json({
    error: "Payment was already processed or is no longer eligible."
  });
}

console.log("DEENET subscription activated:", paymentId);

res.json({
  success: true,
  status: "paid",
  message: "Payment verified and subscription activated."
});

} catch (error) {
console.error("Payment verification error:", error.message);

res.status(502).json({
  error: error.message || "Payment verification failed."
});

}
});

// ========================================
// DEENET VOUCHER REDEMPTION API
// ========================================

app.post("/api/vouchers/redeem", (req, res) => {
  try {
    const code = String(req.body.code || "")
      .trim()
      .toUpperCase();

    if (!code || code.length > 50) {
      return res.status(400).json({
        success: false,
        error: "Enter a valid voucher code."
      });
    }

    const redeemVoucher = db.transaction(() => {
      const voucher = db.prepare(`
        SELECT
          v.id,
          v.package_id,
          p.name,
          p.duration_minutes
        FROM vouchers v
        JOIN packages p ON p.id = v.package_id
        WHERE v.code = ?
          AND v.status = 'unused'
          AND p.active = 1
      `).get(code);

      if (!voucher) {
        return { error: "Invalid, used, or unavailable voucher." };
      }

      db.prepare(`
        INSERT INTO customers (session_id)
        VALUES (?)
        ON CONFLICT(session_id) DO NOTHING
      `).run(req.sessionID);

      const customer = db.prepare(`
        SELECT id
        FROM customers
        WHERE session_id = ?
      `).get(req.sessionID);

      const update = db.prepare(`
        UPDATE vouchers
        SET status = 'used',
            customer_id = ?,
            redeemed_at = ?
        WHERE id = ?
          AND status = 'unused'
      `).run(
        customer.id,
        new Date().toISOString(),
        voucher.id
      );

      if (update.changes !== 1) {
        return { error: "This voucher has already been redeemed." };
      }

      const now = new Date();
      const expiry = new Date(
        now.getTime() + voucher.duration_minutes * 60000
      );

      db.prepare(`
        INSERT INTO subscriptions
        (customer_id, package_id, starts_at, expires_at, status)
        VALUES (?, ?, ?, ?, 'active')
      `).run(
        customer.id,
        voucher.package_id,
        now.toISOString(),
        expiry.toISOString()
      );

      return {
        success: true,
        packageName: voucher.name,
        expiresAt: expiry.toISOString()
      };
    });

    const result = redeemVoucher();

    if (result.error) {
      return res.status(400).json({
        success: false,
        error: result.error
      });
    }

    res.json(result);

  } catch (error) {
    console.error("Voucher redemption error:", error.message);

    res.status(500).json({
      success: false,
      error: "Voucher redemption failed. Please try again."
    });
  }
});


// ========================================
// DEENET ADMIN AUTHENTICATION
// ========================================

function safeCompare(a, b) {
  const hashA = crypto.createHash("sha256")
    .update(String(a)).digest();
  const hashB = crypto.createHash("sha256")
    .update(String(b)).digest();

  return crypto.timingSafeEqual(hashA, hashB);
}

app.post("/api/admin/login", async (req, res) => {
  const { username, password } = req.body;

  const expectedUsername = process.env.ADMIN_USERNAME;
  const expectedPassword = process.env.ADMIN_PASSWORD;

  if (!expectedUsername || !expectedPassword) {
    return res.status(503).json({
      error: "Admin login is not configured."
    });
  }

  if (
    !safeCompare(username || "", expectedUsername) ||
    !safeCompare(password || "", expectedPassword)
  ) {
    return res.status(401).json({
      error: "Incorrect username or password."
    });
  }

  try {
    await new Promise((resolve, reject) => {
      req.session.regenerate(error => {
        if (error) return reject(error);
        resolve();
      });
    });

    req.session.adminAuthenticated = true;

    res.json({
      success: true,
      message: "Admin login successful."
    });

  } catch (error) {
    console.error("Admin login error:", error.message);

    res.status(500).json({
      error: "Unable to complete admin login."
    });
  }
});


// Check administrator session
app.get("/api/admin/session", (req, res) => {
  res.json({
    authenticated: req.session.adminAuthenticated === true
  });
});

// Administrator logout
app.post("/api/admin/logout", (req, res) => {
  if (!req.session) {
    return res.json({ success: true });
  }

  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({
        error: "Unable to log out."
      });
    }

    res.clearCookie("connect.sid");

    res.json({
      success: true,
      message: "Logged out successfully."
    });
  });
});


// ========================================
// DEENET ADMIN DASHBOARD API
// ========================================

function requireAdmin(req, res, next) {
  if (req.session?.adminAuthenticated !== true) {
    return res.status(401).json({
      error: "Administrator login required."
    });
  }

  next();
}

app.use(
  "/api/admin/config",
  createConfigRouter(configStore, requireAdmin)
);

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  try {
    const now = new Date().toISOString();

    const customers = db.prepare(`
      SELECT COUNT(*) AS total
      FROM customers
    `).get().total;

    const activeSubscriptions = db.prepare(`
      SELECT COUNT(*) AS total
      FROM subscriptions
      WHERE status = 'active'
        AND expires_at > ?
    `).get(now).total;

    const pendingPayments = db.prepare(`
      SELECT COUNT(*) AS total
      FROM payments
      WHERE status IN ('pending', 'callback_received')
    `).get().total;

    const revenue = db.prepare(`
      SELECT COALESCE(SUM(amount), 0) AS total
      FROM payments
      WHERE status = 'paid'
    `).get().total;

    res.json({
      customers,
      activeSubscriptions,
      pendingPayments,
      revenue
    });

  } catch (error) {
    console.error("Dashboard statistics error:", error.message);

    res.status(500).json({
      error: "Unable to load dashboard statistics."
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
console.log(`DEENET running on port ${PORT}`);
});
