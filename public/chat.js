// The chat page. It talks to ONE endpoint: POST /ask.
//
// Rules this file follows on purpose:
//   * It sends only the question and the API key. It never sends a "team":
//     the server works out the team from the key.
//   * Keys are held in a JavaScript variable only. Nothing is written to
//     localStorage, sessionStorage or cookies.
//   * Text from the server is shown with textContent, never as HTML, so a
//     document that contains markup cannot run anything in this page.

(function () {
  "use strict";

  var M = window.AskMessages;
  var REQUEST_TIMEOUT_MS = 60000; // generating an answer can take a while

  var EXAMPLES = [
    "How many days of annual leave do employees get?",
    "What are the office hours?",
    "How long must passwords be?",
    "What is the daily meal allowance for international travel?",
    "What is the salary range for Band C?",
  ];

  var form = document.getElementById("ask-form");
  var questionBox = document.getElementById("question");
  var sendButton = document.getElementById("send");
  var counter = document.getElementById("counter");
  var log = document.getElementById("log");
  var emptyNote = document.getElementById("empty");
  var teamSelect = document.getElementById("team");
  var keyInput = document.getElementById("apikey");
  var keyStatus = document.getElementById("key-status");
  var clearKeys = document.getElementById("clear-keys");
  var clearChat = document.getElementById("clear-chat");
  var examples = document.getElementById("examples");

  // One key per team label, kept in memory only.
  var keys = { hr: "", finance: "", general: "" };
  var busy = false;

  // ---- small helpers -------------------------------------------------------
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function teamLabel() {
    return teamSelect.options[teamSelect.selectedIndex].text;
  }

  function scrollToEnd() {
    log.scrollTop = log.scrollHeight;
  }

  function addMessage(node) {
    if (emptyNote && emptyNote.parentNode) emptyNote.parentNode.removeChild(emptyNote);
    log.appendChild(node);
    scrollToEnd();
    return node;
  }

  // ---- key handling ---------------------------------------------------------
  function refreshKeyStatus() {
    var has = keys[teamSelect.value] !== "";
    keyStatus.textContent = has
      ? "A key is entered for " + teamLabel() + "."
      : "No key entered for " + teamLabel() + ".";
    keyStatus.className = "status " + (has ? "ok" : "warn");
  }

  teamSelect.addEventListener("change", function () {
    keyInput.value = keys[teamSelect.value];
    refreshKeyStatus();
  });

  keyInput.addEventListener("input", function () {
    keys[teamSelect.value] = keyInput.value.trim();
    refreshKeyStatus();
  });

  clearKeys.addEventListener("click", function () {
    keys = { hr: "", finance: "", general: "" };
    keyInput.value = "";
    refreshKeyStatus();
  });

  // ---- rendering ---------------------------------------------------------------
  function renderUser(text, who) {
    var box = el("article", "msg user");
    box.appendChild(el("p", "who", "You (" + who + " key)"));
    box.appendChild(el("p", "body", text));
    addMessage(box);
  }

  function renderThinking() {
    var box = el("article", "msg bot thinking");
    box.setAttribute("aria-busy", "true");
    box.appendChild(el("p", "who", "Assistant"));
    var body = el("p", "body");
    body.appendChild(el("span", "spinner"));
    body.appendChild(document.createTextNode(" Searching the documents\u2026"));
    box.appendChild(body);
    return addMessage(box);
  }

  function renderAnswer(reply) {
    var refusal = M.isRefusal(reply);
    var box = el("article", "msg bot" + (refusal ? " refusal" : ""));
    box.appendChild(el("p", "who", "Assistant"));
    box.appendChild(el("p", "body", reply.answer));

    if (reply.citations.length > 0) {
      var sources = el("div", "sources");
      sources.appendChild(el("span", "sources-label", "Sources"));
      var list = el("ul", "chips");
      reply.citations.forEach(function (citation) {
        list.appendChild(el("li", "chip", M.formatCitation(citation)));
      });
      sources.appendChild(list);
      box.appendChild(sources);
    } else if (refusal) {
      box.appendChild(el("p", "hint", "No accessible document answers this question."));
    }
    return box;
  }

  function renderError(message) {
    var box = el("article", "msg bot error");
    box.setAttribute("role", "alert");
    box.appendChild(el("p", "who", "Error"));
    box.appendChild(el("p", "body", message));
    return box;
  }

  function replace(oldNode, newNode) {
    log.replaceChild(newNode, oldNode);
    scrollToEnd();
  }

  // ---- sending -------------------------------------------------------------------
  function setBusy(value) {
    busy = value;
    sendButton.disabled = value;
    sendButton.textContent = value ? "Asking\u2026" : "Ask";
    form.setAttribute("aria-busy", value ? "true" : "false");
  }

  async function ask(question, key) {
    var controller = new AbortController();
    var timer = setTimeout(function () {
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    try {
      // Only the question is sent in the body. No team, no role.
      var response = await fetch("/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ question: question }),
        signal: controller.signal,
      });
      var body = null;
      try {
        body = await response.json();
      } catch (ignored) {
        body = null;
      }
      if (!response.ok) {
        return { failure: { status: response.status, body: body, retryAfter: response.headers.get("Retry-After") } };
      }
      if (!M.isValidReply(body)) return { failure: { status: 0, body: null } };
      return { reply: body };
    } catch (error) {
      return { failure: { networkError: true, timedOut: error && error.name === "AbortError" } };
    } finally {
      clearTimeout(timer);
    }
  }

  async function submit() {
    if (busy) return;

    var checked = M.validateQuestion(questionBox.value);
    if (!checked.ok) {
      addMessage(renderError(checked.message));
      return;
    }
    var key = keys[teamSelect.value];
    if (key === "") {
      addMessage(renderError("Enter the API key for " + teamLabel() + " first (left panel)."));
      keyInput.focus();
      return;
    }

    renderUser(checked.value, teamLabel());
    questionBox.value = "";
    updateCounter();
    var thinking = renderThinking();
    setBusy(true);

    var result = await ask(checked.value, key);
    replace(thinking, result.reply ? renderAnswer(result.reply) : renderError(M.describeFailure(result.failure)));

    setBusy(false);
    questionBox.focus();
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    submit();
  });

  questionBox.addEventListener("keydown", function (event) {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  });

  function updateCounter() {
    counter.textContent = questionBox.value.length + " / " + M.MAX_QUESTION_LENGTH;
  }
  questionBox.addEventListener("input", updateCounter);

  clearChat.addEventListener("click", function () {
    while (log.firstChild) log.removeChild(log.firstChild);
    if (emptyNote) log.appendChild(emptyNote);
  });

  // ---- example questions -------------------------------------------------------------
  EXAMPLES.forEach(function (text) {
    var item = el("li");
    var button = el("button", "example", text);
    button.type = "button";
    button.addEventListener("click", function () {
      questionBox.value = text;
      updateCounter();
      questionBox.focus();
    });
    item.appendChild(button);
    examples.appendChild(item);
  });

  refreshKeyStatus();
  updateCounter();
})();
