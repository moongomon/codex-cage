import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createProfileAuthCheck, buildAccountIdentity, fetchCodexProfile, profileInitials } from "../profile-service.js";

const temporaryDirectories: string[] = [];
afterEach(() => {
  while (temporaryDirectories.length) rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
});

describe("Codex account profile", () => {
  test("uses the same authenticated profile endpoint as Codex Desktop without exposing tokens", async () => {
    const directory = mkdtempSync(join(tmpdir(), "codex-webui-profile-"));
    temporaryDirectories.push(directory);
    const authPath = join(directory, "auth.json");
    writeFileSync(authPath, JSON.stringify({
      tokens: {
        access_token: "test-access-token".repeat(100),
        account_id: "account-123",
        refresh_token: "must-not-leak",
      },
    }));

    let request: Request | undefined;
    let redirect: RequestRedirect | undefined;
    const profile = await fetchCodexProfile({
      authPath,
      fetchImpl: async (input, init) => {
        request = new Request(input, init);
        redirect = init?.redirect;
        return Response.json({
          profile: {
            username: "zimu",
            display_name: "Zimu Yang",
            profile_picture_url: "https://cdn.auth0.com/avatars/test.png",
          },
          stats: {},
          metadata: {},
        });
      },
    });

    expect(request?.url).toBe("https://chatgpt.com/backend-api/wham/profiles/me");
    expect(request?.headers.get("authorization")).toBe("Bearer " + "test-access-token".repeat(100));
    expect(request?.headers.get("chatgpt-account-id")).toBe("account-123");
    expect(redirect).toBe("error");
    expect(profile).toEqual({
      displayName: "Zimu Yang",
      imageUrl: "https://cdn.auth0.com/avatars/test.png",
      username: "zimu",
    });
    expect(JSON.stringify(profile)).not.toContain("test-access-token");
    expect(JSON.stringify(profile)).not.toContain("must-not-leak");
  });

  test("follows the Desktop fallback order for account labels", () => {
    expect(buildAccountIdentity(
      { account: { type: "chatgpt", email: "person@example.com", planType: "plus" }, requiresOpenaiAuth: true },
      { displayName: "Profile Name", imageUrl: "https://cdn.auth0.com/avatars/test.png", username: "profile" },
    )).toEqual({
      type: "chatgpt",
      displayName: "Profile Name",
      imageUrl: "https://cdn.auth0.com/avatars/test.png",
      email: "person@example.com",
      planType: "plus",
      initials: "PN",
    });

    expect(buildAccountIdentity(
      { account: { type: "chatgpt", email: "person@example.com", planType: "plus" }, requiresOpenaiAuth: true },
      null,
    ).displayName).toBe("person@example.com");
    expect(buildAccountIdentity({ account: { type: "apiKey" }, requiresOpenaiAuth: true }, null).displayName).toBe("API key");
    expect(buildAccountIdentity({ account: null, requiresOpenaiAuth: true }, null).displayName).toBe("Settings");
  });

  test("creates the same compact two-letter fallback used by the sidebar avatar", () => {
    expect(profileInitials("Zimu Yang")).toBe("ZY");
    expect(profileInitials(" Codex ")).toBe("CO");
    expect(profileInitials("")).toBe("?");
  });
});

describe("worker authorization before dispatch", () => {
  test("only missing accounts requiring authentication trigger a refresh", async () => {
    for (const requiresOpenaiAuth of [true, false, undefined]) {
      for (const present of [true, false]) for (const recovered of [true, false]) {
        const calls: boolean[] = [];
        const check = createProfileAuthCheck(async refresh => {
          calls.push(refresh);
          return { requiresOpenaiAuth, account: (refresh ? recovered : present) ? { type: "chatgpt" } : null };
        });
        const ready = present || requiresOpenaiAuth === false;
        expect(await check()).toBe(ready || recovered);
        expect(calls).toEqual(ready ? [false] : [false, true]);
      }
    }
  });

  test("concurrent attempts share failures and recover on the next request", async () => {
    for (let size = 1; size <= 128; size *= 2) {
      let attempts = 0;
      const check = createProfileAuthCheck(async refresh => {
        if (!refresh) return { account: null };
        if (++attempts === 1) throw Error("disconnected");
        return { account: { type: "chatgpt" } };
      });
      for (const expected of [false, true]) {
        expect(await Promise.all(Array.from({ length: size }, check))).toEqual(Array(size).fill(expected));
        expect(attempts).toBe(expected ? 2 : 1);
      }
    }
  });
});
