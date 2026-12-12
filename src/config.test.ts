import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "./config.js";

describe("loadConfig", () => {
  it("defaults to stdio and the imsg command", () => {
    const config = loadConfig([], {});
    assert.equal(config.transport, "stdio");
    assert.equal(config.imsgPath, "imsg");
    assert.equal(config.host, "127.0.0.1");
    assert.equal(config.port, 3333);
    assert.equal(config.token, undefined);
  });

  it("selects http from --http and requires a token", () => {
    assert.throws(() => loadConfig(["--http"], {}), /IMESSAGE_MCP_TOKEN/);
    const config = loadConfig(["--http"], { IMESSAGE_MCP_TOKEN: "secret" });
    assert.equal(config.transport, "http");
    assert.equal(config.token, "secret");
  });

  it("refuses a public bind unless remote access is explicitly enabled", () => {
    assert.throws(
      () => loadConfig(["--http"], { IMESSAGE_MCP_TOKEN: "secret", IMESSAGE_MCP_HOST: "0.0.0.0" }),
      /SSH tunnel/,
    );
    const config = loadConfig(["--http"], {
      IMESSAGE_MCP_TOKEN: "secret",
      IMESSAGE_MCP_HOST: "0.0.0.0",
      IMESSAGE_MCP_ALLOW_REMOTE: "1",
    });
    assert.equal(config.host, "0.0.0.0");
    assert.equal(config.allowRemote, true);
  });

  it("rejects a bad port", () => {
    assert.throws(() => loadConfig([], { IMESSAGE_MCP_PORT: "nope" }), /IMESSAGE_MCP_PORT/);
  });
});
