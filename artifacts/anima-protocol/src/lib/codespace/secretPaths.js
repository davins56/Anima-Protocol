// Paths the assistant and the workspace terminal must never read or write.

/** `.env`, `.env.local`, keys, certificates: the agent may not read or write these. */
export function isSecretPath(path = "") {
  const name = String(path).split("/").pop().toLowerCase();
  return (
    name === ".env" ||
    name.startsWith(".env.") ||
    /\.(pem|key|p12|pfx)$/.test(name) ||
    /^id_[a-z0-9_]+$/.test(name) ||
    name === ".npmrc" ||
    name === "credentials.json"
  );
}

