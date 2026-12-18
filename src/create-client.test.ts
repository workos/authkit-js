/**
 * @jest-environment-options {"url": "https://example.com/callback?code=code_123"}
 */

import { createClient } from "./create-client";
import {
  LoginRequiredError,
  NoSessionError,
  RefreshError,
  RefreshTimeoutError,
} from "./errors";
import type { RedirectParams } from "./interfaces/create-client-options.interface";
import { mockLocation, restoreLocation } from "./testing/mock-location";
import { getClaims } from "./utils/session-data";
import { storageKeys } from "./utils/storage-keys";
import nock from "nock";

describe("create-client", () => {
  let client: Awaited<ReturnType<typeof createClient>>;
  let cookieMock: jest.SpyInstance;

  beforeEach(() => {
    sessionStorage.removeItem(storageKeys.codeVerifier);
    sessionStorage.removeItem("workos_organization_id");
    sessionStorage.removeItem("workos-org-id:client_123abc");
    localStorage.removeItem(storageKeys.refreshToken);

    // assume we have a session already for all these tests
    cookieMock = jest
      .spyOn(document, "cookie", "get")
      .mockReturnValue(`workos-has-session=client_123abc`);
  });

  afterEach(() => {
    client?.dispose();

    // Restore the original URL. JSDOM/Jest apparently doesn't do this between tests.
    history.replaceState(
      null,
      "",
      "https://example.com/callback?code=code_123",
    );

    delete (navigator as any).locks;

    nock.cleanAll();
  });

  interface MockAccessTokenClaims {
    iat?: number;
    exp?: number;
    sid?: string;
    jti?: string;
    org_id?: string;
    [key: string]: any; // Allow additional properties for testing
  }

  const mockAccessToken = ({
    sid = "session_123abc",
    iat = Date.now() / 1000,
    exp = Date.now() / 1000 + 3600,
    jti,
    ...rest
  }: MockAccessTokenClaims = {}) => {
    // Create a valid JWT format that works with both getClaims and decodeJwt
    const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const payload = btoa(JSON.stringify({ sid, iat, exp, jti, ...rest }));
    return `${header}.${payload}.mock-signature`;
  };

  describe("createClient", () => {
    describe("with no `clientId` provided", () => {
      it("throws an error", async () => {
        await expect(createClient("")).rejects.toThrow(/Missing Client ID/);
      });
    });

    describe("when the current route has a `code`", () => {
      describe("when no `codeVerifier` is present in session storage", () => {
        it("logs an error", async () => {
          jest.spyOn(console, "error").mockImplementation();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/callback",
          });

          expect(console.error).toHaveBeenCalledWith(
            expect.stringContaining(
              "An authorization_code was supplied for a login which did not originate at the application.",
            ),
          );
        });
      });

      describe("when a `codeVerifier` is set", () => {
        it("exchanges the code for an access token and clears it from the URL", async () => {
          sessionStorage.setItem(storageKeys.codeVerifier, "code_verifier");
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              code: "code_123",
              client_id: "client_123abc",
              grant_type: "authorization_code",
              code_verifier: "code_verifier",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });
          expect(location.search).toBe("?code=code_123");

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/callback",
          });

          expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeNull();
          expect(location.search).toBe("");
          nockScope.done();
        });

        it("preserves non-OAuth query params when clearing the URL", async () => {
          history.replaceState(
            null,
            "",
            "https://example.com/callback?code=code_123&state=%7B%7D&foo=bar&baz=qux",
          );
          sessionStorage.setItem(storageKeys.codeVerifier, "code_verifier");
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              code: "code_123",
              client_id: "client_123abc",
              grant_type: "authorization_code",
              code_verifier: "code_verifier",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/callback",
          });

          expect(location.search).toBe("?foo=bar&baz=qux");
          nockScope.done();
        });

        it("does not throw when the state param is not valid JSON", async () => {
          history.replaceState(
            null,
            "",
            "https://example.com/callback?code=code_123&state=not-json",
          );
          sessionStorage.setItem(storageKeys.codeVerifier, "code_verifier");
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate")
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });
          const onRedirectCallback = jest.fn();

          // Assigning to the outer `client` lets afterEach dispose it, clearing
          // the scheduled auto-refresh timer so it can't leak into later tests.
          // A throw here (e.g. JSON.parse rejecting) would fail the test.
          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/callback",
            onRedirectCallback,
          });
          expect(client).toBeDefined();

          // Malformed state is treated as absent rather than crashing the flow,
          // and the code is still cleared from the URL.
          expect(onRedirectCallback).toHaveBeenCalledWith(
            expect.objectContaining({ state: undefined }),
          );
          expect(location.search).toBe("");
          nockScope.done();
        });

        it("calls onRedirectCallback without the refresh token", async () => {
          const state = { returnTo: "/dashboard" };
          const url = new URL(location.href);
          url.searchParams.set("state", JSON.stringify(state));
          history.replaceState(null, "", url);
          sessionStorage.setItem(storageKeys.codeVerifier, "code_verifier");
          const accessToken = mockAccessToken({ jti: "fake-access-token" });
          const scope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              code: "code_123",
              client_id: "client_123abc",
              grant_type: "authorization_code",
              code_verifier: "code_verifier",
            })
            .reply(200, {
              user: { id: "user_123abc" },
              access_token: accessToken,
              refresh_token: "fake-refresh-token-for-tests",
              authentication_method: "Password",
            });
          const onRedirectCallback = jest.fn((params: RedirectParams) => {
            // @ts-expect-error refreshToken is not part of RedirectParams.
            void params.refreshToken;
          });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/callback",
            onRedirectCallback,
          });

          scope.done();
          expect(onRedirectCallback).toHaveBeenCalledTimes(1);
          const [arg] = onRedirectCallback.mock.calls[0];
          expect(arg).not.toHaveProperty("refreshToken");
          expect(arg).toMatchObject({
            user: { id: "user_123abc" },
            accessToken,
            authenticationMethod: "Password",
            state,
          });
        });

        it("keeps the refresh token for later refreshes after a redirect sign-in", async () => {
          const refreshToken = "fake-refresh-token-for-tests";
          const refreshedAccessToken = mockAccessToken({
            jti: "fake-refreshed-access-token",
          });
          sessionStorage.setItem(storageKeys.codeVerifier, "code_verifier");
          const scope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              code: "code_123",
              client_id: "client_123abc",
              grant_type: "authorization_code",
              code_verifier: "code_verifier",
            })
            .reply(200, {
              user: { id: "user_123abc" },
              access_token: mockAccessToken({ jti: "fake-access-token" }),
              refresh_token: refreshToken,
            })
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
              refresh_token: refreshToken,
            })
            .reply(200, {
              user: { id: "user_123abc" },
              access_token: refreshedAccessToken,
              refresh_token: "fake-rotated-refresh-token-for-tests",
            });

          try {
            client = await createClient("client_123abc", {
              redirectUri: "https://example.com/callback",
              devMode: true,
            });

            await expect(
              client.getAccessToken({ forceRefresh: true }),
            ).resolves.toBe(refreshedAccessToken);
            scope.done();
          } finally {
            localStorage.removeItem(
              `${storageKeys.refreshToken}:client_123abc`,
            );
          }
        });
      });
    });

    describe("when the current route does not have a `code`", () => {
      describe("when a second `workos-has-session` cookie shadows ours", () => {
        it("looks for the client_id in all cookies", async () => {
          // Two auth hosts at different subdomain depths each scoped the cookie
          // to their own parent domain, so the browser sends both.
          cookieMock.mockReturnValue(
            "workos-has-session=client_other; workos-has-session=client_123abc",
          );

          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });

          client = await createClient("client_123abc", {
            devMode: false,
            redirectUri: "https://example.com/",
          });

          nockScope.done();
        });
      });

      describe("when there is a `workos-has-session cookie", () => {
        it("refreshes the existing session", async () => {
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });

          client = await createClient("client_123abc", {
            devMode: false,
            redirectUri: "https://example.com/",
          });

          nockScope.done();
        });

        it("does not hang when the API is unreachable and the fetch times out", async () => {
          jest.useFakeTimers();
          try {
            // Native AbortSignal.timeout uses an internal timer outside Jest's clock.
            jest.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
              const controller = new AbortController();
              setTimeout(() => {
                controller.abort(
                  new DOMException("The operation timed out.", "TimeoutError"),
                );
              }, ms);
              return controller.signal;
            });
            Object.defineProperty(navigator, "locks", {
              configurable: true,
              value: {
                request: (
                  _name: string,
                  _options: LockOptions,
                  callback: () => unknown,
                ) => callback(),
              },
            });
            const mockFetch = jest.spyOn(global, "fetch").mockImplementation(
              (_url, init) =>
                new Promise((_resolve, reject) => {
                  const signal = init?.signal;
                  signal?.addEventListener(
                    "abort",
                    () => reject(signal.reason),
                    {
                      once: true,
                    },
                  );
                }),
            );
            const initialized = jest.fn();
            const initializing = createClient("client_123abc", {
              devMode: false,
              redirectUri: "https://example.com/",
            }).then((result) => {
              client = result;
              initialized();
              return result;
            });

            expect(mockFetch).toHaveBeenCalledTimes(1);
            const signal = mockFetch.mock.calls[0][1]?.signal;
            expect(signal).toBeDefined();
            await jest.advanceTimersByTimeAsync(29_999);
            expect(signal?.aborted).toBe(false);
            expect(initialized).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(1);
            expect(signal?.aborted).toBe(true);
            expect(signal?.reason).toMatchObject({ name: "TimeoutError" });
            expect(initialized).toHaveBeenCalledTimes(1);
            await expect(initializing).resolves.toBeDefined();
            expect(client.getUser()).toBeNull();
            expect(mockFetch).toHaveBeenCalledTimes(1);
          } finally {
            client?.dispose();
            jest.useRealTimers();
          }
        });
      });

      describe("when devMode is true", () => {
        it("refreshes when a refresh token is available", async () => {
          localStorage.setItem(
            "workos:refresh-token",
            "this-is-a-refresh-token",
          );
          cookieMock.mockRestore();
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
              refresh_token: "this-is-a-refresh-token",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });

          client = await createClient("client_123abc", {
            devMode: true,
            redirectUri: "https://example.com/",
          });

          nockScope.done();
        });

        it("does not refresh otherwise", async () => {
          cookieMock.mockRestore();
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
              refresh_token: "no-refresh-token-is-set",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });

          client = await createClient("client_123abc", {
            devMode: true,
            redirectUri: "https://example.com/",
          });

          // verify no network requests were made
          expect(nockScope.isDone()).toBe(false);

          // client should still be created successfully
          expect(client).toBeDefined();
        });
      });

      describe("otherwise", () => {
        it("does nothing", async () => {
          cookieMock.mockRestore();
          const nockScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(200, {
              user: {},
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            });

          client = await createClient("client_123abc", {
            devMode: false,
            redirectUri: "https://example.com/",
          });

          // verify no network requests were made
          expect(nockScope.isDone()).toBe(false);

          // client should still be created successfully
          expect(client).toBeDefined();
        });
      });
    });
  });

  describe("Client", () => {
    function nockRefresh({
      currentRefreshToken = "refresh_token",
      organizationId,
      accessTokenClaims = { org_id: organizationId },
      devMode = false,
    }: {
      currentRefreshToken?: string;
      organizationId?: string;
      accessTokenClaims?: MockAccessTokenClaims;
      devMode?: boolean;
    } = {}) {
      const scope = nock("https://api.workos.com")
        .post("/user_management/authenticate", {
          client_id: "client_123abc",
          grant_type: "refresh_token",
          refresh_token: devMode ? currentRefreshToken : undefined,
          ...(organizationId && { organization_id: organizationId }),
        })
        .reply(200, {
          user: { id: "user_123abc" },
          organization_id: organizationId,
          access_token: mockAccessToken(accessTokenClaims),
          refresh_token: "refresh_token",
        });

      return { scope };
    }

    function installLockTimeout() {
      Object.defineProperty(navigator, "locks", {
        value: {
          request: () =>
            Promise.reject(new DOMException("Signal timed out.", "AbortError")),
        },
        configurable: true,
      });
    }

    describe("signIn", () => {
      beforeEach(() => {
        mockLocation();
      });

      afterEach(() => {
        restoreLocation();
      });

      it("generates a PKCE challenge and redirects to AuthKit", async () => {
        const { scope } = nockRefresh();
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeNull();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        await client.signIn();

        const newUrl = new URL(jest.mocked(location.assign).mock.calls[0][0]);
        expect({
          newUrl,
          searchParams: Object.fromEntries(newUrl.searchParams.entries()),
        }).toEqual({
          newUrl: expect.objectContaining({
            origin: "https://api.workos.com",
            pathname: "/user_management/authorize",
          }),
          searchParams: {
            client_id: "client_123abc",
            code_challenge: expect.any(String),
            code_challenge_method: "S256",
            provider: "authkit",
            redirect_uri: "https://example.com/",
            response_type: "code",
          },
        });
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeDefined();
        scope.done();
      });
    });

    describe("signUp", () => {
      beforeEach(() => {
        mockLocation();
      });

      afterEach(() => {
        restoreLocation();
      });

      it("generates a PKCE challenge and redirects to the AuthKit sign-up page", async () => {
        const { scope } = nockRefresh();
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeNull();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        await client.signUp();

        const newUrl = new URL(jest.mocked(location.assign).mock.calls[0][0]);
        expect({
          newUrl,
          searchParams: Object.fromEntries(newUrl.searchParams.entries()),
        }).toEqual({
          newUrl: expect.objectContaining({
            origin: "https://api.workos.com",
            pathname: "/user_management/authorize",
          }),
          searchParams: {
            client_id: "client_123abc",
            code_challenge: expect.any(String),
            code_challenge_method: "S256",
            provider: "authkit",
            redirect_uri: "https://example.com/",
            response_type: "code",
            screen_hint: "sign-up",
          },
        });
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeDefined();
        scope.done();
      });
    });

    describe("getSignInUrl", () => {
      beforeEach(() => {
        mockLocation();
      });

      afterEach(() => {
        restoreLocation();
      });

      it("generates a PKCE challenge and returns the AuthKit URL", async () => {
        const { scope } = nockRefresh();
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeNull();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        const signInUrl = await client.getSignInUrl();
        const url = new URL(signInUrl);

        // Location.assign should not be called
        expect(jest.mocked(location.assign)).not.toHaveBeenCalled();
        expect({
          url,
          searchParams: Object.fromEntries(url.searchParams.entries()),
        }).toEqual({
          url: expect.objectContaining({
            origin: "https://api.workos.com",
            pathname: "/user_management/authorize",
          }),
          searchParams: {
            client_id: "client_123abc",
            code_challenge: expect.any(String),
            code_challenge_method: "S256",
            provider: "authkit",
            redirect_uri: "https://example.com/",
            response_type: "code",
          },
        });
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeDefined();
        scope.done();
      });
    });

    describe("getSignUpUrl", () => {
      beforeEach(() => {
        mockLocation();
      });

      afterEach(() => {
        restoreLocation();
      });

      it("generates a PKCE challenge and returns the AuthKit sign-up page URL", async () => {
        const { scope } = nockRefresh();
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeNull();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        const signUpUrl = await client.getSignUpUrl();
        const url = new URL(signUpUrl);

        // Location.assign should not be called
        expect(jest.mocked(location.assign)).not.toHaveBeenCalled();
        expect({
          url,
          searchParams: Object.fromEntries(url.searchParams.entries()),
        }).toEqual({
          url: expect.objectContaining({
            origin: "https://api.workos.com",
            pathname: "/user_management/authorize",
          }),
          searchParams: {
            client_id: "client_123abc",
            code_challenge: expect.any(String),
            code_challenge_method: "S256",
            provider: "authkit",
            redirect_uri: "https://example.com/",
            response_type: "code",
            screen_hint: "sign-up",
          },
        });
        expect(sessionStorage.getItem(storageKeys.codeVerifier)).toBeDefined();
        scope.done();
      });
    });

    describe("signOut", () => {
      beforeEach(() => {
        mockLocation();
      });

      afterEach(() => {
        restoreLocation();
      });

      describe("refresh cleanup", () => {
        let fetchMock: jest.SpiedFunction<typeof fetch>;
        let onRefresh: jest.Mock;
        let onRefreshFailure: jest.Mock;
        const refreshTokenKey = `${storageKeys.refreshToken}:client_123abc`;
        const refreshResponse = () =>
          new Response(
            JSON.stringify({
              user: { id: "user_123abc" },
              access_token: mockAccessToken(),
              refresh_token: "refresh_token",
            }),
          );

        beforeEach(async () => {
          jest.useFakeTimers();
          Object.defineProperty(navigator, "locks", {
            configurable: true,
            value: {
              request: (_name: string, _options: any, callback: any) =>
                callback(),
            },
          });
          jest.spyOn(console, "debug").mockImplementation();
          fetchMock = jest
            .spyOn(global, "fetch")
            .mockImplementation(async () => refreshResponse());
          onRefresh = jest.fn();
          onRefreshFailure = jest.fn();
          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
            devMode: true,
            onBeforeAutoRefresh: () => true,
            onRefresh,
            onRefreshFailure,
          });
          fetchMock.mockClear();
          onRefresh.mockClear();
        });

        afterEach(() => {
          client?.dispose();
          jest.useRealTimers();
          localStorage.removeItem(refreshTokenKey);
        });

        it("still refreshes automatically before logout", async () => {
          jest.setSystemTime(Date.now() + 3600_000);
          await jest.advanceTimersByTimeAsync(1000);

          expect(fetchMock).toHaveBeenCalledTimes(1);
          expect(onRefresh).toHaveBeenCalledTimes(1);
          expect(client.getUser()).toMatchObject({ id: "user_123abc" });
          expect(jest.getTimerCount()).toBe(1);
        });

        it.each([true, false])(
          "stops the refresh timer with navigate=%s",
          async (navigate) => {
            if (navigate) {
              client.signOut();
            } else {
              await client.signOut({ navigate: false });
            }
            fetchMock.mockClear();

            await jest.advanceTimersByTimeAsync(5000);

            expect(fetchMock).not.toHaveBeenCalled();
            expect(client.getUser()).toBeNull();
            expect(localStorage.getItem(refreshTokenKey)).toBeNull();
            expect(onRefresh).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(0);
          },
        );

        it("rejects explicit refreshes after logout without making requests", async () => {
          client.signOut();

          await expect(client.getAccessToken()).rejects.toThrow(
            LoginRequiredError,
          );
          await expect(
            client.getAccessToken({ forceRefresh: true }),
          ).rejects.toThrow(LoginRequiredError);
          await expect(
            client.switchToOrganization({ organizationId: "org_123abc" }),
          ).rejects.toThrow(LoginRequiredError);

          expect(fetchMock).not.toHaveBeenCalled();
          expect(
            sessionStorage.getItem("workos-org-id:client_123abc"),
          ).toBeNull();
        });

        it.each([200, 400, 503])(
          "does not restore the session or timer when an in-flight refresh returns %i after logout",
          async (status) => {
            let completeRefresh!: (response: Response) => void;
            fetchMock.mockReturnValueOnce(
              new Promise((resolve) => {
                completeRefresh = resolve;
              }),
            );
            jest.setSystemTime(Date.now() + 3600_000);
            await jest.advanceTimersByTimeAsync(1000);
            expect(fetchMock).toHaveBeenCalledTimes(1);

            client.signOut();
            completeRefresh(
              status === 200
                ? refreshResponse()
                : new Response(
                    JSON.stringify({ error_description: "Refresh failed" }),
                    { status },
                  ),
            );
            await jest.advanceTimersByTimeAsync(5000);

            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(client.getUser()).toBeNull();
            expect(localStorage.getItem(refreshTokenKey)).toBeNull();
            expect(onRefresh).not.toHaveBeenCalled();
            expect(onRefreshFailure).not.toHaveBeenCalled();
            expect(console.debug).not.toHaveBeenCalled();
            expect(jest.getTimerCount()).toBe(0);
            await expect(
              client.getAccessToken({ forceRefresh: true }),
            ).rejects.toThrow(LoginRequiredError);
            expect(fetchMock).toHaveBeenCalledTimes(1);
          },
        );

        it.each([false, true])(
          "does not resume a refresh waiting for the lock after logout (timeout=%s)",
          async (timeout) => {
            let releaseLock!: () => void;
            jest.spyOn(navigator.locks, "request").mockImplementationOnce(
              (_name, _options, callback: any) =>
                new Promise((resolve, reject) => {
                  releaseLock = () =>
                    timeout
                      ? reject(new DOMException("Timed out", "AbortError"))
                      : resolve(callback());
                }),
            );
            const refresh = expect(
              client.getAccessToken({ forceRefresh: true }),
            ).rejects.toThrow(LoginRequiredError);

            client.signOut();
            releaseLock();
            await refresh;
            await jest.advanceTimersByTimeAsync(5000);

            expect(fetchMock).not.toHaveBeenCalled();
            expect(client.getUser()).toBeNull();
            expect(jest.getTimerCount()).toBe(0);
          },
        );
      });

      it("redirects to the logout URL", async () => {
        const { scope } = nockRefresh();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        client.signOut();

        const newUrl = new URL(jest.mocked(location.assign).mock.calls[0][0]);
        expect({
          newUrl,
          searchParams: Object.fromEntries(newUrl.searchParams.entries()),
        }).toEqual({
          newUrl: expect.objectContaining({
            origin: "https://api.workos.com",
            pathname: "/user_management/sessions/logout",
          }),
          searchParams: { session_id: "session_123abc" },
        });
        scope.done();
      });

      describe("when the `returnTo` option is provided", () => {
        it("includes the `returnTo` query parameter", async () => {
          const { scope } = nockRefresh();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });
          client.signOut({ returnTo: "https://example.com" });

          const newUrl = new URL(jest.mocked(location.assign).mock.calls[0][0]);
          expect({
            newUrl,
            searchParams: Object.fromEntries(newUrl.searchParams.entries()),
          }).toEqual({
            newUrl: expect.objectContaining({
              origin: "https://api.workos.com",
              pathname: "/user_management/sessions/logout",
            }),
            searchParams: {
              session_id: "session_123abc",
              return_to: "https://example.com",
            },
          });
          scope.done();
        });
      });

      describe("when the `navigate` option is set to false", () => {
        it("makes a fetch request instead of redirecting", async () => {
          const { scope } = nockRefresh();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });

          const originalFetch = global.fetch;
          const mockFetch = jest.fn().mockResolvedValue({
            ok: true,
          });
          global.fetch = mockFetch;

          try {
            await client.signOut({ navigate: false });

            // Location.assign should not be called
            expect(jest.mocked(location.assign)).not.toHaveBeenCalled();

            // Fetch should be called with the correct URL
            expect(mockFetch).toHaveBeenCalledTimes(1);

            const fetchUrl = new URL(mockFetch.mock.calls[0][0]);
            expect({
              fetchUrl,
              searchParams: Object.fromEntries(fetchUrl.searchParams.entries()),
            }).toEqual({
              fetchUrl: expect.objectContaining({
                origin: "https://api.workos.com",
                pathname: "/user_management/sessions/logout",
              }),
              searchParams: { session_id: "session_123abc" },
            });
            scope.done();
          } finally {
            global.fetch = originalFetch;
          }
        });

        it("includes the `returnTo` parameter", async () => {
          const { scope } = nockRefresh();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });

          const originalFetch = global.fetch;
          const mockFetch = jest.fn().mockResolvedValue({
            ok: true,
          });
          global.fetch = mockFetch;

          try {
            await client.signOut({
              returnTo: "https://example.com",
              navigate: false,
            });

            // Location.assign should not be called
            expect(jest.mocked(location.assign)).not.toHaveBeenCalled();

            expect(mockFetch).toHaveBeenCalledTimes(1);

            const fetchUrl = new URL(mockFetch.mock.calls[0][0]);
            expect({
              fetchUrl,
              searchParams: Object.fromEntries(fetchUrl.searchParams.entries()),
            }).toEqual({
              fetchUrl: expect.objectContaining({
                origin: "https://api.workos.com",
                pathname: "/user_management/sessions/logout",
              }),
              searchParams: {
                session_id: "session_123abc",
                return_to: "https://example.com",
              },
            });

            scope.done();
          } finally {
            global.fetch = originalFetch;
          }
        });
      });

      describe("when tokens are persisted in local storage in development", () => {
        it("clears the tokens", async () => {
          localStorage.setItem(storageKeys.refreshToken, "refresh_token");
          const { scope } = nockRefresh({ devMode: true });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
            devMode: true,
          });
          client.signOut();

          expect(localStorage.getItem(storageKeys.refreshToken)).toBeNull();
          scope.done();
        });

        describe("when `returnTo` is provided", () => {
          it("clears the tokens", async () => {
            localStorage.setItem(storageKeys.refreshToken, "refresh_token");
            const { scope } = nockRefresh({ devMode: true });

            client = await createClient("client_123abc", {
              redirectUri: "https://example.com/",
              devMode: true,
            });
            client.signOut({ returnTo: "https://example.com" });

            expect(localStorage.getItem(storageKeys.refreshToken)).toBeNull();
            scope.done();
          });
        });

        describe("when the `navigate` is set to false", () => {
          it("clears the tokens", async () => {
            localStorage.setItem(storageKeys.refreshToken, "refresh_token");
            const { scope } = nockRefresh({ devMode: true });

            client = await createClient("client_123abc", {
              redirectUri: "https://example.com/",
              devMode: true,
            });

            const originalFetch = global.fetch;
            const mockFetch = jest.fn().mockResolvedValue({
              ok: true,
            });
            global.fetch = mockFetch;

            try {
              await client.signOut({ navigate: false });
              expect(localStorage.getItem(storageKeys.refreshToken)).toBeNull();
              scope.done();
            } finally {
              global.fetch = originalFetch;
            }
          });
        });
      });

      describe("when there is an organization ID in session storage", () => {
        beforeEach(() => {
          sessionStorage.setItem("workos-org-id:client_123abc", "org_123abc");
        });

        it("removes the organization ID from session storage", async () => {
          const { scope } = nockRefresh({ organizationId: "org_123abc" });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });
          client.signOut();

          expect(
            sessionStorage.getItem("workos-org-id:client_123abc"),
          ).toBeNull();

          scope.done();
        });
      });

      describe("when there is no session", () => {
        beforeEach(() => {
          cookieMock.mockReturnValue("");
        });

        it("throws NoSessionError when no returnTo is provided", async () => {
          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });

          expect(() => client.signOut()).toThrow(NoSessionError);
          expect(jest.mocked(location.assign)).not.toHaveBeenCalled();
        });

        it("throws NoSessionError instead of redirecting to returnTo", async () => {
          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });

          // With no session there is no allowlisted logout URL to route
          // through, so we never redirect to an unvalidated returnTo (that
          // would be an open redirect for logged-out users). The caller is
          // expected to catch NoSessionError and decide what to do.
          expect(() =>
            client.signOut({ returnTo: "https://example.com/logged-out" }),
          ).toThrow(NoSessionError);
          expect(jest.mocked(location.assign)).not.toHaveBeenCalled();
        });

        it("rejects with NoSessionError when navigate is false even if returnTo is provided", async () => {
          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });

          await expect(
            client.signOut({
              returnTo: "https://example.com/logged-out",
              navigate: false,
            }),
          ).rejects.toThrow(NoSessionError);
          expect(jest.mocked(location.assign)).not.toHaveBeenCalled();
        });

        it("rejects with NoSessionError when navigate is false and no returnTo", async () => {
          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });

          await expect(client.signOut({ navigate: false })).rejects.toThrow(
            NoSessionError,
          );
        });
      });
    });

    describe("getUser", () => {
      describe("when the current session is authenticated", () => {
        it("returns the user", async () => {
          const { scope } = nockRefresh();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });
          const user = client.getUser();

          expect(user).toMatchObject({ id: "user_123abc" });
          scope.done();
        });
      });

      describe("when the current session is not authenticated", () => {
        it("returns `null`", async () => {
          const scope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(401, {});

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });
          const user = client.getUser();

          expect(user).toBeNull();
          scope.done();
        });
      });
    });

    describe("onRefresh", () => {
      it("is called after a successful refresh", async () => {
        sessionStorage.setItem("workos-org-id:client_123abc", "org_abc");
        const { scope } = nockRefresh({ organizationId: "org_abc" });

        const onRefresh = jest.fn();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com",
          onRefresh,
        });

        scope.done();

        expect(onRefresh).toHaveBeenCalledWith(
          expect.objectContaining({
            user: {
              id: "user_123abc",
            },
            organizationId: "org_abc",
            accessToken: expect.stringMatching(/^eyJ/),
          }),
        );
      });

      it("does not include the refresh token", async () => {
        const { scope } = nockRefresh();

        const onRefresh = jest.fn();

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com",
          onRefresh,
        });

        scope.done();

        expect(onRefresh).toHaveBeenCalledWith(
          expect.objectContaining({
            accessToken: expect.stringMatching(/^eyJ/),
          }),
        );
        expect(onRefresh).not.toHaveBeenCalledWith(
          expect.objectContaining({
            refreshToken: expect.stringContaining(""),
          }),
        );
      });
    });

    describe("getAccessToken", () => {
      const clientWithExpiredAccessToken = async () => {
        const now = Date.now();
        const { scope: initialRefreshScope } = nockRefresh({
          accessTokenClaims: {
            iat: now,
            // deliberately issuing a JWT that expires at the same time
            // as iat (we don't trust the client's clock, so back-dating
            // the timestamps doesn't do anything)
            exp: now,
            jti: "initial-access-token",
          },
        });

        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
          // turning off auto refresh so we can ensure that we're
          // hitting the expired-access token case
          onBeforeAutoRefresh: () => false,
        });
        initialRefreshScope.done();

        return client;
      };

      describe("when the current session is authenticated", () => {
        it("returns the access token", async () => {
          const { scope } = nockRefresh();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });
          const accessToken = await client.getAccessToken();

          expect(accessToken).toEqual(expect.stringMatching(/\.eyJ/));
          scope.done();
        });

        it("refreshes the access token when forceRefresh is true", async () => {
          // First create a client with a valid (non-expired) token
          const { scope: initialScope } = nockRefresh({
            accessTokenClaims: {
              jti: "initial-token",
              // Set future expiration
              exp: Date.now() / 1000 + 3600,
            },
          });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
          });
          initialScope.done();

          // Setup a refresh response for the forced refresh
          const { scope: refreshScope } = nockRefresh({
            accessTokenClaims: {
              jti: "forced-refresh-token",
            },
          });

          // Get the token with forceRefresh: true
          const accessToken = await client.getAccessToken({
            forceRefresh: true,
          });

          // Verify the token was refreshed
          expect(getClaims(accessToken).jti).toEqual("forced-refresh-token");
          refreshScope.done();
        });
      });

      describe("when the current session is not authenticated", () => {
        it("throws a `LoginRequiredError`", async () => {
          const consoleDebugSpy = jest
            .spyOn(console, "debug")
            .mockImplementation();
          client = await clientWithExpiredAccessToken();

          const scope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(401, {});

          await expect(client.getAccessToken()).rejects.toThrow(
            LoginRequiredError,
          );
          scope.done();
        });
      });

      describe("when the current access token has expired", () => {
        it("gets a new access token and returns it", async () => {
          const client = await clientWithExpiredAccessToken();

          const { scope: refreshScope } = nockRefresh({
            accessTokenClaims: {
              jti: "refreshed-token",
            },
          });
          const accessToken = await client.getAccessToken();
          expect(getClaims(accessToken).jti).toEqual("refreshed-token");
          refreshScope.done();
        });

        it("only issues one request for multiple calls", async () => {
          const client = await clientWithExpiredAccessToken();

          const { scope: refreshScope } = nockRefresh({
            accessTokenClaims: {
              jti: "refreshed-token",
            },
          });

          const accessToken1 = client.getAccessToken().then((token) => {
            expect(getClaims(token).jti).toEqual("refreshed-token");
          });
          const accessToken2 = client.getAccessToken().then((token) => {
            expect(getClaims(token).jti).toEqual("refreshed-token");
          });
          const accessToken3 = client.getAccessToken().then((token) => {
            expect(getClaims(token).jti).toEqual("refreshed-token");
          });
          await Promise.all([accessToken1, accessToken2, accessToken3]);
          refreshScope.done();
        });

        it("throws an error if the refresh fails", async () => {
          const consoleDebugSpy = jest
            .spyOn(console, "debug")
            .mockImplementation();
          const client = await clientWithExpiredAccessToken();
          sessionStorage.setItem("workos-org-id:client_123abc", "org_123abc");

          const scope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(400, {
              error: "invalid_grant",
              error_description: "Session has already ended.",
            });

          await expect(client.getAccessToken()).rejects.toThrow(
            LoginRequiredError,
          );
          expect(consoleDebugSpy.mock.calls).toEqual([
            [expect.any(RefreshError)],
          ]);
          expect(
            sessionStorage.getItem("workos-org-id:client_123abc"),
          ).toBeNull();

          scope.done();
        });

        it.each([
          ["a rate limit", 429],
          ["a server error", 500],
          ["a service unavailable", 503],
          ["a gateway timeout", 504],
          ["a request timeout", 408],
        ])(
          "preserves the session on a transient refresh failure: %s (%i)",
          async (_label, status) => {
            const consoleDebugSpy = jest
              .spyOn(console, "debug")
              .mockImplementation();
            const onRefreshFailure = jest.fn();
            const now = Date.now();
            const { scope: initialRefreshScope } = nockRefresh({
              accessTokenClaims: {
                iat: now,
                exp: now,
                jti: "initial-access-token",
              },
            });
            client = await createClient("client_123abc", {
              redirectUri: "https://example.com/",
              onBeforeAutoRefresh: () => false,
              onRefreshFailure,
            });
            initialRefreshScope.done();
            sessionStorage.setItem("workos-org-id:client_123abc", "org_123abc");

            const scope = nock("https://api.workos.com")
              .post("/user_management/authenticate", {
                client_id: "client_123abc",
                grant_type: "refresh_token",
              })
              .reply(status, {
                error: "too_many_requests",
                error_description: "Could not process refresh token.",
              });

            // A transient failure surfaces the RefreshError (not a
            // LoginRequiredError) so the caller can retry.
            const error = await client.getAccessToken().catch((e) => e);
            expect(error).toBeInstanceOf(RefreshError);
            expect(error).not.toBeInstanceOf(LoginRequiredError);
            expect(error.isTransient).toBe(true);

            // The session is preserved: storage is untouched and the refresh
            // failure callback is not fired.
            expect(sessionStorage.getItem("workos-org-id:client_123abc")).toBe(
              "org_123abc",
            );
            expect(onRefreshFailure).not.toHaveBeenCalled();

            scope.done();
            consoleDebugSpy.mockRestore();
          },
        );

        it("returns the existing token when lock times out and token is unexpired", async () => {
          const now = Date.now();
          const { scope } = nockRefresh({
            accessTokenClaims: {
              iat: now,
              exp: now + 60,
            },
          });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
            onBeforeAutoRefresh: () => false,
            refreshBufferInterval: 120,
          });
          scope.done();

          installLockTimeout();

          const accessToken = await client.getAccessToken();
          expect(accessToken).toMatch(/^eyJ/);
        });

        it("returns the existing token when a proactive refresh hits a transient failure and token is unexpired", async () => {
          const now = Date.now();
          const { scope } = nockRefresh({
            accessTokenClaims: {
              iat: now,
              exp: now + 60,
            },
          });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
            onBeforeAutoRefresh: () => false,
            refreshBufferInterval: 120,
          });
          scope.done();

          const transientScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(503, {
              error: "too_many_requests",
              error_description: "Could not process refresh token.",
            });

          const accessToken = await client.getAccessToken();
          expect(accessToken).toMatch(/^eyJ/);

          transientScope.done();
        });

        it("starts the background refresh loop when the initial refresh fails transiently", async () => {
          const consoleDebugSpy = jest
            .spyOn(console, "debug")
            .mockImplementation();

          // The initial refresh during initialize() hits a transient 5xx; the
          // session must be preserved AND the background refresh loop started.
          const failingScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .reply(503, {
              error: "too_many_requests",
              error_description: "Could not process refresh token.",
            });

          const { scope: recoveryScope } = nockRefresh();

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
            onBeforeAutoRefresh: () => true,
          });

          failingScope.done();
          // The transient failure left no session yet.
          expect(client.getUser()).toBeNull();

          // Wait for the 1s heartbeat to fire and recover the session.
          await new Promise((resolve) => setTimeout(resolve, 1100));

          recoveryScope.done();
          expect(client.getUser()).toEqual({ id: "user_123abc" });

          consoleDebugSpy.mockRestore();
        });

        it("throws RefreshTimeoutError when lock times out twice and token is expired", async () => {
          const client = await clientWithExpiredAccessToken();

          installLockTimeout();

          await expect(client.getAccessToken()).rejects.toThrow(
            RefreshTimeoutError,
          );
        });

        it("retries and succeeds when lock times out once then resolves", async () => {
          const client = await clientWithExpiredAccessToken();

          let callCount = 0;
          Object.defineProperty(navigator, "locks", {
            value: {
              request: (_name: string, _opts: any, cb: any) => {
                callCount++;
                if (callCount === 1) {
                  return Promise.reject(
                    new DOMException("Signal timed out.", "AbortError"),
                  );
                }
                return cb({ name: _name, mode: "exclusive" });
              },
            },
            configurable: true,
          });

          const { scope } = nockRefresh();
          const accessToken = await client.getAccessToken();
          expect(accessToken).toMatch(/^eyJ/);
          expect(callCount).toBe(2);
          scope.done();
        });

        it("throws RefreshTimeoutError on forceRefresh even with unexpired token", async () => {
          const now = Date.now();
          const { scope } = nockRefresh({
            accessTokenClaims: {
              iat: now,
              exp: now + 60,
            },
          });

          client = await createClient("client_123abc", {
            redirectUri: "https://example.com/",
            onBeforeAutoRefresh: () => false,
            refreshBufferInterval: 120,
          });
          scope.done();

          installLockTimeout();

          await expect(
            client.getAccessToken({ forceRefresh: true }),
          ).rejects.toThrow(RefreshTimeoutError);
        });

        it("throws an error if the fetch fails", async () => {
          const consoleDebugSpy = jest
            .spyOn(console, "debug")
            .mockImplementation();
          const client = await clientWithExpiredAccessToken();

          const errorScope = nock("https://api.workos.com")
            .post("/user_management/authenticate", {
              client_id: "client_123abc",
              grant_type: "refresh_token",
            })
            .times(2)
            .replyWithError(new TypeError("Network Error"));

          await expect(client.getAccessToken()).rejects.toThrow(TypeError);
          await expect(client.getAccessToken()).rejects.toThrow(TypeError);
          expect(consoleDebugSpy.mock.calls).toEqual([
            [expect.any(TypeError)],
            [expect.any(TypeError)],
          ]);
          errorScope.done();

          const { scope: successScope } = nockRefresh();
          const accessToken = await client.getAccessToken();
          expect(accessToken).toMatch(/^eyJ/);
          successScope.done();
        });
      });
    });

    describe("switchToOrganization", () => {
      it("refreshes the session with the given organization ID", async () => {
        const { scope: createClientScope } = nockRefresh();
        const organizationId = "org_123abc";
        const switchToOrgScope = nock("https://api.workos.com")
          .post("/user_management/authenticate", {
            client_id: "client_123abc",
            grant_type: "refresh_token",
            organization_id: organizationId,
          })
          .reply(200, {
            user: {},
            access_token: mockAccessToken(),
            refresh_token: "refresh_token",
            organization_id: organizationId,
          });
        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });

        await client.switchToOrganization({ organizationId });
        createClientScope.done();
        switchToOrgScope.done();
      });

      it("redirects to the AuthKit sign-in page if the refresh fails", async () => {
        const { scope: createClientScope } = nockRefresh();
        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        createClientScope.done();

        const organizationId = "org_123abc";
        const switchToOrgScope = nock("https://api.workos.com")
          .post("/user_management/authenticate", {
            client_id: "client_123abc",
            grant_type: "refresh_token",
            organization_id: organizationId,
          })
          .reply(401, {});
        const signInSpy = jest.spyOn(client, "signIn").mockImplementation();
        jest.spyOn(console, "debug").mockImplementation();

        await client.switchToOrganization({
          organizationId,
          signInOpts: { state: { returnTo: "/somewhere" } },
        });
        switchToOrgScope.done();

        expect(signInSpy).toHaveBeenCalledWith({
          organizationId: "org_123abc",
          state: { returnTo: "/somewhere" },
        });
      });

      it("surfaces a transient failure instead of redirecting to sign-in", async () => {
        const { scope: createClientScope } = nockRefresh();
        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
        });
        createClientScope.done();

        const organizationId = "org_123abc";
        const switchToOrgScope = nock("https://api.workos.com")
          .post("/user_management/authenticate", {
            client_id: "client_123abc",
            grant_type: "refresh_token",
            organization_id: organizationId,
          })
          .reply(503, {
            error: "too_many_requests",
            error_description: "Could not process refresh token.",
          });
        const signInSpy = jest.spyOn(client, "signIn").mockImplementation();
        jest.spyOn(console, "debug").mockImplementation();

        const error = await client
          .switchToOrganization({ organizationId })
          .catch((e) => e);
        switchToOrgScope.done();

        expect(error).toBeInstanceOf(RefreshError);
        expect(error.isTransient).toBe(true);
        // The still-valid session is preserved: no forced re-authentication.
        expect(signInSpy).not.toHaveBeenCalled();
      });

      it("does not throw when lock acquisition times out", async () => {
        const consoleWarnSpy = jest.spyOn(console, "warn").mockImplementation();
        const { scope: createClientScope } = nockRefresh();
        client = await createClient("client_123abc", {
          redirectUri: "https://example.com/",
          onBeforeAutoRefresh: () => false,
        });
        createClientScope.done();

        installLockTimeout();

        await expect(
          client.switchToOrganization({ organizationId: "org_123abc" }),
        ).resolves.toBeUndefined();

        expect(consoleWarnSpy).toHaveBeenCalledWith(
          "Couldn't switch organization: lock acquisition timed out.",
        );
      });
    });
  });
});
