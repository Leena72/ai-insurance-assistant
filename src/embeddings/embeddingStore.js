// Saves and loads embedding records as a JSON file.
// (Phase 6 loads these records into ChromaDB, the real vector database.)

const fs = require("fs");
const path = require("path");

function loadEmbeddings(file) {
  if (!fs.existsSync(file)) return [];

  try {
    const records = JSON.parse(fs.readFileSync(file, "utf-8"));
    if (!Array.isArray(records)) throw new Error("not an array");
    return records;
  } catch (error) {
    throw new Error(
      `Cannot read ${file} (${error.message}). Delete the file and run "npm run embed" again.`
    );
  }
}

// Writes to a temporary file first, then renames it. If the program crashes
// mid-write, the old good file is never left half-written.
function saveEmbeddings(file, records) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(records));
  fs.renameSync(temporary, file);
}

module.exports = { loadEmbeddings, saveEmbeddings };
