
const express = require("express");
const net = require("node:net");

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

function createConfigRouter(configStore, requireAdmin) {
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

      const allowedFields = Object.keys(SETTINGS);

      for (const field of Object.keys(settings)) {
        if (!allowedFields.includes(field)) {
          return res.status(400).json({
            success: false,
            error: `Unknown setting: ${field}`
          });
        }
      }

      const validated = {};

      for (const [field, value] of Object.entries(settings)) {
        if (field === "mikrotikEnabled") {
          if (typeof value !== "boolean") {
            throw new Error("MikroTik enabled must be true or false.");
          }

          validated[field] = value;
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
          if (!net.isIP(trimmed)) {
            throw new Error(`${field} must be a valid IP address.`);
          }
        }

        if (field === "mikrotikPort") {
          const port = Number(trimmed);

          if (
            !Number.isInteger(port) ||
            port < 1 ||
            port > 65535
          ) {
            throw new Error("MikroTik port must be between 1 and 65535.");
          }
        }

        validated[field] = trimmed;
      }

      const saveAll = configStoreTransaction();

      saveAll(validated);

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

  function configStoreTransaction() {
    return configStore.setMany
      ? configStore.setMany
      : values => {
          for (const [field, value] of Object.entries(values)) {
            const definition = SETTINGS[field];
            configStore.set(
              definition.key,
              value,
              definition.secret
            );
          }
        };
  }

  return router;
}

module.exports = createConfigRouter;
