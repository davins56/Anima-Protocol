// Paths the assistant and the workspace terminal must never read or write.

/** `.env`, `.env.local`, keys, certificates: the agent may not read or write these. */
export function isSecretPath(path = "") {
  // Canonicalize first so " .env " or "foo\\.env" cannot slip past.
  const parts = String(path).trim().replace(/\\/g, "/").split("/").map((p) => p.trim().toLowerCase());
  const name = parts.pop() || "";
  // Everything inside a secret-bearing directory is secret too: secrets/config.json, .ssh/config
  if (parts.some((d) => /^(secrets?|credentials?|\.ssh|\.aws|\.gnupg)$/.test(d))) return true;
  return (
    // names that say they hold a secret: api_token.txt, db-password.yml, secrets.json
    /(^|[._-])(secrets?|tokens?|passwords?|passwd|credentials?|api[_-]?keys?|apikey)([._-]|$)/.test(name) ||
    name === ".env" ||
    name.startsWith(".env.") ||
    /\.(pem|key|p12|pfx)$/.test(name) ||
    /^id_[a-z0-9_]+$/.test(name) ||
    name === ".npmrc" ||
    name === ".netrc"
  );
}

