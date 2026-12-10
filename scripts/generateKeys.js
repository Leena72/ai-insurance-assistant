// Run with:  npm run keys:generate
// Prints three strong random API keys for you to paste into your .env file.
// They are random (256 bits each), so they cannot be guessed.
// Nothing is written to disk; the keys exist only in your terminal.

const crypto = require("crypto");

const names = ["HR_KEY", "FINANCE_KEY", "GENERAL_KEY"];

console.error("Copy these three lines into your .env file (replace the blank ones).");
console.error("Keep them secret. Do not commit or share them.\n");

for (const name of names) {
  console.log(`${name}=${crypto.randomBytes(32).toString("hex")}`);
}
