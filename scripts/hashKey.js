// Run with:  printf '%s' "THE_OLD_KEY" | npm run keys:hash
// Prints the SHA-256 hash of a key, to add to REVOKED_KEY_HASHES in .env.
// The key is read from standard input (not a command-line argument), so it
// does not end up in your shell history.

const { hashKey } = require("../src/security/apiKeys");

let input = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const key = input.trim();
  if (!key) {
    console.error('No key received. Usage: printf \'%s\' "THE_OLD_KEY" | npm run keys:hash');
    process.exit(1);
  }
  console.log(hashKey(key));
});
