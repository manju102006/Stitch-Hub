import { auth, db } from "./firebase-config.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getCurrentProfile } from "./role-guard.js";
import { logout } from "./auth.js";
import { addPortalLinks } from "./portal.js";
import {
  createConversationForTailor,
  getConversationById,
  loadOlderMessages,
  markConversationRead,
  openConversationForBooking,
  sendMessage,
  subscribeConversations,
  subscribeMessages,
  subscribeUnreadCount
} from "./messaging-service.js";
import { escapeHtml, setButtonLoading, showToast } from "./utils.js";

const state = {
  initialized: false,
  authUnsubscribe: null,
  conversationUnsubscribe: null,
  messageUnsubscribe: null,
  unreadUnsubscribe: null,
  currentUser: null,
  profile: null,
  conversations: [],
  activeConversationId: null,
  activeConversation: null,
  messages: [],
  oldestDoc: null,
  hasMore: false,
  requestedResolved: false
};

export function initMessagesPage() {
  if (state.initialized) return;
  state.initialized = true;
  bindPageEvents();
  state.authUnsubscribe = onAuthStateChanged(auth, handleAuthState);
  window.addEventListener("pagehide", releasePageResources, { once: true });
}

export function initMessageUnreadBadge() {
  let unsubscribe = null;
  onAuthStateChanged(auth, async (user) => {
    unsubscribe?.();
    if (!user) {
      setUnreadBadge(0);
      return;
    }
    try {
      const profile = await getCurrentProfile(user);
      if (!profile || !["customer", "tailor"].includes(profile.role) ||
          profile.accountStatus !== "active") {
        setUnreadBadge(0);
        return;
      }
      unsubscribe = subscribeUnreadCount(
        user.uid,
        setUnreadBadge,
        (error) => {
          console.error("Unread message count could not be loaded:", error);
          setUnreadBadge(0);
        }
      );
    } catch (error) {
      console.error("Message unread badge could not be initialized:", error);
      setUnreadBadge(0);
    }
  });
  window.addEventListener("pagehide", () => unsubscribe?.(), { once: true });
}

async function handleAuthState(user) {
  state.conversationUnsubscribe?.();
  state.messageUnsubscribe?.();
  state.unreadUnsubscribe?.();
  state.currentUser = user;
  if (!user) {
    window.location.replace(window.sitePath("/login.html?returnTo=/messages.html"));
    return;
  }

  try {
    const profile = await getCurrentProfile(user);
    if (!profile || !["customer", "tailor"].includes(profile.role) ||
        profile.accountStatus !== "active") {
      throw new Error("A customer or approved tailor account is required.");
    }
    if (profile.role === "tailor") {
      const tailorSnapshot = await getDoc(doc(db, "tailors", user.uid));
      if (!tailorSnapshot.exists() ||
          tailorSnapshot.data().verificationStatus !== "approved") {
        throw new Error("Only approved tailors can use messaging.");
      }
    }
    state.profile = profile;
    configureNavigation(profile);
    setProfileName(profile);
    setPageStatus("Loading conversations…");
    state.conversationUnsubscribe = subscribeConversations(
      user.uid,
      handleConversations,
      (error) => {
        console.error("Conversation list could not be loaded:", error);
        setPageStatus(error.message || "Conversations could not be loaded.", true);
      }
    );
    state.unreadUnsubscribe = subscribeUnreadCount(
      user.uid,
      setUnreadBadge,
      (error) => {
        console.error("Unread message count could not be loaded:", error);
        setUnreadBadge(0);
      }
    );
    await resolveRequestedConversation();
  } catch (error) {
    console.error("Messages page authorization failed:", error);
    setPageStatus(error.message || "Messages could not be opened.", true);
  }
}

function bindPageEvents() {
  document.querySelector("[data-messages-logout]")?.addEventListener("click", () => logout());
  document.querySelector("[data-mobile-menu]")?.addEventListener("click", () => {
    document.querySelector(".portal-sidebar")?.classList.toggle("open");
  });
  document.querySelector("#conversationSearch")?.addEventListener("input", renderConversationList);
  document.querySelector("#messageForm")?.addEventListener("submit", submitMessage);
  document.querySelector("#loadOlderMessages")?.addEventListener("click", loadMoreMessages);
  document.querySelector("#chatBack")?.addEventListener("click", showConversationList);
  document.querySelector("#conversationList")?.addEventListener("click", (event) => {
    const item = event.target.closest("[data-conversation-id]");
    if (!item) return;
    const conversation = state.conversations.find(
      (entry) => entry.id === item.dataset.conversationId
    );
    if (conversation) selectConversation(conversation);
  });
}

async function resolveRequestedConversation() {
  if (state.requestedResolved) return;
  state.requestedResolved = true;
  const params = new URLSearchParams(window.location.search);
  const conversationId = params.get("conversationId");
  const tailorId = params.get("tailorId");
  const bookingId = params.get("bookingId");

  try {
    let conversation = null;
    if (conversationId) {
      conversation = await getConversationById(
        conversationId,
        state.currentUser,
        state.profile
      );
    } else if (tailorId) {
      if (state.profile.role !== "customer") {
        throw new Error("Only customers can start a conversation from a tailor profile.");
      }
      conversation = await createConversationForTailor(
        state.currentUser,
        state.profile,
        tailorId
      );
    } else if (bookingId) {
      conversation = await openConversationForBooking(
        state.currentUser,
        state.profile,
        bookingId
      );
    }
    if (conversation) selectConversation(conversation);
  } catch (error) {
    console.error("Requested conversation could not be opened:", error);
    setPageStatus(error.message || "The conversation could not be opened.", true);
  }
}

function handleConversations(conversations) {
  state.conversations = conversations;
  renderConversationList();
  if (!state.activeConversationId &&
      !new URLSearchParams(window.location.search).toString()) {
    const first = conversations[0];
    if (first) selectConversation(first);
  }
  if (!conversations.length) {
    setPageStatus("No conversations yet.");
  } else {
    setPageStatus("");
  }
}

function renderConversationList() {
  const container = document.querySelector("#conversationList");
  if (!container) return;
  const search = document.querySelector("#conversationSearch")?.value.trim().toLowerCase() || "";
  const filtered = state.conversations.filter((conversation) => {
    const name = conversationName(conversation).toLowerCase();
    const preview = String(conversation.lastMessage || "").toLowerCase();
    return !search || name.includes(search) || preview.includes(search);
  });
  if (!filtered.length) {
    container.innerHTML = `<div class="conversation-empty">
      <h3>${state.conversations.length ? "No matches" : "No conversations yet"}</h3>
      <p>${state.conversations.length ? "Try another search." : "Start a chat from a tailor profile or booking."}</p>
    </div>`;
    return;
  }
  container.innerHTML = filtered.map((conversation) => {
    const name = conversationName(conversation);
    const unread = Number(conversation.unreadCount?.[state.currentUser.uid] || 0);
    const active = conversation.id === state.activeConversationId;
    return `<button class="conversation-item${active ? " active" : ""}" type="button" data-conversation-id="${escapeHtml(conversation.id)}">
      <span class="conversation-avatar">${escapeHtml(initials(name))}</span>
      <span class="conversation-content">
        <span class="conversation-topline"><strong>${escapeHtml(name)}</strong><time>${escapeHtml(formatConversationTime(conversation.lastMessageTime))}</time></span>
        <span class="conversation-preview">${escapeHtml(conversation.lastMessage || "Start the conversation")}</span>
      </span>
      ${unread > 0 ? `<span class="unread-badge">${unread > 99 ? "99+" : unread}</span>` : ""}
    </button>`;
  }).join("");
}

function selectConversation(conversation) {
  if (!conversation) return;
  state.messageUnsubscribe?.();
  state.activeConversationId = conversation.id;
  state.activeConversation = conversation;
  state.messages = [];
  state.oldestDoc = null;
  state.hasMore = false;
  renderConversationList();
  renderActiveHeader(conversation);
  setChatStatus("Loading messages…");
  document.querySelector("#messageList").innerHTML =
    `<div class="chat-loading"><span class="scan-spinner" aria-hidden="true"></span><p>Loading messages…</p></div>`;
  document.querySelector("#messageForm").hidden = false;
  document.querySelector("#messageInput").disabled = false;
  document.querySelector("#messagesLayout").classList.add("chat-open");

  state.messageUnsubscribe = subscribeMessages(
    conversation.id,
    handleMessages,
    (error) => {
      console.error("Messages could not be loaded:", error);
      setChatStatus(error.message || "Messages could not be loaded.", true);
    }
  );
  markReadForActiveConversation();
}

function handleMessages({ messages, oldestDoc, hasMore }) {
  state.messages = messages;
  state.oldestDoc = oldestDoc;
  state.hasMore = hasMore;
  renderMessages();
  const hasUnread = messages.some(
    (message) => message.receiverId === state.currentUser.uid && message.isRead !== true
  );
  if (hasUnread) markReadForActiveConversation();
}

async function markReadForActiveConversation() {
  if (!state.activeConversationId) return;
  try {
    await markConversationRead(
      state.activeConversationId,
      state.currentUser,
      state.profile
    );
  } catch (error) {
    console.error("Conversation could not be marked as read:", error);
  }
}

async function loadMoreMessages() {
  if (!state.activeConversationId || !state.oldestDoc || !state.hasMore) return;
  const button = document.querySelector("#loadOlderMessages");
  setButtonLoading(button, true, "Loading");
  try {
    const result = await loadOlderMessages(
      state.activeConversationId,
      state.oldestDoc
    );
    const combined = [...result.messages, ...state.messages];
    state.messages = [...new Map(combined.map((message) => [message.id, message])).values()];
    state.oldestDoc = result.oldestDoc;
    state.hasMore = result.hasMore;
    renderMessages();
  } catch (error) {
    console.error("Older messages could not be loaded:", error);
    setChatStatus(error.message || "Older messages could not be loaded.", true);
  } finally {
    setButtonLoading(button, false);
  }
}

function renderMessages() {
  const container = document.querySelector("#messageList");
  if (!container) return;
  const loadButton = document.querySelector("#loadOlderMessages");
  loadButton.hidden = !state.hasMore;
  if (!state.messages.length) {
    container.innerHTML =
      `<div class="chat-empty"><h3>No messages yet</h3><p>Send the first message to start this conversation.</p></div>`;
    setChatStatus("");
    return;
  }
  container.innerHTML = state.messages.map((message) => {
    const sent = message.senderId === state.currentUser.uid;
    const time = formatMessageTime(message.timestamp);
    return `<article class="message-row ${sent ? "sent" : "received"}">
      <div class="message-bubble">
        <p>${escapeHtml(message.text)}</p>
        <div class="message-meta"><time>${escapeHtml(time)}</time>${sent ? `<span>${message.isRead ? "Read" : "Sent"}</span>` : ""}</div>
      </div>
    </article>`;
  }).join("");
  setChatStatus("");
  requestAnimationFrame(() => {
    container.scrollTop = container.scrollHeight;
  });
}

async function submitMessage(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const input = document.querySelector("#messageInput");
  const button = form.querySelector("[type='submit']");
  const text = input.value.trim();
  if (!text) {
    showToast("Enter a message.", "error");
    return;
  }
  if (!state.activeConversationId) {
    showToast("Select a conversation first.", "error");
    return;
  }
  setButtonLoading(button, true, "Sending");
  input.disabled = true;
  try {
    await sendMessage(
      state.activeConversationId,
      state.currentUser,
      state.profile,
      text
    );
    input.value = "";
  } catch (error) {
    console.error("Message could not be sent:", error);
    showToast(error.message || "Message could not be sent.", "error");
  } finally {
    input.disabled = false;
    setButtonLoading(button, false);
    input.focus();
  }
}

function renderActiveHeader(conversation) {
  const name = conversationName(conversation);
  document.querySelector("#chatParticipantName").textContent = name;
  document.querySelector("#chatParticipantRole").textContent =
    state.profile.role === "customer" ? "Tailor" : "Customer";
  document.querySelector("#chatParticipantInitials").textContent = initials(name);
}

function conversationName(conversation) {
  return state.profile.role === "customer"
    ? conversation.tailorName || "Tailor"
    : conversation.customerName || "Customer";
}

function configureNavigation(profile) {
  addPortalLinks(profile.role);
  const dashboardLink = document.querySelector("[data-dashboard-link]");
  if (dashboardLink) {
    dashboardLink.href = profile.role === "customer"
      ? "/customer/dashboard.html"
      : "/tailor/dashboard.html";
  }
  document.querySelectorAll("[data-role-label]").forEach((element) => {
    element.textContent = profile.role === "customer" ? "Customer messages" : "Tailor messages";
  });
}

function setProfileName(profile) {
  document.querySelectorAll("[data-profile-name]").forEach((element) => {
    element.textContent = profile.fullName || profile.name || "StitchHub member";
  });
}

function setUnreadBadge(count) {
  document.querySelectorAll("[data-message-unread]").forEach((element) => {
    element.textContent = count > 99 ? "99+" : String(count);
    element.hidden = count <= 0;
  });
}

function setPageStatus(message, isError = false) {
  const element = document.querySelector("#conversationStatus");
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function setChatStatus(message, isError = false) {
  const element = document.querySelector("#chatStatus");
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("error", isError);
}

function showConversationList() {
  document.querySelector("#messagesLayout")?.classList.remove("chat-open");
}

function initials(name) {
  return String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("") || "?";
}

function formatTimestamp(value) {
  const date = value?.toDate ? value.toDate() : new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date;
}

function formatConversationTime(value) {
  const date = formatTimestamp(value);
  if (!date) return "";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return new Intl.DateTimeFormat("en-IN", {
      hour: "numeric",
      minute: "2-digit"
    }).format(date);
  }
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short"
  }).format(date);
}

function formatMessageTime(value) {
  const date = formatTimestamp(value);
  if (!date) return "";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit"
  }).format(date);
}

function releasePageResources() {
  state.authUnsubscribe?.();
  state.conversationUnsubscribe?.();
  state.messageUnsubscribe?.();
  state.unreadUnsubscribe?.();
}
