import { describe, expect, it, mock } from "bun:test";
import { NextRequest } from "next/server";

// proxy() calls supabase.auth.getUser(), which makes a real network call
// against Supabase Auth. Stub createServerClient so "no session" resolves
// instantly without touching the network.
mock.module("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  }),
}));

const { config, proxy } = await import("./proxy");

function postTo(pathname: string): NextRequest {
  return new NextRequest(`http://localhost${pathname}`, { method: "POST" });
}

describe("proxy — LINE webhook auth bypass", () => {
  it("lets POST /api/webhook/line reach the route without a Supabase session", async () => {
    const res = await proxy(postTo("/api/webhook/line"));
    expect(res.status).not.toBe(401);
  });

  it("still returns 401 for another protected API route without a session", async () => {
    const res = await proxy(postTo("/api/settlement"));
    expect(res.status).toBe(401);
  });

  it("does not exempt a webhook-like path that isn't the exact LINE webhook route", async () => {
    const res = await proxy(postTo("/api/webhook/other"));
    expect(res.status).toBe(401);
  });

  it("does not exempt a path that merely starts with the webhook prefix", async () => {
    const res = await proxy(postTo("/api/webhookzzz"));
    expect(res.status).toBe(401);
  });
});

describe("proxy — matcher", () => {
  // The matcher is one unnamed regex group, so it can be tested as a regex.
  // next/experimental/testing/server would do it officially, but importing it
  // breaks AsyncLocalStorage for every later file in the same Bun process.
  const pattern = new RegExp(`^${config.matcher[0]}$`);
  const runs = (path: string) => pattern.test(path);

  it("skips the self-authenticated machine routes, which carry no session", () => {
    expect(runs("/api/webhook/line")).toBe(false);
    expect(runs("/api/cron/finalize-pending-produce-sessions")).toBe(false);
    expect(runs("/api/cron/finalize-slip-batches")).toBe(false);
  });

  it("still guards every other route, including look-alike paths", () => {
    for (const url of [
      "/", "/login", "/settlement", "/api/settlement", "/api/webhook/other", "/api/webhook/line/other",
      "/api/webhook/line-admin", "/api/webhook/line.json", "/api/webhookzzz", "/api/cron", "/api/cronzzz",
      "/x/api/cron/y", "/x/api/webhook/line",
    ]) expect({ url, runs: runs(url) }).toEqual({ url, runs: true });
  });
});
