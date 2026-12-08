import { beforeEach, describe, expect, it, vi } from "vitest";

const getUploadedImage = vi.fn();
vi.mock("../src/lib/imageUploads", async (orig) => ({
  ...(await orig<typeof import("../src/lib/imageUploads")>()),
  getUploadedImage: (...a: unknown[]) => getUploadedImage(...a),
}));

import { describePhotosWithVision } from "../src/lib/sharedPhotoVision";

const photos = [{ url: "/api/storage/objects/uploads/abc" }];
const stored = (over = {}) => ({
  id: "abc", userId: "u1", contentType: "image/jpeg", dataBase64: "QUJD", byteSize: 3, ...over,
});

describe("describePhotosWithVision", () => {
  beforeEach(() => getUploadedImage.mockReset());

  it("sends the image to the vision model as an image_url and returns the description", async () => {
    getUploadedImage.mockResolvedValue(stored());
    const run = vi.fn().mockResolvedValue({ response: "A red door." });
    const out = await describePhotosWithVision({ userId: "u1", photos, binding: { run }, env: {} });
    expect(out).toBe("A red door.");
    const [model, opts] = run.mock.calls[0];
    expect(model).toMatch(/^@cf\//);
    const user = (opts as any).messages[1].content;
    expect(user.some((p: any) => p.type === "image_url" && p.image_url.url === "data:image/jpeg;base64,QUJD")).toBe(true);
  });

  it("skips someone else's upload, no binding, off switch, and errors", async () => {
    const run = vi.fn().mockResolvedValue({ response: "x" });
    getUploadedImage.mockResolvedValue(stored({ userId: "other" }));
    expect(await describePhotosWithVision({ userId: "u1", photos, binding: { run }, env: {} })).toBeNull();
    expect(run).not.toHaveBeenCalled();
    getUploadedImage.mockResolvedValue(stored());
    expect(await describePhotosWithVision({ userId: "u1", photos, env: {} })).toBeNull();
    expect(await describePhotosWithVision({ userId: "u1", photos, binding: { run }, env: { ANIMA_CHAT_VISION: "off" } })).toBeNull();
    const bad = vi.fn().mockRejectedValue(new Error("boom"));
    expect(await describePhotosWithVision({ userId: "u1", photos, binding: { run: bad }, env: {} })).toBeNull();
  });

  it("falls back when a read rejects, a photo is unsupported/oversized, or any photo is unusable", async () => {
    const run = vi.fn().mockResolvedValue({ response: "x" });
    const call = (p = photos) => describePhotosWithVision({ userId: "u1", photos: p, binding: { run }, env: {} });
    getUploadedImage.mockRejectedValue(new Error("db down"));
    expect(await call()).toBeNull();
    getUploadedImage.mockResolvedValue(stored({ contentType: "image/heic" }));
    expect(await call()).toBeNull();
    getUploadedImage.mockResolvedValue(stored({ byteSize: 5 * 1024 * 1024 }));
    expect(await call()).toBeNull();
    getUploadedImage.mockReset();
    getUploadedImage.mockResolvedValueOnce(stored()).mockResolvedValueOnce(null);
    expect(await call([{ url: "/objects/uploads/a" }, { url: "/objects/uploads/b" }])).toBeNull();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not call the model after the deadline passed during a slow read", async () => {
    const run = vi.fn().mockResolvedValue({ response: "x" });
    getUploadedImage.mockImplementation(() => new Promise((r) => setTimeout(() => r(stored()), 60)));
    const out = await describePhotosWithVision({ userId: "u1", photos, binding: { run }, env: {}, timeoutMs: 20 });
    expect(out).toBeNull();
    await new Promise((r) => setTimeout(r, 120));
    expect(run).not.toHaveBeenCalled();
  });

  it("ignores a model value with nothing after the provider prefix", async () => {
    const { chatVisionModel, DEFAULT_CHAT_VISION_MODEL } = await import("../src/lib/sharedPhotoVision");
    expect(chatVisionModel({ ANIMA_CHAT_VISION_MODEL: "@cf/" })).toBe(DEFAULT_CHAT_VISION_MODEL);
  });
});
