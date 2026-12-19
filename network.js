const PEERJS_CDN_CANDIDATES = [
  'https://esm.sh/peerjs@1.5.5?bundle',
  'https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js',
  'https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js',
];

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const MAX_SEEN_IDS = 2000;
const FAILOVER_MAX_ATTEMPTS = 5;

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

function makeEnvelopeId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `env-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
          logDebug(handlers, 'Loaded PeerJS via ESM');
          return PeerCtor;
        }
        throw new Error('Peer constructor missing in ESM module');
      }

      const PeerCtor = await loadScript(url);
      if (typeof PeerCtor === 'function') {
        logDebug(handlers, 'Loaded PeerJS script');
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
  const options = {
    config: { iceServers: ICE_SERVERS },
  };
  return desiredId ? new PeerCtor(desiredId, options) : new PeerCtor(options);
}

export async function initNetwork(roomId, handlers = {}) {
  const PeerCtor = await loadPeerConstructor(handlers);
  const hostId = getDailyHostId(roomId);

  const peers = new Map(); // logical peerId -> DataConnection
  const peerAliases = new Map(); // conn.peer -> logical peerId
  const knownRoster = new Set(); // active clientIds seen in room
  const seenIds = new Set();
  const seenQueue = [];

  let role = 'connecting'; // 'host' | 'guest' | 'failover'
  let selfPeer = null;
  let hostConnRef = null;
  let destroyed = false;
  let failoverInFlight = null;
  let epoch = 0;

  const clientId = `peer-${makeEnvelopeId().slice(0, 8)}`;
  knownRoster.add(clientId);

  const markSeen = (id) => {
    if (!id) return false;
    if (seenIds.has(id)) return true;
    seenIds.add(id);
    seenQueue.push(id);
    if (seenQueue.length > MAX_SEEN_IDS) {
      const oldest = seenQueue.shift();
      if (oldest) seenIds.delete(oldest);
    }
    return false;
  };

  const broadcastRoster = () => {
    if (role !== 'host') return;
    const members = Array.from(knownRoster);
    const envelope = {
      kind: 'roster',
      envId: makeEnvelopeId(),
      originId: clientId,
      members,
    };
    for (const conn of peers.values()) {
      if (conn?.open) {
        try {
          conn.send(envelope);
        } catch {
          // ignore transient send errors
        }
      }
    }
  };

  const relayEnvelope = (envelope, sourceConn) => {
    if (role !== 'host') return;
    if (envelope.kind === 'history' || envelope.kind === 'roster') return;

    for (const [peerKey, conn] of peers.entries()) {
      if (!conn || !conn.open) continue;
      if (sourceConn && conn === sourceConn) continue;
      if (envelope.originId && peerKey === envelope.originId) continue;
      try {
        conn.send(envelope);
      } catch {
        // ignore transient send errors during mobile handoffs
      }
    }
  };

  const safeDestroyPeer = (instance) => {
    if (!instance) return;
    try {
      instance.removeAllListeners?.();
    } catch {
      // ignore
    }
    try {
      if (!instance.destroyed) {
        instance.destroy();
      }
    } catch {
      // ignore cleanup errors
    }
  };

  const registerConnection = (conn, logicalPeerId, currentEpoch, isHostLink = false) => {
    const remoteId = logicalPeerId || conn.peer;
    if (!remoteId) return;

    peers.set(remoteId, conn);
    peerAliases.set(conn.peer, remoteId);
    if (isHostLink) {
      hostConnRef = conn;
    }

    const handleOpen = () => {
      if (destroyed || currentEpoch !== epoch) return;
      logDebug(handlers, `Channel open: ${remoteId} (${role})`);
      handlers.onPeerJoin?.(remoteId);
      if (role === 'host') {
        broadcastRoster();
      }
    };

    if (conn.open) {
      handleOpen();
    } else {
      conn.once('open', handleOpen);
    }

    conn.on('data', (raw) => {
      if (destroyed || currentEpoch !== epoch || !raw || typeof raw !== 'object') return;

      const envelopeId = typeof raw.envId === 'string' ? raw.envId : null;
      if (envelopeId && markSeen(envelopeId)) {
        return;
      }

      const senderId =
        (typeof raw.originId === 'string' && raw.originId) ||
        peerAliases.get(conn.peer) ||
        conn.peer;

      if (raw.kind === 'hello' && typeof raw.clientId === 'string') {
        peers.delete(remoteId);
        peers.set(raw.clientId, conn);
        peerAliases.set(conn.peer, raw.clientId);
        knownRoster.add(raw.clientId);
        handlers.onPeerJoin?.(raw.clientId);
        if (role === 'host') {
          broadcastRoster();
        }
        return;
      }

      if (raw.kind === 'roster' && Array.isArray(raw.members)) {
        knownRoster.clear();
        knownRoster.add(clientId);
        for (const member of raw.members) {
          if (typeof member === 'string' && member) {
            knownRoster.add(member);
          }
        }
        return;
      }

      if (raw.kind === 'chat') {
        handlers.onChat?.(raw.payload, senderId);
        relayEnvelope(raw, conn);
      } else if (raw.kind === 'profile') {
        handlers.onProfile?.(raw.payload, senderId);
        relayEnvelope(raw, conn);
      } else if (raw.kind === 'history') {
        handlers.onHistory?.(raw.payload, senderId);
      }
    });

    const handleClose = () => {
      if (destroyed || currentEpoch !== epoch) return;
      const knownId = peerAliases.get(conn.peer) || remoteId;
      if (peers.get(knownId) === conn) {
        peers.delete(knownId);
      }
      peerAliases.delete(conn.peer);
      knownRoster.delete(knownId);

      const wasHost = isHostLink || hostConnRef === conn || knownId === hostId;
      if (hostConnRef === conn) {
        hostConnRef = null;
      }

      logDebug(handlers, `Peer left: ${knownId}`);
      handlers.onPeerLeave?.(knownId);

      if (wasHost && role === 'guest') {
        scheduleHostFailover('host-closed');
      }
    };

    conn.on('close', handleClose);
    conn.on('error', (err) => {
      console.warn('[P2P-DEBUG] Connection error:', conn.peer, err);
      if (!destroyed && currentEpoch === epoch && (isHostLink || hostConnRef === conn)) {
        scheduleHostFailover('host-error');
      }
    });
  };

  const tryClaimHost = (currentEpoch) =>
    new Promise((resolve) => {
      if (destroyed || currentEpoch !== epoch) {
        resolve(false);
        return;
      }

      const candidatePeer = createPeerInstance(PeerCtor, hostId);
      let settled = false;

      const finish = (ok, instance) => {
        if (settled) return;
        settled = true;
        if (!ok) {
          safeDestroyPeer(instance);
          resolve(false);
          return;
        }
        selfPeer = instance;
        role = 'host';
        hostConnRef = null;
        logDebug(handlers, `PeerJS host ready (${hostId})`);
        broadcastRoster();
        resolve(true);
      };

      candidatePeer.on('open', () => {
        if (destroyed || currentEpoch !== epoch) {
          finish(false, candidatePeer);
          return;
        }
        finish(true, candidatePeer);
      });

      candidatePeer.on('connection', (conn) => {
        if (destroyed || currentEpoch !== epoch) return;
        registerConnection(conn, conn.peer, currentEpoch, false);
      });

      candidatePeer.on('disconnected', () => {
        if (!destroyed && currentEpoch === epoch && role === 'host') {
          logDebug(handlers, 'Signaling disconnected (host), retrying...');
          try {
            candidatePeer.reconnect();
          } catch {
            // ignore reconnect errors
          }
        }
      });

      candidatePeer.on('error', (err) => {
        const type = err?.type || '';
        if (!settled) {
          if (type === 'unavailable-id') {
            finish(false, candidatePeer);
          } else {
            finish(false, candidatePeer);
          }
        } else {
          const msg = err?.message || type || String(err);
          logDebug(handlers, `PeerJS host error: ${msg}`);
        }
      });
    });

  const connectAsGuest = (currentEpoch) =>
    new Promise((resolve, reject) => {
      if (destroyed || currentEpoch !== epoch) {
        reject(new Error('Network epoch superseded'));
        return;
      }

      const guestPeer = createPeerInstance(PeerCtor, null);
      selfPeer = guestPeer;
      role = 'guest';
      let done = false;

      guestPeer.on('open', (id) => {
        if (done || destroyed || currentEpoch !== epoch) return;
        done = true;
        logDebug(handlers, `PeerJS guest ready (${id})`);
        const hostConn = guestPeer.connect(hostId, { reliable: true });
        registerConnection(hostConn, hostId, currentEpoch, true);
        hostConn.once('open', () => {
          if (destroyed || currentEpoch !== epoch) return;
          hostConn.send({
            kind: 'hello',
            envId: makeEnvelopeId(),
            originId: clientId,
            clientId,
          });
        });
        resolve();
      });

      guestPeer.on('connection', (conn) => {
        if (destroyed || currentEpoch !== epoch) return;
        registerConnection(conn, conn.peer, currentEpoch, false);
      });

      guestPeer.on('disconnected', () => {
        if (!destroyed && currentEpoch === epoch) {
          logDebug(handlers, 'Signaling disconnected (guest), retrying...');
          try {
            guestPeer.reconnect();
          } catch {
            // ignore reconnect errors
          }
        }
      });

      guestPeer.on('error', (err) => {
        if (!done) {
          done = true;
          reject(err instanceof Error ? err : new Error(err?.message || String(err)));
        } else {
          const msg = err?.message || err?.type || String(err);
          logDebug(handlers, `PeerJS guest error: ${msg}`);
        }
      });
    });

  function scheduleHostFailover(reason) {
    if (destroyed || role === 'host') return;
    if (failoverInFlight) return;

    failoverInFlight = (async () => {
      role = 'failover';
      const nextEpoch = ++epoch;

      const sortedRoster = Array.from(knownRoster).sort();
      const myRank = Math.max(0, sortedRoster.indexOf(clientId));
      const jitterMs = 150 + Math.floor(Math.random() * 250);
      const electionDelayMs = Math.min(1800, myRank * 220) + jitterMs;

      logDebug(handlers, `Host lost (${reason}), failover in ${electionDelayMs}ms`);
      await sleep(electionDelayMs);

      if (destroyed || nextEpoch !== epoch) return;

      safeDestroyPeer(selfPeer);
      selfPeer = null;
      hostConnRef = null;
      peers.clear();
      peerAliases.clear();

      for (let attempt = 1; attempt <= FAILOVER_MAX_ATTEMPTS; attempt += 1) {
        if (destroyed || nextEpoch !== epoch) return;

        logDebug(handlers, `Failover claim attempt ${attempt}/${FAILOVER_MAX_ATTEMPTS}`);
        const promoted = await tryClaimHost(nextEpoch);
        if (promoted) {
          logDebug(handlers, 'Promoted to room host');
          handlers.onHostPromoted?.(hostId);
          return;
        }

        try {
          await connectAsGuest(nextEpoch);
          return;
        } catch {
          await sleep(350 * attempt);
        }
      }

      logDebug(handlers, 'Failover exhausted; waiting for foreground retry');
    })().finally(() => {
      failoverInFlight = null;
    });
  }

  // Initial bootstrap: try daily host ID first, otherwise join as guest.
  const initialEpoch = ++epoch;
  const becameInitialHost = await tryClaimHost(initialEpoch);
  if (!becameInitialHost) {
    await connectAsGuest(initialEpoch);
  }

  const sendEnvelope = (kind, payload, targetPeerId) => {
    const envelope = {
      kind,
      envId: makeEnvelopeId(),
      originId: clientId,
      payload,
    };
    markSeen(envelope.envId);

    if (targetPeerId) {
      const targetConn = peers.get(targetPeerId);
      if (targetConn && targetConn.open) {
        targetConn.send(envelope);
        return;
      }
    }

    if (role === 'guest' && hostConnRef && hostConnRef.open) {
      hostConnRef.send(envelope);
      return;
    }

    for (const conn of peers.values()) {
      if (conn.open) {
        try {
          conn.send(envelope);
        } catch {
          // ignore transient send errors
        }
      }
    }
  };

  const handleVisibilityChange = () => {
    if (destroyed) return;
    if (document.visibilityState === 'visible') {
      if (selfPeer && !selfPeer.destroyed && selfPeer.disconnected) {
        logDebug(handlers, 'Foregrounded: reconnecting signaling');
        try {
          selfPeer.reconnect();
        } catch {
          // ignore reconnect errors
        }
      }

      if (role === 'guest' && (!hostConnRef || !hostConnRef.open)) {
        scheduleHostFailover('foreground-check');
      }
    }
  };

  const cleanup = () => {
    destroyed = true;
    epoch += 1;
    document.removeEventListener('visibilitychange', handleVisibilityChange);
    safeDestroyPeer(selfPeer);
    selfPeer = null;
    hostConnRef = null;
    peers.clear();
    peerAliases.clear();
  };

  document.addEventListener('visibilitychange', handleVisibilityChange);
  window.addEventListener('pagehide', cleanup, { once: true });
  window.addEventListener('beforeunload', cleanup, { once: true });

  return {
    broadcastMessage: (msg) => sendEnvelope('chat', msg),
    sendProfileTo: (profile, peerId) => sendEnvelope('profile', profile, peerId),
    broadcastProfile: (profile) => sendEnvelope('profile', profile),
    sendHistoryTo: (historyList, peerId) => sendEnvelope('history', historyList, peerId),
  };
}
