
const { loadDocuments } = require("./documentLoader");

try {
  const documents = loadDocuments();

  console.log("Total documents:", documents.length);

  documents.forEach((doc, index) => {
    console.log("\nDocument:", index + 1);
    console.log("Title:", doc.title);
    console.log("Team:", doc.team);
    console.log("Version:", doc.version);
    console.log("Document ID:", doc.doc_id);
    console.log("Content length:", doc.content.length);
  });
} catch (error) {
  console.error("Document loading failed:", error.message);
}
