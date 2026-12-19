
const crypto = require("crypto");

function createConfigStore(db, encryptionSecret) {
  if (!encryptionSecret || encryptionSecret.length < 32) {
    throw new Error("CONFIG_ENCRYPTION_KEY must contain at least 32 characters.");
  }

  const encryptionKey = crypto.scryptSync(
    encryptionSecret,
    "DEENET-CONFIG-ENCRYPTION",
    32
  );

  db.exec(`
    CREATE TABLE IF NOT EXISTS system_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value TEXT NOT NULL,
      is_secret INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  function encrypt(value) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(
      "aes-256-gcm",
      encryptionKey,
      iv
    );

    let encrypted = cipher.update(String(value), "utf8", "hex");
    encrypted += cipher.final("hex");

    return [
      iv.toString("hex"),
      cipher.getAuthTag().toString("hex"),
      encrypted
    ].join(":");
  }

  function decrypt(value) {
    const [ivHex, tagHex, encrypted] = value.split(":");

    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      encryptionKey,
      Buffer.from(ivHex, "hex")
    );

    decipher.setAuthTag(Buffer.from(tagHex, "hex"));

    let result = decipher.update(encrypted, "hex", "utf8");
    result += decipher.final("utf8");

    return result;
  }

  const saveStatement = db.prepare(`
    INSERT INTO system_settings
      (setting_key, setting_value, is_secret, updated_at)
    VALUES (?, ?, ?, CURRENT_TIMESTAMP)
    ON CONFLICT(setting_key) DO UPDATE SET
      setting_value = excluded.setting_value,
      is_secret = excluded.is_secret,
      updated_at = CURRENT_TIMESTAMP
  `);

  const getStatement = db.prepare(`
    SELECT setting_value, is_secret
    FROM system_settings
    WHERE setting_key = ?
  `);

  function set(key, value, secret = false) {
    if (
      typeof key !== "string" ||
      !/^[a-zA-Z0-9_.-]{1,100}$/.test(key)
    ) {
      throw new Error("Invalid setting key.");
    }

    if (value === undefined || value === null) {
      throw new Error("Setting value is required.");
    }

    const storedValue = secret
      ? encrypt(value)
      : String(value);

    saveStatement.run(key, storedValue, secret ? 1 : 0);

    return true;
  }

  function setMany(entries) {
    if (!Array.isArray(entries)) {
      throw new Error("Settings must be supplied as an array.");
    }

    const saveAll = db.transaction(items => {
      for (const item of items) {
        set(item.key, item.value, item.secret);
      }
    });

    saveAll(entries);
    return true;
  }

  function get(key) {
    const row = getStatement.get(key);

    if (!row) return null;

    return row.is_secret
      ? decrypt(row.setting_value)
      : row.setting_value;
  }

  function getAll() {
    const rows = db.prepare(`
      SELECT setting_key, setting_value, is_secret, updated_at
      FROM system_settings
      ORDER BY setting_key
    `).all();

    return rows.map(row => ({
      key: row.setting_key,
      value: row.is_secret ? null : row.setting_value,
      configured: true,
      secret: Boolean(row.is_secret),
      updatedAt: row.updated_at
    }));
  }

  return {
    set,
    setMany,
    get,
    getAll
  };
}

module.exports = createConfigStore;
