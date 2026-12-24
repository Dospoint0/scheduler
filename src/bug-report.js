/**
 * Private bug reports for scheduler. No storage or console interception.
 * INDEX
 * record / errorKind   bounded, sanitized history
 * openReport           freeze the visible diagnostics for review
 * reportData / plain   format the reviewed fields
 * send                 submit to the private mail relay
 * copy / download      local fallbacks
 */
(() => {
  const app = "scheduler";
  const dialog = document.querySelector("#bug-report");
  const description = dialog.querySelector("textarea");
  const category = dialog.querySelector("select");
  const include = dialog.querySelector("input");
  const preview = dialog.querySelector("pre");
  const feedback = dialog.querySelector("[role=status]");
  const submit = dialog.querySelector("[data-send]");
  const entries = [];
  let previousBody, requestId;

  /** In: fixed event label. Out: none.
   * Why: cap memory use even during repeated failures. */
  function record(label) {
    if (entries.length >= 40) entries.shift();
    entries.push(new Date().toISOString().slice(11, 23) + "  " + label);
  }

  /** In: unknown thrown value. Out: safe error class.
   * Why: even error names and messages can contain user content. */
  function errorKind(error) {
    try {
      for (const type of [TypeError, RangeError, ReferenceError, SyntaxError, DOMException]) {
        if (error instanceof type) return type.name;
      }
    } catch { /* A revoked proxy can throw on instanceof. */ }
    return "Error";
  }

  record(navigator.onLine ? "Started online" : "Started offline");
  window.addEventListener("online", () => record("Online"));
  window.addEventListener("offline", () => record("Offline"));
  window.addEventListener("error", event => {
    if (event instanceof ErrorEvent) {
      record(errorKind(event.error) + " at line " + event.lineno + ", column " + event.colno);
    } else if (["SCRIPT", "LINK", "IMG", "VIDEO", "AUDIO"].includes(event.target?.tagName)) {
      record(event.target.tagName + " load failed");
    }
  }, true);
  window.addEventListener("unhandledrejection", event => record("Unhandled rejection: " + errorKind(event.reason)));
  document.addEventListener("webglcontextlost", () => record("WebGL context lost"), true);
  const allowed = new Set(["connected", "disconnected", "connection failed", "creation refused", "creation failed", "created event", "Could not save availability", "Could not save your name", "Could not remove that person"]);
  window.addEventListener("bug:activity", event => {
    if (allowed.has(event.detail)) record(event.detail);
  });

  /** In: none. Out: none.
   * Why: freeze logs before review so later activity cannot silently enter a report. */
  function openReport() {
    if (dialog.open) return;
    if (previousBody) {
      // Keep the same reviewed snapshot and retry key across Escape.
      dialog.showModal();
      return;
    }
    feedback.textContent = "";
    const browser = navigator.userAgent.match(/(?:Edg|Firefox|Chrome|Version)\/\d+/)?.[0] || "Unknown browser";
    preview.textContent = [
      new Date().toISOString() + " · " + browser + " · " + innerWidth + "×" + innerHeight,
      ...entries,
    ].join("\n");
    dialog.showModal();
    preview.scrollTop = preview.scrollHeight;
  }

  document.addEventListener("click", event => {
    if (event.target.closest?.("#report-bug")) openReport();
  });
  window.addEventListener("keydown", event => {
    if (dialog.open) {
      event.stopImmediatePropagation();
    } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey &&
               event.code === "Period" && !event.isComposing && !event.repeat) {
      event.preventDefault();
      event.stopImmediatePropagation();
      openReport();
    }
  }, true);
  dialog.querySelector("[data-dismiss]").onclick = () => dialog.close();

  /** In: current fields. Out: payload.
   * Why: all export paths honor the same consent choice. */
  function reportData() {
    return { app, category: category.value, description: description.value.trim(),
      logs: include.checked ? preview.textContent : "" };
  }

  /** In: current fields. Out: text report.
   * Why: keep offline exports readable without developer tools. */
  function plain() {
    const data = reportData();
    return [app, data.category, data.description, data.logs].filter(Boolean).join("\n\n");
  }

  /** In: form submit. Out: none.
   * Why: retry uncertain deliveries with the same ID and retain failed drafts. */
  async function send(event) {
    event.preventDefault();
    if (submit.disabled) return;
    const data = reportData();
    if (!data.description) {
      feedback.textContent = "Describe what happened first.";
      description.focus();
      return;
    }
    const body = JSON.stringify(data);
    submit.disabled = description.disabled = category.disabled = include.disabled = true;
    feedback.textContent = "Sending…";
    try {
      if (body !== previousBody) {
        requestId = crypto.randomUUID();
        previousBody = body;
      }
      const response = await fetch("https://scheduler-api.naiflohani.com/bugs", {
        method: "POST", credentials: "omit", referrerPolicy: "no-referrer", redirect: "error",
        headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(12000),
        body: JSON.stringify({ ...data, id: requestId }),
      });
      if (response.status === 429) {
        feedback.textContent = "Too many reports. Please wait a minute and retry.";
        return;
      }
      if (response.status !== 202) throw new Error();
      feedback.textContent = "Report accepted for email delivery. Thank you!";
      description.value = category.value = "";
      previousBody = undefined;
    } catch {
      feedback.textContent = "Couldn’t confirm delivery. Retry or download your report.";
    } finally {
      submit.disabled = description.disabled = category.disabled = include.disabled = false;
    }
  }

  /** In: none. Out: none.
   * Why: allow manual sharing when email is unavailable. */
  async function copy() {
    try {
      await navigator.clipboard.writeText(plain());
      feedback.textContent = "Report copied.";
    } catch {
      feedback.textContent = "Clipboard unavailable. Download the report instead.";
    }
  }

  /** In: none. Out: text file download.
   * Why: preserve drafts offline without storing them in the app. */
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([plain()], { type: "text/plain" }));
    link.download = app + "-bug-report.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }

  dialog.querySelector("form").onsubmit = send;
  dialog.querySelector("[data-copy]").onclick = copy;
  dialog.querySelector("[data-download]").onclick = download;
  dialog.oninput = () => {
    feedback.textContent = "";
    if (!description.value.trim()) previousBody = undefined;
  };
})();
