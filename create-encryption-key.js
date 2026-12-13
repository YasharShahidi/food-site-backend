"use strict";

const crypto = require("node:crypto");

process.stdout.write(`DATA_ENCRYPTION_KEY=${crypto.randomBytes(32).toString("base64")}\n`);
