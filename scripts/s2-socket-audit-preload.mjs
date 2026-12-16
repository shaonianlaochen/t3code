// Audit-only preload: logs and blocks direct non-loopback Node sockets so the
// isolated verification script can fail on unproxied outbound traffic. This is
// not a production network isolation mechanism.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";

const logFile = process.env.S2_DIRECT_SOCKET_LOG;

const isLoopbackHost = (host) => {
  if (host === undefined || host === null || host === "") return true;
  const normalized = String(host).trim().toLowerCase();
  if (normalized === "localhost" || normalized === "::1" || normalized === "[::1]") {
    return true;
  }
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) return false;
  const octets = normalized.split(".").map(Number);
  return octets[0] === 127 && octets.every((octet) => octet >= 0 && octet <= 255);
};

const readTarget = (args) => {
  const first = args[0];
  // Node's net.connect/createConnection call socket.connect with normalized args:
  // [[options, callback, Symbol(normalizedArgs)]].
  if (Array.isArray(first)) return readTarget(first);
  if (first !== null && typeof first === "object") {
    return {
      host: first.host === undefined ? undefined : String(first.host),
      port: first.port,
    };
  }
  if (typeof first === "number" || typeof first === "string") {
    return {
      host: typeof args[1] === "string" ? args[1] : undefined,
      port: first,
    };
  }
  return {};
};

const origConnect = NodeNet.Socket.prototype.connect;
NodeNet.Socket.prototype.connect = function patchedConnect(...args) {
  if (!logFile) return origConnect.apply(this, args);
  const { host, port } = readTarget(args);
  if (host !== undefined && !isLoopbackHost(host)) {
    NodeFS.appendFileSync(logFile, JSON.stringify({ host, port }) + "\n");
    const err = new Error(`Blocked direct non-loopback socket to ${host}:${port}`);
    queueMicrotask(() => this.destroy(err));
    return this;
  }
  return origConnect.apply(this, args);
};
