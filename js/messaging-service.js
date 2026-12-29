import { db } from "./firebase-config.js";
import {
  arrayUnion,
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  startAfter,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

const MESSAGE_PAGE_SIZE = 30;

export function getConversationId(customerId, tailorId) {
  if (!customerId || !tailorId) {
    throw new Error("A customer and tailor are required.");
  }
  return `${customerId}_${tailorId}`;
}

export async function createConversationForTailor(user, profile, tailorId, bookingId = "") {
  validateCustomer(user, profile);
  if (!tailorId || tailorId === user.uid) {
    throw new Error("Choose a valid approved tailor.");
  }

  const tailorSnapshot = await getDoc(doc(db, "tailors", tailorId));
  if (!tailorSnapshot.exists() || tailorSnapshot.data().verificationStatus !== "approved") {
    throw new Error("This tailor is not approved for messaging.");
  }
  const tailor = tailorSnapshot.data();
  const conversationId = getConversationId(user.uid, tailorId);
  const conversationRef = doc(db, "conversations", conversationId);
  const customerName = profile.fullName || profile.name || "Customer";
  const tailorName = tailor.shopName || tailor.name || "Tailor";

  await runTransaction(db, async (transaction) => {
    const existing = await transaction.get(conversationRef);
    if (!existing.exists()) {
      transaction.set(conversationRef, {
        customerId: user.uid,
        tailorId,
        participants: [user.uid, tailorId],
        customerName,
        tailorName,
        lastMessage: "",
        lastMessageSenderId: "",
        lastMessageTime: null,
        unreadCount: {
          [user.uid]: 0,
          [tailorId]: 0
        },
        relatedBookingIds: bookingId ? [bookingId] : [],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      return;
    }
    if (bookingId) {
      transaction.update(conversationRef, {
        relatedBookingIds: arrayUnion(bookingId),
        updatedAt: serverTimestamp()
      });
    }
  });

  const conversationSnapshot = await getDoc(conversationRef);
  return conversationSnapshot.exists()
    ? { id: conversationSnapshot.id, ...conversationSnapshot.data() }
    : null;
}

export async function openConversationForBooking(user, profile, bookingId) {
  if (!bookingId) throw new Error("A booking is required.");
  const bookingSnapshot = await getDoc(doc(db, "bookings", bookingId));
  if (!bookingSnapshot.exists()) throw new Error("Booking not found.");
  const booking = bookingSnapshot.data();

  if (profile.role === "customer") {
    validateCustomer(user, profile);
    if (booking.customerId !== user.uid) {
      throw new Error("This booking does not belong to your customer account.");
    }
    return createConversationForTailor(user, profile, booking.tailorId, bookingId);
  }

  if (profile.role === "tailor") {
    validateTailor(user, profile);
    if (booking.tailorId !== user.uid) {
      throw new Error("This booking does not belong to your tailor account.");
    }
    const conversationId = getConversationId(booking.customerId, booking.tailorId);
    return getConversationById(conversationId, user, profile);
  }

  throw new Error("Only customers and approved tailors can open conversations.");
}

export async function getConversationById(conversationId, user, profile) {
  if (!conversationId) throw new Error("A conversation is required.");
  const snapshot = await getDoc(doc(db, "conversations", conversationId));
  if (!snapshot.exists()) throw new Error("Conversation not found.");
  const conversation = snapshot.data();
  validateParticipant(conversation, user, profile);
  return { id: snapshot.id, ...conversation };
}

export function subscribeConversations(userId, callback, onError) {
  if (!userId) throw new Error("A user is required.");
  return onSnapshot(
    query(
      collection(db, "conversations"),
      where("participants", "array-contains", userId),
      orderBy("updatedAt", "desc")
    ),
    (snapshot) => {
      callback(snapshot.docs.map((conversationDoc) => ({
        id: conversationDoc.id,
        ...conversationDoc.data()
      })));
    },
    onError
  );
}

export function subscribeUnreadCount(userId, callback, onError) {
  if (!userId) throw new Error("A user is required.");
  return onSnapshot(
    query(
      collection(db, "conversations"),
      where("participants", "array-contains", userId)
    ),
    (snapshot) => {
      const count = snapshot.docs.reduce((sum, conversationDoc) => {
        const unread = conversationDoc.data().unreadCount?.[userId];
        return sum + (Number.isFinite(Number(unread)) ? Number(unread) : 0);
      }, 0);
      callback(count);
    },
    onError
  );
}

export function subscribeMessages(conversationId, callback, onError) {
  if (!conversationId) throw new Error("A conversation is required.");
  return onSnapshot(
    query(
      collection(db, "conversations", conversationId, "messages"),
      orderBy("timestamp", "desc"),
      limit(MESSAGE_PAGE_SIZE)
    ),
    (snapshot) => {
      const messages = snapshot.docs.map((messageDoc) => ({
        id: messageDoc.id,
        ...messageDoc.data()
      })).reverse();
      callback({
        messages,
        oldestDoc: snapshot.docs[snapshot.docs.length - 1] || null,
        hasMore: snapshot.docs.length === MESSAGE_PAGE_SIZE
      });
    },
    onError
  );
}

export async function loadOlderMessages(conversationId, beforeDoc, pageSize = MESSAGE_PAGE_SIZE) {
  if (!conversationId || !beforeDoc) return [];
  const snapshot = await getDocs(
    query(
      collection(db, "conversations", conversationId, "messages"),
      orderBy("timestamp", "desc"),
      startAfter(beforeDoc),
      limit(pageSize)
    )
  );
  return {
    messages: snapshot.docs.map((messageDoc) => ({
      id: messageDoc.id,
      ...messageDoc.data()
    })).reverse(),
    oldestDoc: snapshot.docs[snapshot.docs.length - 1] || beforeDoc,
    hasMore: snapshot.docs.length === pageSize
  };
}

export async function sendMessage(conversationId, user, profile, text) {
  const cleanText = String(text || "").trim();
  if (!cleanText) throw new Error("Enter a message.");
  if (cleanText.length > 2000) {
    throw new Error("Messages must be 2000 characters or fewer.");
  }
  const conversationRef = doc(db, "conversations", conversationId);
  const conversationSnapshot = await getDoc(conversationRef);
  if (!conversationSnapshot.exists()) throw new Error("Conversation not found.");
  const conversation = conversationSnapshot.data();
  validateParticipant(conversation, user, profile);
  const receiverId = conversation.customerId === user.uid
    ? conversation.tailorId
    : conversation.customerId;

  const messageRef = doc(collection(conversationRef, "messages"));
  const batch = writeBatch(db);
  batch.set(messageRef, {
    senderId: user.uid,
    receiverId,
    text: cleanText,
    timestamp: serverTimestamp(),
    isRead: false
  });
  batch.update(conversationRef, {
    lastMessage: cleanText,
    lastMessageSenderId: user.uid,
    lastMessageTime: serverTimestamp(),
    updatedAt: serverTimestamp(),
    [`unreadCount.${receiverId}`]: increment(1)
  });
  await batch.commit();
  return messageRef.id;
}

export async function markConversationRead(conversationId, user, profile) {
  const conversationRef = doc(db, "conversations", conversationId);
  const conversationSnapshot = await getDoc(conversationRef);
  if (!conversationSnapshot.exists()) throw new Error("Conversation not found.");
  const conversation = conversationSnapshot.data();
  validateParticipant(conversation, user, profile);

  const unreadSnapshot = await getDocs(
    query(
      collection(conversationRef, "messages"),
      where("receiverId", "==", user.uid)
    )
  );
  const unreadMessages = unreadSnapshot.docs.filter(
    (messageDoc) => messageDoc.data().isRead !== true
  );

  const readBatch = writeBatch(db);
  readBatch.update(conversationRef, {
    [`unreadCount.${user.uid}`]: 0
  });
  await readBatch.commit();

  for (let index = 0; index < unreadMessages.length; index += 450) {
    const batch = writeBatch(db);
    unreadMessages.slice(index, index + 450).forEach((messageDoc) => {
      batch.update(messageDoc.ref, { isRead: true });
    });
    await batch.commit();
  }
}

function validateCustomer(user, profile) {
  if (!user?.uid || profile?.role !== "customer" || profile?.accountStatus !== "active") {
    throw new Error("An active customer account is required.");
  }
}

function validateTailor(user, profile) {
  if (!user?.uid || profile?.role !== "tailor" || profile?.accountStatus !== "active") {
    throw new Error("An active tailor account is required.");
  }
}

function validateParticipant(conversation, user, profile) {
  if (!conversation?.participants?.includes(user?.uid)) {
    throw new Error("You are not a participant in this conversation.");
  }
  if (profile?.role === "customer") {
    validateCustomer(user, profile);
    if (conversation.customerId !== user.uid) {
      throw new Error("This conversation does not belong to your customer account.");
    }
    return;
  }
  if (profile?.role === "tailor") {
    validateTailor(user, profile);
    if (conversation.tailorId !== user.uid) {
      throw new Error("This conversation does not belong to your tailor account.");
    }
    return;
  }
  throw new Error("Only customers and tailors can access conversations.");
}
