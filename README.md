#---- DOCUMENT ----#

doc_id	: Document ID	Identify documents
title	: Document name	Display citations
team	: HR, Finance or All	Security permissions
version	: Document version	Prefer latest policies
date	: Document date	Track document updates

#---- Responsibilities ----#
1. Read company documents

Your application reads Markdown documents and extracts their content and metadata.

2. Understand and search information (RAG)

It converts document sections into embeddings and searches for information relevant to the question.

3. Protect confidential information

It identifies the employee's team through their API key and restricts document access.

4. Generate answers with AI

LangGraph controls the workflow and produces answers with citations. It must refuse unsupported answers.

5. Provide application access

Employees and other applications can access your assistant through a REST API or MCP tools.


Technology	Purpose 
----------------------
Node.js	 : Runs your backend
JavaScript : Programming language
Markdown :	Stores company documents
LangChain :	Helps connect LLMs and retrieval components
Embeddings : Converts text into numerical representations
Vector database : Stores and searches embeddings
Reranker : Reorders search results by relevance
LangGraph : Controls the AI workflow
MCP : Allows AI clients to use your assistant's tools
Express.js : Creates REST API endpoints
Docker : Packages the application

Deliverables 
----------------------
A working code repository with README and graph diagram.
A Docker setup that runs using docker compose up.
An MCP server with three tools.
A REST API with /ask.
An evaluation report.
A 4–5 minute screen recording.


Final project is a working AI-powered secure document assistant
----------------------
Think of it this way:
Component	Real-world analogy
MD files	Company books
Document loader	Person reading books
Chunking	Dividing books into chapters
Embeddings	Making information searchable by meaning
Vector database	Searchable library
Security	Library access card
LangGraph	Manager deciding the next step
LLM	Person explaining the answer
MCP/API	Door through which users access the assistant


--Retrival code---

Your code performs these operations:
1. Finds all Markdown files.
2. Reads their content.
3. Extracts document information (metadata).
4. Divides documents into smaller sections.
5. Adds information about each section.
6. Returns all sections as an array.
This process is called Document Loading and Chunking in RAG (Retrieval-Augmented Generation).


--chunk js --
in retrival folder

node src/retrieval/injest.js

--steps--

Document Loading
Completed
Read Markdown files.



Chunk Generation
Completed
Split documents into smaller pieces.



Generate Embeddings
Next
Convert each chunk into a numerical vector.



Store in ChromaDB
Upcoming
Store vectors and metadata.



Semantic Search
Upcoming
Retrieve relevant chunks based on user questions.



LLM Integration
Upcoming
Generate answers using retrieved documents.



API + Frontend
Upcoming
Connect your assistant to the user interface.