import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { desktopPortFrom, resolveServerUrl } from "../src/api/discover.ts";

describe("desktopPortFrom", () => {
  it("reads the loopback port the desktop app listens on", () => {
    assert.equal(desktopPortFrom("p35490\nf13\nn127.0.0.1:51470\n"), 51470);
  });

  it("ignores sockets that are open to the network", () => {
    assert.equal(desktopPortFrom("p1\nf9\nn*:7000\nn192.168.1.5:8787\n"), null);
  });

  it("finds nothing when the app is not running", () => {
    assert.equal(desktopPortFrom(""), null);
  });
});

describe("resolveServerUrl", () => {
  const appRuns = () => 51470;

  it("uses the running desktop app when no address is set", () => {
    assert.equal(resolveServerUrl(undefined, appRuns), "http://127.0.0.1:51470");
    assert.equal(resolveServerUrl("  ", appRuns), "http://127.0.0.1:51470");
  });

  it("treats the default that earlier versions filled in as not set", () => {
    assert.equal(resolveServerUrl("http://127.0.0.1:8787/", appRuns), "http://127.0.0.1:51470");
  });

  it("falls back to the default port of bside ui when the app is not running", () => {
    assert.equal(
      resolveServerUrl(undefined, () => null),
      "http://127.0.0.1:8787",
    );
  });

  it("keeps an address the person typed, without looking for the app", () => {
    let looked = false;
    const url = resolveServerUrl("https://bside.tailnet.ts.net/", () => {
      looked = true;
      return 51470;
    });
    assert.equal(url, "https://bside.tailnet.ts.net");
    assert.equal(looked, false);
  });
});
