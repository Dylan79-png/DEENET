const express = require("express");
const net = require("node:net");

function createConfigRouter(configStore, requireAdmin) {
  const router = express.Router();

  const SETTINGS = {
    businessName: {
      key: "business.name",
      secret: false
    },
    businessPhone: {
      key: "business.phone",
      secret: false
    },
    mikrotikHost: {
      key: "mikrotik.host",
      secret: false
    },
    mikrotikUsername: {
      key: "mikrotik.username",
      secret: false
    },
    mikrotikPassword: {
      key: "mikrotik.password",
      secret: true
    },
    mikrotikPort: {
      key: "mikrotik.port",
      secret: false
    },
    mikrotikEnabled: {
      key: "mikrotik.enabled",
      secret: false
    },
    safaricomRouterHost: {
      key: "safaricom.router_host",
      secret: false
    }
  };

  // GET CONFIGURATION
  router.get("/settings", requireAdmin, (req, res) => {
    const result = {};

    for (const [field, definition] of Object.entries(SETTINGS)) {
      const value = configStore.get(definition.key);

      result[field] = definition.secret
        ? { configured: Boolean(value) }
        : value;
    }

    res.json({
      success: true,
      settings: result
    });
  });

  // SAVE CONFIGURATION
  router.put("/settings", requireAdmin, (req, res) => {
    try {
      const settings = req.body;

      if (
        !settings ||
        typeof settings !== "object" ||
        Array.isArray(settings)
      ) {
        return res.status(400).json({
          success: false,
          error: "Invalid settings."
        });
      }

      const entries = [];

      for (const [field, value] of Object.entries(settings)) {
        const definition = SETTINGS[field];

        if (!definition) {
          throw new Error(`Unknown setting: ${field}`);
        }

        if (field === "mikrotikEnabled") {
          if (typeof value !== "boolean") {
            throw new Error(
              "MikroTik enabled must be true or false."
            );
          }

          entries.push({
            key: definition.key,
            value: String(value),
            secret: false
          });

          continue;
        }

        if (typeof value !== "string") {
          throw new Error(`${field} must be text.`);
        }

        const trimmed = value.trim();

        if (field === "mikrotikPassword" && trimmed === "") {
          continue;
        }

        if (trimmed.length > 255) {
          throw new Error(`${field} is too long.`);
        }

        if (
          field === "mikrotikHost" ||
          field === "safaricomRouterHost"
        ) {
          if (trimmed !== "" && !net.isIP(trimmed)) {
            throw new Error(
              `${field} must be a valid IP address.`
            );
          }
        }

        if (field === "mikrotikPort") {
          const port = Number(trimmed);

          if (
            !Number.isInteger(port) ||
            port < 1 ||
            port > 65535
          ) {
            throw new Error(
              "MikroTik port must be between 1 and 65535."
            );
          }
        }

        entries.push({
          key: definition.key,
          value: trimmed,
          secret: definition.secret
        });
      }

      configStore.setMany(entries);

      res.json({
        success: true,
        message: "Configuration saved successfully."
      });

    } catch (error) {
      res.status(400).json({
        success: false,
        error: error.message
      });
    }
  });

  return router;
}

module.exports = createConfigRouter;
