"use strict";

const readline = require("node:readline");
const bcrypt = require("bcryptjs");

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const stdin = process.stdin;
const originalRawMode = Boolean(stdin.isTTY && stdin.isRaw);
let password = "";

if (stdin.isTTY && typeof stdin.setRawMode === "function") {
  stdin.setRawMode(true);
  process.stdout.write("Enter a new admin password (input hidden): ");
  stdin.on("data", async chunk => {
    const character = chunk.toString();
    if (character === "\u0003") {
      process.stdout.write("\n");
      process.exit(130);
    }
    if (character === "\r" || character === "\n") {
      stdin.setRawMode(originalRawMode);
      stdin.pause();
      process.stdout.write("\n");
      rl.close();
      await createHash();
      return;
    }
    if (character === "\u007f" || character === "\b") {
      password = password.slice(0, -1);
      return;
    }
    if (character.length === 1 && password.length < 200) password += character;
  });
} else {
  rl.question("Enter a new admin password: ", async value => {
    password = value;
    rl.close();
    await createHash();
  });
}

async function createHash() {
  if (password.length < 12) {
    console.error("Use a password with at least 12 characters.");
    process.exitCode = 1;
    return;
  }
  try {
    const hash = await bcrypt.hash(password, 12);
    process.stdout.write(`ADMIN_PASSWORD_HASH=${hash}\n`);
  } catch (error) {
    console.error("Unable to create password hash:", error.message);
    process.exitCode = 1;
  } finally {
    password = "";
  }
}
