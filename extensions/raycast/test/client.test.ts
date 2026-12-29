import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BsideClient, BsideError, normalizeServerUrl, type SessionStorage } from "../src/api/client.ts";

function memoryStorage(): SessionStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async getItem(key: string) {
      return map.get(key);
    },
    async setItem(key: string, value: string) {
      map.set(key, value);
    },
    async removeItem(key: string) {
      map.delete(key);
    },
  };
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("normalizeServerUrl", () => {
  it("strips trailing slashes and validates protocol", () => {
    assert.equal(normalizeServerUrl("http://127.0.0.1:8787///"), "http://127.0.0.1:8787");
    assert.equal(normalizeServerUrl("  https://bside.tailnet.ts.net/ "), "https://bside.tailnet.ts.net");
  });

  it("rejects empty or non-http URLs", () => {
    assert.throws(() => normalizeServerUrl(""), (err: unknown) => err instanceof BsideError && err.code === "invalid_url");
    assert.throws(
      () => normalizeServerUrl("ftp://127.0.0.1:8787"),
      (err: unknown) => err instanceof BsideError && err.code === "invalid_url",
    );
    assert.throws(
      () => normalizeServerUrl("not a url"),
      (err: unknown) => err instanceof BsideError && err.code === "invalid_url",
    );
  });
});

describe("BsideClient", () => {
  it("sends Bearer token when apiToken is configured", async () => {
    let capturedAuth: string | null = null;
    let capturedUrl = "";

    const client = new BsideClient({
      serverUrl: "http://127.0.0.1:8787/",
      apiToken: "bside_secret_123",
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        const headers = new Headers(init?.headers);
        capturedAuth = headers.get("authorization");
        return jsonResponse({ connected: true, is_playing: true, devices: [], queue_next: [] });
      },
    });

    const state = await client.getPlayerState();
    assert.equal(capturedUrl, "http://127.0.0.1:8787/api/player");
    assert.equal(capturedAuth, "Bearer bside_secret_123");
    assert.equal(state.connected, true);
  });

  it("unlocks dashboard password on 401 password_required, caches cookie, and retries", async () => {
    const storage = memoryStorage();
    const calls: Array<{ url: string; cookie: string | null }> = [];

    const client = new BsideClient({
      serverUrl: "http://127.0.0.1:8787",
      dashboardPassword: "correct-horse-battery",
      sessionStorage: storage,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        const cookie = headers.get("cookie");
        calls.push({ url, cookie });

        if (url.endsWith("/api/password/unlock")) {
          return new Response(null, {
            status: 204,
            headers: { "Set-Cookie": "bside_session=999999.abcdef; Path=/; HttpOnly; SameSite=Strict" },
          });
        }

        if (cookie === "bside_session=999999.abcdef") {
          return jsonResponse({ ok: true, device_id: "dev-1", action: "paused", player: {} });
        }

        return jsonResponse({ error: "Enter the password", code: "password_required" }, 401);
      },
    });

    const res = await client.togglePlayPause();
    assert.equal(res.ok, true);
    assert.equal(res.action, "paused");
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, "http://127.0.0.1:8787/api/player/toggle");
    assert.equal(calls[1].url, "http://127.0.0.1:8787/api/password/unlock");
    assert.equal(calls[2].cookie, "bside_session=999999.abcdef");
    assert.equal(storage.map.get("bside:session-cookie:http://127.0.0.1:8787"), "bside_session=999999.abcdef");

    // Second request should reuse cached cookie directly without unlocking again.
    await client.togglePlayPause();
    assert.equal(calls.length, 4);
    assert.equal(calls[3].cookie, "bside_session=999999.abcdef");
  });

  it("reports clear error on wrong dashboard password", async () => {
    const client = new BsideClient({
      serverUrl: "http://127.0.0.1:8787",
      dashboardPassword: "wrong",
      fetchImpl: async (input) => {
        if (String(input).endsWith("/api/password/unlock")) {
          return jsonResponse({ error: "Wrong password", code: "wrong_password" }, 403);
        }
        return jsonResponse({ error: "Enter the password", code: "password_required" }, 401);
      },
    });

    await assert.rejects(
      () => client.getPlayerState(),
      (err: unknown) => err instanceof BsideError && err.code === "invalid_credentials" && err.status === 403,
    );
  });

  it("reports unreachable error when fetch fails", async () => {
    const client = new BsideClient({
      serverUrl: "http://127.0.0.1:8787",
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });

    await assert.rejects(
      () => client.getPlayerState(),
      (err: unknown) =>
        err instanceof BsideError &&
        err.code === "unreachable" &&
        err.message.includes("http://127.0.0.1:8787"),
    );
  });

  it("clamps volume between 0 and 100", async () => {
    let sentBody: unknown;
    const client = new BsideClient({
      serverUrl: "http://127.0.0.1:8787",
      fetchImpl: async (_input, init) => {
        sentBody = JSON.parse(String(init?.body));
        return jsonResponse({ ok: true, device_id: "d1", volume_percent: 100, player: {} });
      },
    });

    await client.setVolume(145);
    assert.deepEqual(sentBody, { volume_percent: 100 });
  });
});
