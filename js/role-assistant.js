import { app, auth } from "./firebase-config.js";
import { roleAssistantConfigs } from "./role-assistant-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getFunctions,
  httpsCallable,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-functions.js";

let activeAssistantCleanup = null;

export function initRoleAssistant(role, uid) {
  const config = roleAssistantConfigs[role];
  if (!config || !app || !auth || !uid || auth.currentUser?.uid !== uid) return;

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
  const assistant = httpsCallable(getFunctions(app, "us-central1"), "roleAssistant", {
    timeout: 60000,
  });
  let messages = [];
  let historyLoaded = false;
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

  const loadHistory = async () => {
    if (historyLoaded || stopped) return;
    const result = await assistant({ action: "history" });
    if (result.data?.role !== role) {
      throw new Error("Your portal role changed. Refresh this page to continue.");
    }
    messages = Array.isArray(result.data.messages) ? result.data.messages : [];
    historyLoaded = true;
    renderMessages();
  };

  const openChat = async () => {
    panel.hidden = false;
    launcher.hidden = true;
    launcher.setAttribute("aria-expanded", "true");
    input.focus();
    try {
      await loadHistory();
    } catch (error) {
      addNotice(error.message || "Chat history could not be loaded.", true);
    }
  };

  const closeChat = () => {
    panel.hidden = true;
    launcher.hidden = false;
    launcher.setAttribute("aria-expanded", "false");
    launcher.focus();
  };

  const sendMessage = async (value) => {
    const message = String(value || "").trim();
    if (!message || pending || stopped) return;
    if (auth.currentUser?.uid !== uid) {
      addNotice("Your session has ended. Sign in again to continue.", true);
      return;
    }
    try {
      await loadHistory();
    } catch (error) {
      addNotice(error.message || "Chat history could not be loaded.", true);
      return;
    }

    messages = [...messages, {
      role: "user",
      content: message,
      createdAt: new Date().toISOString(),
    }].slice(-40);
    renderMessages();
    input.value = "";
    setPending(true);
    try {
      const result = await assistant({ action: "send", message });
      if (result.data?.role !== role || typeof result.data?.reply !== "string") {
        throw new Error("The assistant returned an unexpected response. Please try again.");
      }
      messages = Array.isArray(result.data.messages)
        ? result.data.messages
        : [...messages, { role: "assistant", content: result.data.reply }];
      renderMessages();
    } catch (error) {
      addNotice(error.message || "The assistant could not respond. Please try again.", true);
    } finally {
      setPending(false);
      input.focus();
    }
  };

  const submitMessage = (event) => {
    event.preventDefault();
    void sendMessage(input.value);
  };

  const clearHistory = async () => {
    if (pending || stopped) return;
    clearButton.disabled = true;
    try {
      const result = await assistant({ action: "clear" });
      if (result.data?.role !== role) throw new Error("Your portal role changed. Refresh this page.");
      messages = [];
      historyLoaded = true;
      renderMessages();
      addNotice("Your chat history has been cleared.");
    } catch (error) {
      addNotice(error.message || "Chat history could not be cleared.", true);
    } finally {
      clearButton.disabled = false;
    }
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
  stylesheet.href = "/css/role-assistant.css";
  document.head.append(stylesheet);
}
