import { store } from './store.js';
import { initNetwork } from './network.js';

const roomId = location.hash.slice(1) || 'general';
if (!location.hash) {
  location.hash = roomId;
}

const roomNameEl = document.getElementById('room-name');
const usersCountEl = document.getElementById('users-count');
const usersListEl = document.getElementById('users-list');
const usernameInput = document.getElementById('username-input');
const messagesContainer = document.getElementById('messages-container');
const messageForm = document.getElementById('message-form');
const messageInput = document.getElementById('message-input');
const copyLinkBtn = document.getElementById('copy-link-btn');
const themeToggleBtn = document.getElementById('theme-toggle-btn');
const debugBarEl = document.getElementById('debug-bar');

function setDebug(msg) {
  if (debugBarEl) {
    debugBarEl.textContent = `Debug: ${msg}`;
  }
}

window.addEventListener('error', (e) => {
  setDebug(`Window error: ${e.message}`);
});

window.addEventListener('unhandledrejection', (e) => {
  const reason = e.reason instanceof Error ? e.reason.message : String(e.reason);
  setDebug(`Promise rejection: ${reason}`);
});

function formatTime(ts) {
  const numeric = typeof ts === 'number' ? ts : Date.parse(ts);
  const date = Number.isFinite(numeric) ? new Date(numeric) : new Date();
  return date.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizePeerId(peerArg) {
  if (typeof peerArg === 'string') return peerArg;
  if (peerArg && typeof peerArg === 'object' && typeof peerArg.peerId === 'string') {
    return peerArg.peerId;
  }
  return String(peerArg || 'unknown');
}

function isMetadataEnvelope(obj) {
  return Boolean(
    obj &&
      typeof obj === 'object' &&
      obj.kind === 'message' &&
      'byteLength' in obj &&
      obj.text === undefined &&
      obj.message === undefined &&
      obj.body === undefined &&
      obj.content === undefined
  );
}

function decodeBinaryIfNeeded(raw) {
  if (raw instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(raw));
  }
  if (ArrayBuffer.isView(raw)) {
    return new TextDecoder().decode(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
  }
  return raw;
}

function extractChatMessage(raw, fallbackSender = 'Guest') {
  const decoded = decodeBinaryIfNeeded(raw);
  if (isMetadataEnvelope(decoded)) {
    return null;
  }

  let current = decoded;
  if (typeof current === 'string') {
    const trimmed = current.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        current = JSON.parse(trimmed);
      } catch {
        return {
          id: crypto.randomUUID(),
          sender: fallbackSender,
          text: current,
          timestamp: Date.now(),
        };
      }
    } else {
      return {
        id: crypto.randomUUID(),
        sender: fallbackSender,
        text: current,
        timestamp: Date.now(),
      };
    }
  }

  if (current && typeof current === 'object') {
    const inner =
      current.payload && !isMetadataEnvelope(current.payload)
        ? current.payload
        : current.data && !isMetadataEnvelope(current.data)
          ? current.data
          : current;

    const text =
      typeof inner.text === 'string'
        ? inner.text
        : typeof inner.message === 'string'
          ? inner.message
          : typeof inner.body === 'string'
            ? inner.body
            : typeof inner.content === 'string'
              ? inner.content
              : null;

    if (text === null) return null;

    return {
      id: inner.id || current.id || crypto.randomUUID(),
      sender: inner.sender || current.sender || fallbackSender,
      text,
      timestamp: inner.timestamp || current.timestamp || Date.now(),
    };
  }

  return null;
}

function initTheme() {
  const savedTheme = localStorage.getItem('p2p_theme');
  const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const isDark = savedTheme ? savedTheme === 'dark' : prefersDark;
  applyTheme(isDark);
}

function applyTheme(isDark) {
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  themeToggleBtn.textContent = isDark ? 'Light' : 'Dark';
  localStorage.setItem('p2p_theme', isDark ? 'dark' : 'light');
}

themeToggleBtn.addEventListener('click', () => {
  const currentlyDark = document.documentElement.getAttribute('data-theme') === 'dark';
  applyTheme(!currentlyDark);
});

function renderUsers() {
  usersCountEl.textContent = `Online: ${store.peers.size + 1}`;
  usersListEl.innerHTML = '';

  const myLi = document.createElement('li');
  myLi.textContent = `${store.myName} (You)`;
  myLi.style.fontWeight = 'bold';
  usersListEl.appendChild(myLi);

  store.peers.forEach((name) => {
    const li = document.createElement('li');
    li.textContent = name;
    usersListEl.appendChild(li);
  });
}

function renderMessages() {
  messagesContainer.innerHTML = '';
  store.messages.forEach((msg) => {
    const div = document.createElement('div');
    if (msg.isSystem) {
      div.className = 'msg system';
      div.textContent = msg.text;
    } else {
      div.className = `msg ${msg.isMine ? 'mine' : ''}`;
      const time = formatTime(msg.timestamp);
      const bodyText =
        typeof msg.text === 'string' ? msg.text : JSON.stringify(msg.text);
      div.innerHTML = `
        <div class="msg-meta">${escapeHtml(msg.sender || 'Guest')} • ${time}</div>
        <div>${escapeHtml(bodyText)}</div>
      `;
    }
    messagesContainer.appendChild(div);
  });
  messagesContainer.scrollTop = messagesContainer.scrollHeight;
}

function addSystemMessage(text) {
  store.addMessage({
    id: crypto.randomUUID(),
    text,
    timestamp: Date.now(),
    isSystem: true,
  });
  renderMessages();
}

function escapeHtml(str) {
  const p = document.createElement('p');
  p.textContent = str;
  return p.innerHTML;
}

initTheme();
store.init();
roomNameEl.textContent = decodeURIComponent(roomId);
usernameInput.value = store.myName;
renderUsers();

let net = null;

(async () => {
  try {
    net = await initNetwork(roomId, {
      onDebug(msg) {
        setDebug(msg);
      },

      onPeerJoin(peerArg) {
        const peerId = normalizePeerId(peerArg);
        net?.sendProfileTo({ name: store.myName }, peerId);
        const history = store.getRecentHistory();
        if (history.length > 0) {
          net?.sendHistoryTo(history, peerId);
        }
      },

      onPeerLeave(peerArg) {
        const peerId = normalizePeerId(peerArg);
        const leftName = store.removePeer(peerId) || 'A user';
        renderUsers();
        addSystemMessage(`${leftName} left the room`);
      },

      onProfile(data, peerArg) {
        const peerId = normalizePeerId(peerArg);
        const decoded = decodeBinaryIfNeeded(data);
        if (isMetadataEnvelope(decoded)) return;

        const name =
          decoded && typeof decoded === 'object'
            ? decoded.name || 'Guest'
            : typeof decoded === 'string'
              ? decoded
              : 'Guest';
        const isFirstTime = !store.peers.has(peerId);
        store.setPeer(peerId, name);
        renderUsers();
        if (isFirstTime) {
          addSystemMessage(`${name} joined the room`);
        }
      },

      onChat(data, peerArg, metaArg) {
        const peerId = normalizePeerId(metaArg ?? peerArg);
        const parsed = extractChatMessage(data, store.peers.get(peerId) || 'Guest');
        if (!parsed) return;

        const senderName = store.peers.get(peerId) || parsed.sender || 'Guest';
        const added = store.addMessage({
          id: parsed.id,
          sender: senderName,
          text: parsed.text,
          timestamp: parsed.timestamp,
          isMine: false,
        });
        if (added) renderMessages();
      },

      onHistory(historyList) {
        if (!Array.isArray(historyList)) return;
        let changed = false;
        historyList.forEach((item) => {
          const parsed = extractChatMessage(item, 'Guest');
          if (!parsed) return;
          const added = store.addMessage({
            id: parsed.id,
            sender: parsed.sender,
            text: parsed.text,
            timestamp: parsed.timestamp,
            isMine: false,
          });
          if (added) changed = true;
        });
        if (changed) renderMessages();
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setDebug(`Init failed: ${msg}`);
    addSystemMessage(`Network error: ${msg}`);
  }
})();

messageForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = messageInput.value.trim();
  if (!text) return;

  const msgObj = {
    id: crypto.randomUUID(),
    sender: store.myName,
    text,
    timestamp: Date.now(),
  };

  store.addMessage({ ...msgObj, isMine: true });
  net?.broadcastMessage(msgObj);
  renderMessages();
  messageInput.value = '';
});

usernameInput.addEventListener('change', () => {
  if (store.setMyName(usernameInput.value)) {
    renderUsers();
    net?.broadcastProfile({ name: store.myName });
  } else {
    usernameInput.value = store.myName;
  }
});

copyLinkBtn.addEventListener('click', () => {
  navigator.clipboard.writeText(window.location.href);
  const orig = copyLinkBtn.textContent;
  copyLinkBtn.textContent = 'Copied!';
  setTimeout(() => (copyLinkBtn.textContent = orig), 2000);
});