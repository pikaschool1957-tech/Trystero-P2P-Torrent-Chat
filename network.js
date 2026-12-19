const PEERJS_CDN_CANDIDATES = [
  'https://esm.sh/peerjs@1.5.5?bundle',
  'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
  'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js',
];

function logDebug(handlers, msg, extra) {
  if (extra !== undefined) {
    console.info('[P2P-DEBUG]', msg, extra);
  } else {
    console.info('[P2P-DEBUG]', msg);
  }
  handlers?.onDebug?.(msg);
}

function slugRoomId(roomId) {
  const cleaned = String(roomId || 'general')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'general';
}

function getDailyHostId(roomId) {
  const day = new Date().toISOString().slice(0, 10);
  return `p2p-chat-${slugRoomId(roomId)}-${day}`;
}

function loadScript(url) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-peerjs-src="${url}"]`);
    if (existing) {
      if (window.Peer) {
        resolve(window.Peer);
        return;
      }
      existing.addEventListener('load', () => resolve(window.Peer), { once: true });
      existing.addEventListener('error', () => reject(new Error('Script load error')), {
        once: true,
      });
      return;
    }

    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.dataset.peerjsSrc = url;
    script.onload = () => {
      if (window.Peer) {
        resolve(window.Peer);
      } else {
        reject(new Error('window.Peer missing after script load'));
      }
    };
    script.onerror = () => reject(new Error('Failed to fetch PeerJS script'));
    document.head.appendChild(script);
  });
}

async function loadPeerConstructor(handlers) {
  if (typeof window.Peer === 'function') {
    return window.Peer;
  }

  const errors = [];
  for (const url of PEERJS_CDN_CANDIDATES) {
    try {
      logDebug(handlers, `Loading PeerJS: ${url}`);
      if (url.includes('esm.sh')) {
        const mod = await import(/* @vite-ignore */ url);
        const PeerCtor = mod.Peer ?? mod.default?.Peer ?? mod.default ?? window.Peer;
        if (typeof PeerCtor === 'function') {
          logDebug(handlers, `Loaded PeerJS via ESM`);
          return PeerCtor;
        }
        throw new Error('Peer constructor missing in ESM module');
      }

      const PeerCtor = await loadScript(url);
      if (typeof PeerCtor === 'function') {
        logDebug(handlers, `Loaded PeerJS script`);
        return PeerCtor;
      }
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err);
      errors.push(`${url}: ${text}`);
      logDebug(handlers, `PeerJS CDN failed: ${text}`, err);
    }
  }

  throw new Error(`All PeerJS CDNs failed:\n${errors.join('\n')}`);
}

function createPeerInstance(PeerCtor, desiredId) {
  return desiredId ? new PeerCtor(desiredId) : new PeerCtor();
}

export async function initNetwork(roomId, handlers = {}) {
  const PeerCtor = await loadPeerConstructor(handlers);
  const hostId = getDailyHostId(roomId);

  const peers = new Map(); // peerId -> DataConnection
  const peerAliases = new Map(); // connection.peer -> logical peerId
  let role = 'connecting';
  let selfPeer = null;

  const registerConnection = (conn, logicalPeerId) => {
    const remoteId = logicalPeerId || conn.peer;
    if (!remoteId) return;

    peers.set(remoteId, conn);
    peerAliases.set(conn.peer, remoteId);

    const handleOpen = () => {
      logDebug(handlers, `Channel open: ${remoteId}`);
      handlers.onPeerJoin?.(remoteId);
    };

    if (conn.open) {
      handleOpen();
    } else {
      conn.once('open', handleOpen);
    }

    conn.on('data', (raw) => {
      if (!raw || typeof raw !== 'object') return;
      const senderId = peerAliases.get(conn.peer) || conn.peer;

      if (raw.kind === 'hello' && typeof raw.clientId === 'string') {
        peers.delete(remoteId);
        peers.set(raw.clientId, conn);
        peerAliases.set(conn.peer, raw.clientId);
        handlers.onPeerJoin?.(raw.clientId);
        return;
      }

      if (raw.kind === 'chat') {
        handlers.onChat?.(raw.payload, senderId);
      } else if (raw.kind === 'profile') {
        handlers.onProfile?.(raw.payload, senderId);
      } else if (raw.kind === 'history') {
        handlers.onHistory?.(raw.payload, senderId);
      }
    });

    const handleClose = () => {
      const knownId = peerAliases.get(conn.peer) || remoteId;
      peers.delete(knownId);
      peerAliases.delete(conn.peer);
      logDebug(handlers, `Peer left: ${knownId}`);
      handlers.onPeerLeave?.(knownId);
    };

    conn.on('close', handleClose);
    conn.on('error', (err) => {
      console.warn('[P2P-DEBUG] Connection error:', conn.peer, err);
    });
  };

  const clientId = `peer-${crypto.randomUUID().slice(0, 8)}`;

  await new Promise((resolve, reject) => {
    let settled = false;
    let peer = createPeerInstance(PeerCtor, hostId);
    selfPeer = peer;
    role = 'host';

    const attachHandlers = (instance, isHostAttempt) => {
      instance.on('open', (id) => {
        if (settled) return;
        settled = true;
        role = isHostAttempt ? 'host' : 'guest';
        logDebug(handlers, `PeerJS ${role} ready (${id})`);
        resolve();
      });

      instance.on('connection', (conn) => {
        registerConnection(conn, conn.peer);
      });

      instance.on('disconnected', () => {
        logDebug(handlers, `PeerJS signaling disconnected (${role})`);
      });

      instance.on('error', (err) => {
        const type = err?.type || '';
        if (isHostAttempt && type === 'unavailable-id' && !settled) {
          logDebug(handlers, `Host ID taken, joining as guest`);
          try {
            instance.destroy();
          } catch {
            // ignore cleanup errors
          }

          const guestPeer = createPeerInstance(PeerCtor, null);
          selfPeer = guestPeer;
          attachHandlers(guestPeer, false);

          guestPeer.once('open', () => {
            const hostConn = guestPeer.connect(hostId, { reliable: true });
            registerConnection(hostConn, hostId);
            hostConn.once('open', () => {
              hostConn.send({ kind: 'hello', clientId });
            });
          });
          return;
        }

        if (!settled) {
          settled = true;
          reject(err instanceof Error ? err : new Error(err?.message || String(err)));
        } else {
          const msg = err?.message || type || String(err);
          logDebug(handlers, `PeerJS error: ${msg}`);
        }
      });
    };

    attachHandlers(peer, true);
  });

  const sendEnvelope = (envelope, targetPeerId) => {
    if (targetPeerId) {
      const targetConn = peers.get(targetPeerId);
      if (targetConn && targetConn.open) {
        targetConn.send(envelope);
        return;
      }
    }

    for (const conn of peers.values()) {
      if (conn.open) {
        conn.send(envelope);
      }
    }
  };

  window.addEventListener('beforeunload', () => {
    try {
      selfPeer?.destroy();
    } catch {
      // ignore unload errors
    }
  });

  return {
    broadcastMessage: (msg) => sendEnvelope({ kind: 'chat', payload: msg }),
    sendProfileTo: (profile, peerId) => sendEnvelope({ kind: 'profile', payload: profile }, peerId),
    broadcastProfile: (profile) => sendEnvelope({ kind: 'profile', payload: profile }),
    sendHistoryTo: (historyList, peerId) =>
      sendEnvelope({ kind: 'history', payload: historyList }, peerId),
  };
}