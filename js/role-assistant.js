import { app, auth } from "./firebase-config.js";
import { roleAssistantConfigs } from "./role-assistant-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";

const assistantEndpoint = "https://stitchhub-ai-assistant.manjumanikandan010.workers.dev/chat";
const maxConversationMessages = 40;
const maxHistoryMessages = 12;
let activeAssistantCleanup = null;

console.info("[StitchHub assistant] module loaded", { endpoint: assistantEndpoint });

export function initRoleAssistant(role, uid) {
  const config = roleAssistantConfigs[role];
  const initChecks = {
    role,
    hasConfig: Boolean(config),
    hasApp: Boolean(app),
    hasAuth: Boolean(auth),
    hasUid: Boolean(uid),
    authenticatedUidMatches: Boolean(auth?.currentUser && auth.currentUser.uid === uid),
  };
  console.info("[StitchHub assistant] initRoleAssistant entry", initChecks);
  console.info("[StitchHub assistant] initialization authentication validation", {
    authUserReady: Boolean(auth?.currentUser),
    authenticatedUidMatches: initChecks.authenticatedUidMatches,
  });
  if (!config || !app || !auth || !uid || !initChecks.authenticatedUidMatches) {
    console.info("[StitchHub assistant] initialization skipped", initChecks);
    return;
  }

  activeAssistantCleanup?.();
  ensureAssistantStylesheet();

  const root = document.createElement("div");
  root.id = "role-assistant-root";
  root.className = "role-assistant";
  root.dataset.uid = uid;
  root.dataset.role = role;
  root.innerHTML = `
    <button class="role-assistant-launcher" type="button" aria-label="Open ${config.name}" aria-expanded="false">
      <i data-lucide="message-circle" aria-hidden="true"></i>
    </button>
    <section class="role-assistant-panel" role="dialog" aria-label="${config.name}" aria-modal="false" hidden>
      <header class="role-assistant-header">
        <div class="role-assistant-heading">
          <span class="role-assistant-avatar"><i data-lucide="scissors" aria-hidden="true"></i></span>
          <div>
            <strong>${config.name}</strong>
            <span class="role-assistant-presence"><i aria-hidden="true"></i>Online</span>
          </div>
        </div>
        <div class="role-assistant-header-actions">
          <button class="role-assistant-icon-button" data-clear-chat type="button" aria-label="Clear chat history" title="Clear chat">
            <i data-lucide="trash-2" aria-hidden="true"></i>
          </button>
          <button class="role-assistant-icon-button" data-close-chat type="button" aria-label="Close assistant">
            <i data-lucide="x" aria-hidden="true"></i>
          </button>
        </div>
      </header>
      <div class="role-assistant-messages" aria-live="polite" aria-relevant="additions text"></div>
      <div class="role-assistant-typing" aria-live="polite" hidden>
        <span></span><span></span><span></span><em>Assistant is typing</em>
      </div>
      <div class="role-assistant-quick-replies" aria-label="Suggested questions">
        ${config.quickReplies.map((reply) =>
          `<button type="button" data-quick-reply="${reply}">${reply}</button>`
        ).join("")}
      </div>
      <form class="role-assistant-composer">
        <label class="visually-hidden" for="role-assistant-input">Message the assistant</label>
        <input id="role-assistant-input" name="message" type="text" maxlength="1500" autocomplete="off" placeholder="Ask StitchHub…" required>
        <button class="role-assistant-send" type="submit" aria-label="Send message">
          <i data-lucide="send" aria-hidden="true"></i>
        </button>
      </form>
      <p class="role-assistant-disclaimer">AI replies may be inaccurate. Don't share measurements, contact, password, or payment details.</p>
    </section>
  `;
  document.body.append(root);
  if (window.lucide) window.lucide.createIcons();

  const launcher = root.querySelector(".role-assistant-launcher");
  const panel = root.querySelector(".role-assistant-panel");
  const messagesElement = root.querySelector(".role-assistant-messages");
  const typingIndicator = root.querySelector(".role-assistant-typing");
  const form = root.querySelector(".role-assistant-composer");
  const input = form.elements.message;
  const clearButton = root.querySelector("[data-clear-chat]");
  let messages = [];
  let pending = false;
  let stopped = false;
  let unsubscribeAuth = () => {};

  const renderMessages = () => {
    messagesElement.replaceChildren();
    if (!messages.length) {
      addMessage("assistant", config.welcome);
    } else {
      messages.forEach((message) => addMessage(message.role, message.content));
    }
    messagesElement.scrollTop = messagesElement.scrollHeight;
  };

  renderMessages();

  const addNotice = (message, isError = false) => {
    const notice = document.createElement("p");
    notice.className = `role-assistant-notice${isError ? " is-error" : ""}`;
    notice.textContent = message;
    messagesElement.append(notice);
    messagesElement.scrollTop = messagesElement.scrollHeight;
  };

  function addMessage(messageRole, text) {
    const bubble = document.createElement("div");
    bubble.className = `role-assistant-message role-assistant-message--${messageRole}`;
    bubble.textContent = text;
    messagesElement.append(bubble);
  }

  const setPending = (value) => {
    pending = value;
    typingIndicator.hidden = !value;
    input.disabled = value;
    root.querySelector(".role-assistant-send").disabled = value;
    clearButton.disabled = value;
    root.querySelectorAll("[data-quick-reply]").forEach((button) => {
      button.disabled = value;
    });
    if (value) messagesElement.scrollTop = messagesElement.scrollHeight;
  };

  const openChat = () => {
    panel.hidden = false;
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
    input.focus();
  };

  const closeChat = () => {
    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus();
  };

  const sendMessage = async (value) => {
    const message = String(value || "").trim();
    console.info("[StitchHub assistant] sendMessage entry", {
      hasMessage: Boolean(message),
      messageLength: message.length,
      pending,
      stopped,
    });
    if (!message || pending || stopped) return;
    const authenticatedUidMatches = auth.currentUser?.uid === uid;
    console.info("[StitchHub assistant] send authentication validation", {
      authUserReady: Boolean(auth.currentUser),
      authenticatedUidMatches,
    });
    if (!authenticatedUidMatches) {
      addNotice("Your session has ended. Sign in again to continue.", true);
      return;
    }

    const history = messages
      .slice(-maxHistoryMessages)
      .map(({ role: messageRole, content }) => ({ role: messageRole, content }));
    messages = [...messages, {
      role: "user",
      content: message,
      createdAt: new Date().toISOString(),
    }].slice(-maxConversationMessages);
    renderMessages();
    input.value = "";
    setPending(true);
    try {
      const reply = await requestAssistant(role, message, history);
      messages = [...messages, {
        role: "assistant",
        content: reply,
        createdAt: new Date().toISOString(),
      }].slice(-maxConversationMessages);
      renderMessages();
    } catch (error) {
      addNotice(error.message || "The assistant could not respond. Please try again.", true);
    } finally {
      setPending(false);
      input.focus();
    }
  };

  const submitMessage = (event) => {
    console.info("[StitchHub assistant] form submit handler", {
      hasMessage: Boolean(input.value.trim()),
      messageLength: input.value.trim().length,
    });
    event.preventDefault();
    void sendMessage(input.value);
  };

  const clearHistory = async () => {
    if (pending || stopped) return;
    clearButton.disabled = true;
    messages = [];
    renderMessages();
    addNotice("Your chat history has been cleared.");
    clearButton.disabled = false;
  };

  const onRootClick = (event) => {
    if (event.target.closest(".role-assistant-launcher")) {
      void openChat();
      return;
    }
    if (event.target.closest("[data-close-chat]")) {
      closeChat();
      return;
    }
    if (event.target.closest("[data-clear-chat]")) {
      void clearHistory();
      return;
    }
    const quickReply = event.target.closest("[data-quick-reply]");
    if (quickReply) void sendMessage(quickReply.dataset.quickReply);
  };

  const onKeyDown = (event) => {
    if (event.key === "Escape" && !panel.hidden) closeChat();
  };

  root.addEventListener("click", onRootClick);
  form.addEventListener("submit", submitMessage);
  document.addEventListener("keydown", onKeyDown);

  const removeAssistant = () => {
    if (stopped) return;
    stopped = true;
    unsubscribeAuth();
    document.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("pagehide", removeAssistant);
    root.remove();
    activeAssistantCleanup = null;
  };

  window.addEventListener("pagehide", removeAssistant, { once: true });
  activeAssistantCleanup = removeAssistant;
  const stopAuthObserver = onAuthStateChanged(auth, (user) => {
    if (!user || user.uid !== uid) removeAssistant();
  });
  unsubscribeAuth = stopAuthObserver;
  if (stopped) unsubscribeAuth();
}

function ensureAssistantStylesheet() {
  if (document.querySelector("#role-assistant-styles")) return;
  const stylesheet = document.createElement("link");
  stylesheet.id = "role-assistant-styles";
  stylesheet.rel = "stylesheet";
  stylesheet.href = window.sitePath("/css/role-assistant.css");
  document.head.append(stylesheet);
}

async function requestAssistant(persona, message, history) {
  let response;
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 60000);
  try {
    console.info("[StitchHub assistant] immediately before fetch", {
      endpoint: assistantEndpoint,
      persona,
      historyCount: history.length,
      messageLength: message.length,
    });
    response = await fetch(assistantEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ persona, message, history }),
      signal: controller.signal,
    });
  } catch (error) {
    console.info("[StitchHub assistant] fetch failed", {
      errorName: error?.name || "UnknownError",
      errorMessage: error?.message || "No error message",
    });
    if (error.name === "AbortError") {
      throw new Error("The assistant took too long to respond. Please try again.");
    }
    throw new Error("The assistant service could not be reached. Check your connection and try again.");
  } finally {
    window.clearTimeout(timeoutId);
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("The assistant service returned an invalid response. Please try again.");
  }

  if (!response.ok || result?.success !== true || typeof result.reply !== "string" || !result.reply.trim()) {
    const serverMessage = typeof result?.error === "string"
      ? result.error
      : typeof result?.error?.message === "string"
        ? result.error.message
      : typeof result?.message === "string"
        ? result.message
        : "";
    if (serverMessage && serverMessage.length <= 200 && !/\binternal\b/i.test(serverMessage)) {
      throw new Error(serverMessage);
    }
    if (response.status === 401) {
      throw new Error("The assistant service rejected the request. Please try again later.");
    }
    if (response.status >= 500) {
      throw new Error("The assistant service is temporarily unavailable. Please try again.");
    }
    throw new Error("The assistant service returned an unexpected response. Please try again.");
  }

  return result.reply.trim();
}
