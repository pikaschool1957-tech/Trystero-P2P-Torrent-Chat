const ADJECTIVES = ['Swift', 'Curious', 'Clever', 'Silent', 'Brave', 'Creative', 'Agile', 'Calm'];
const NOUNS = ['Fox', 'Eagle', 'Dolphin', 'Owl', 'Wolf', 'Tiger', 'Falcon', 'Whale'];

function generateRandomName() {
  const adj = ADJECTIVES[Math.floor(Math.random() * ADJECTIVES.length)];
  const noun = NOUNS[Math.floor(Math.random() * NOUNS.length)];
  return `${adj} ${noun}`;
}

export const store = {
  myName: localStorage.getItem('p2p_username') || generateRandomName(),
  peers: new Map(), // peerId -> name
  messages: [], // { id, sender, text, timestamp, isMine, isSystem }
  messageIds: new Set(),

  init() {
    localStorage.setItem('p2p_username', this.myName);
  },

  setMyName(newName) {
    const clean = newName.trim();
    if (!clean) return false;
    this.myName = clean;
    localStorage.setItem('p2p_username', clean);
    return true;
  },

  setPeer(peerId, name) {
    this.peers.set(peerId, name);
  },

  removePeer(peerId) {
    const name = this.peers.get(peerId);
    this.peers.delete(peerId);
    return name;
  },

  addMessage(msg) {
    if (msg.id && this.messageIds.has(msg.id)) return false;
    if (msg.id) this.messageIds.add(msg.id);

    this.messages.push(msg);
    this.messages.sort((a, b) => a.timestamp - b.timestamp);

    if (this.messages.length > 50) {
      this.messages.shift();
    }
    return true;
  },

  getRecentHistory() {
    return this.messages.filter((m) => !m.isSystem).slice(-20);
  }
};