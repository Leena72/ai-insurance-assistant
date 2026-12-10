
const fs = require("fs");
const path = require("path");
const matter = require("gray-matter");

const filePath = path.join(
  __dirname,
  "../../data/documents/finDoc/finance-audit-checklist.md"
);

const rawContent = fs.readFileSync(filePath, "utf8");

console.log("FIRST 200 CHARACTERS:");
console.log(JSON.stringify(rawContent.substring(0, 200)));

const parsed = matter(rawContent);

console.log("\nPARSED DATA:");
console.log(parsed.data);

console.log("\nDOC ID:");
console.log(parsed.data.doc_id);

console.log("\nMETADATA KEYS:");
console.log(Object.keys(parsed.data));
