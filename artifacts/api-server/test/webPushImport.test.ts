import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("character notification push transport", () => {
  it("proactiveMessages sends through the WebCrypto sender, not web-push", () => {
    const src = readFileSync(new URL("../src/lib/proactiveMessages.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/from\s+"web-push"/);
    expect(src).toMatch(/import\s*\{[^}]*sendWebPush[^}]*\}\s*from\s+"\.\/webPush"/);
  });

  it("the Worker cron sends character notifications", () => {
    const src = readFileSync(new URL("../src/worker.ts", import.meta.url), "utf8");
    expect(src).toMatch(/runProactiveMessageBatch/);
  });
});
