import { decodeBase64UrlText, encodeBase64Url, HOSTED_BACKEND_URL } from "@critiqs/core";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DesktopAuthState, DesktopReviewer } from "../shared/types.ts";

const BACKEND_PROTOCOL = 5;
const SIGN_IN_PROTOCOL = 4;
const REFRESH_SKEW_MS = 60_000;
const DEFAULT_DEVICE_INTERVAL_S = 5;
const DEFAULT_ACCESS_LIFETIME_MS = 10 * 60_000;
const USER_CODE_PATTERN = /^[A-Z0-9]{2,16}(?:-[A-Z0-9]{2,16})?$/;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface SecretBox {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(data: Buffer): string;
}

export interface StoredAuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  sessionEndsAt: number;
  reviewer: DesktopReviewer;
  signInUrl: string;
  backendUrl: string;
  nextRefreshToken?: string;
}

export interface DeploymentUrls {
  backendUrl: string;
  siteUrl: string;
  signInUrl: string;
}

export interface DesktopAuthManagerOptions {
  backendUrl: string;
  store: EncryptedAuthStore;
  fetchFn?: typeof fetch;
  openVerificationUrl: (url: string) => void | Promise<void>;
  onStateChanged?: (state: DesktopAuthState) => void;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

interface OriginBinding {
  backend: string;
  site: string;
}

type ReportedBinding = OriginBinding | { invalid: true } | null;

class RedirectRefusedError extends Error {
  constructor(origin: string) {
    super(`${origin} answered with a redirect, so Critiqs refused to send credentials elsewhere.`);
    this.name = "RedirectRefusedError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeUrl(raw: string): string {
  return raw.replace(/\/$/, "");
}

function siteUrlOf(backendUrl: string): string {
  const url = new URL(backendUrl);
  if (url.pathname !== "/" && !url.hostname.endsWith(".convex.cloud")) {
    return `${url.origin}${url.pathname.replace(/\/$/, "")}`;
  }
  if (url.hostname.endsWith(".convex.cloud")) {
    url.hostname = url.hostname.replace(/\.convex\.cloud$/, ".convex.site");
  } else if (url.port !== "") {
    url.port = String(Number(url.port) + 1);
  }
  return url.origin;
}

const CLOUD_SIGN_IN_URL = siteUrlOf(HOSTED_BACKEND_URL);
const CLOUD_BINDING: OriginBinding = {
  backend: new URL(HOSTED_BACKEND_URL).origin,
  site: new URL(CLOUD_SIGN_IN_URL).origin,
};

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || host === "::1" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

function requireSecureTokenTarget(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${rawUrl} is not a valid URL.`);
  }
  if (parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname))) {
    return parsed;
  }
  throw new Error(`${parsed.origin} does not use HTTPS. Only loopback addresses may use plain HTTP for sign-in.`);
}

function isLegacyCloudApproval(signInUrl: string, binding: OriginBinding): boolean {
  return (
    normalizeUrl(signInUrl) === CLOUD_SIGN_IN_URL &&
    binding.backend === CLOUD_BINDING.backend &&
    binding.site === CLOUD_BINDING.site
  );
}

function reportedShown(body: unknown): ReportedBinding {
  if (!isRecord(body)) return null;
  const absent = (value: unknown) => value === undefined || value === null;
  if (absent(body.backend) && absent(body.site)) return null;
  const asOrigin = (value: unknown): string | null => {
    if (typeof value !== "string") return null;
    try {
      const url = new URL(value);
      return (url.protocol === "https:" || url.protocol === "http:") && url.origin === value ? value : null;
    } catch {
      return null;
    }
  };
  const backend = asOrigin(body.backend);
  const site = asOrigin(body.site);
  return backend === null || site === null ? { invalid: true } : { backend, site };
}

function approvalRefusal(
  signInUrl: string,
  binding: OriginBinding,
  started: ReportedBinding,
  granted: ReportedBinding | undefined,
): string | null {
  const compare = (shown: OriginBinding | { invalid: true }): string | null => {
    if ("invalid" in shown) {
      return `Sign-in service at ${signInUrl} did not report valid approval origins for ${binding.backend}.`;
    }
    if (shown.backend === binding.backend && shown.site === binding.site) return null;
    return `Sign-in service at ${signInUrl} reported ${shown.backend} (${shown.site}) instead of ${binding.backend} (${binding.site}).`;
  };
  if (started === null) {
    if (!isLegacyCloudApproval(signInUrl, binding)) {
      return `Sign-in service at ${signInUrl} does not confirm its approval page binding for ${binding.backend}.`;
    }
    return granted === undefined || granted === null ? null : compare(granted);
  }
  const atStart = compare(started);
  if (atStart !== null || granted === undefined) return atStart;
  if (granted === null) {
    return `Sign-in service at ${signInUrl} confirmed ${binding.backend} at start, but omitted it from the approval response.`;
  }
  return compare(granted);
}

async function sendCredential(fetchFn: typeof fetch, url: string, init: RequestInit = {}): Promise<Response> {
  const origin = new URL(url).origin;
  let response: Response;
  try {
    response = await fetchFn(url, { ...init, redirect: "error" });
  } catch (error) {
    const details = error instanceof Error ? `${error.message} ${String((error as { cause?: unknown }).cause ?? "")}` : String(error);
    if (/redirect/i.test(details)) {
      throw new RedirectRefusedError(origin);
    }
    throw error;
  }
  if (response.type === "opaqueredirect" || REDIRECT_STATUSES.has(response.status)) {
    throw new RedirectRefusedError(origin);
  }
  return response;
}

function parseJwtClaims(accessToken: string): Record<string, unknown> {
  const parts = accessToken.split(".");
  if (parts.length < 2 || !parts[1]) return {};
  const decoded = decodeBase64UrlText(parts[1]);
  if (decoded === null) return {};
  try {
    const parsed: unknown = JSON.parse(decoded);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function reviewerFromResponse(
  accessToken: string,
  bodyReviewer: unknown,
  fallback?: DesktopReviewer,
): DesktopReviewer {
  const claims = parseJwtClaims(accessToken);
  const raw = isRecord(bodyReviewer) ? bodyReviewer : {};
  const id =
    typeof claims.sub === "string" && claims.sub !== ""
      ? claims.sub
      : typeof raw.id === "string" && raw.id !== ""
        ? raw.id
        : (fallback?.id ?? "");
  const name =
    typeof raw.name === "string" && raw.name !== ""
      ? raw.name
      : typeof claims.name === "string" && claims.name !== ""
        ? claims.name
        : (fallback?.name ?? "");
  const email =
    typeof raw.email === "string" && raw.email !== ""
      ? raw.email
      : typeof claims.email === "string" && claims.email !== ""
        ? claims.email
        : (fallback?.email ?? "");
  const pictureUrl =
    typeof claims.picture === "string" && claims.picture !== ""
      ? claims.picture
      : typeof raw.pictureUrl === "string" && raw.pictureUrl !== ""
        ? raw.pictureUrl
        : (fallback?.pictureUrl ?? null);
  return { id, name, email, pictureUrl };
}

function expiryFromToken(accessToken: string, nowMs: number): number {
  const claims = parseJwtClaims(accessToken);
  return typeof claims.exp === "number" && Number.isFinite(claims.exp) ? claims.exp * 1000 : nowMs + DEFAULT_ACCESS_LIFETIME_MS;
}

function isValidStoredSession(value: unknown): value is StoredAuthSession {
  if (!isRecord(value)) return false;
  if (typeof value.accessToken !== "string" || value.accessToken === "") return false;
  if (typeof value.refreshToken !== "string" || value.refreshToken === "") return false;
  if (typeof value.expiresAt !== "number" || !Number.isFinite(value.expiresAt)) return false;
  if (typeof value.sessionEndsAt !== "number" || !Number.isFinite(value.sessionEndsAt)) return false;
  if (typeof value.signInUrl !== "string" || value.signInUrl === "") return false;
  if (typeof value.backendUrl !== "string" || value.backendUrl === "") return false;
  if (value.nextRefreshToken !== undefined && typeof value.nextRefreshToken !== "string") return false;
  if (!isRecord(value.reviewer)) return false;
  if (typeof value.reviewer.id !== "string") return false;
  if (typeof value.reviewer.name !== "string") return false;
  if (typeof value.reviewer.email !== "string") return false;
  if (value.reviewer.pictureUrl !== null && typeof value.reviewer.pictureUrl !== "string") return false;
  return true;
}

function cloneSession(session: StoredAuthSession): StoredAuthSession {
  return {
    ...session,
    reviewer: { ...session.reviewer },
  };
}

function generateRefreshToken(): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Stores the desktop auth session encrypted via OS keyring, or strictly in memory when encryption is unavailable. */
export class EncryptedAuthStore {
  private readonly filePath: string;
  private readonly secretBox: SecretBox;
  private memorySession: StoredAuthSession | null = null;

  constructor(userDataDir: string, secretBox: SecretBox) {
    this.filePath = join(userDataDir, "auth-session.enc");
    this.secretBox = secretBox;
  }

  isEncryptionAvailable(): boolean {
    return this.secretBox.isEncryptionAvailable();
  }

  load(): { session: StoredAuthSession; persisted: boolean } | null {
    if (!this.secretBox.isEncryptionAvailable()) {
      if (existsSync(this.filePath)) {
        try {
          const raw = readFileSync(this.filePath);
          if (raw.toString("utf8").trimStart().startsWith("{")) {
            rmSync(this.filePath, { force: true });
          }
        } catch {
          rmSync(this.filePath, { force: true });
        }
      }
      return this.memorySession === null ? null : { session: cloneSession(this.memorySession), persisted: false };
    }

    if (!existsSync(this.filePath)) {
      return this.memorySession === null ? null : { session: cloneSession(this.memorySession), persisted: false };
    }

    try {
      const encrypted = readFileSync(this.filePath);
      const decrypted = this.secretBox.decryptString(encrypted);
      const parsed: unknown = JSON.parse(decrypted);
      if (!isValidStoredSession(parsed)) {
        this.dropCorruptFile();
        return null;
      }
      this.memorySession = cloneSession(parsed);
      return { session: cloneSession(parsed), persisted: true };
    } catch {
      this.dropCorruptFile();
      return null;
    }
  }

  save(session: StoredAuthSession): { persisted: boolean } {
    this.memorySession = cloneSession(session);
    if (!this.secretBox.isEncryptionAvailable()) {
      rmSync(this.filePath, { force: true });
      return { persisted: false };
    }

    const encrypted = this.secretBox.encryptString(JSON.stringify(session));
    mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    const suffix = encodeBase64Url(crypto.getRandomValues(new Uint8Array(6)));
    const tempPath = `${this.filePath}.${process.pid}.${suffix}.tmp`;
    writeFileSync(tempPath, encrypted, { mode: 0o600 });
    chmodSync(tempPath, 0o600);
    renameSync(tempPath, this.filePath);
    return { persisted: true };
  }

  clear(): void {
    this.memorySession = null;
    rmSync(this.filePath, { force: true });
  }

  private dropCorruptFile(): void {
    this.memorySession = null;
    rmSync(this.filePath, { force: true });
  }
}

/** Manages Critiqs device-flow sign-in, encrypted refresh rotation, and token access in the Electron main process. */
export class DesktopAuthManager {
  private readonly backendUrl: string;
  private readonly store: EncryptedAuthStore;
  private readonly fetchFn: typeof fetch;
  private readonly openVerificationUrl: (url: string) => void | Promise<void>;
  private readonly onStateChanged?: (state: DesktopAuthState) => void;
  private readonly now: () => number;
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

  private deployment: DeploymentUrls | null = null;
  private session: StoredAuthSession | null = null;
  private state: DesktopAuthState;
  private activePoll: AbortController | null = null;
  private refreshInFlight: Promise<string | null> | null = null;
  private signInAttemptId = 0;
  private generation = 0;

  constructor(options: DesktopAuthManagerOptions) {
    this.backendUrl = normalizeUrl(options.backendUrl);
    this.store = options.store;
    this.fetchFn = options.fetchFn ?? fetch;
    this.openVerificationUrl = options.openVerificationUrl;
    this.onStateChanged = options.onStateChanged;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? abortableSleep;

    const loaded = this.store.load();
    const encryptionAvailable = this.store.isEncryptionAvailable();
    if (
      loaded !== null &&
      normalizeUrl(loaded.session.backendUrl) === this.backendUrl &&
      loaded.session.sessionEndsAt > this.now()
    ) {
      this.session = loaded.session;
      this.deployment = {
        backendUrl: this.backendUrl,
        siteUrl: siteUrlOf(this.backendUrl),
        signInUrl: normalizeUrl(loaded.session.signInUrl),
      };
      this.state = {
        status: "signed-in",
        encryptionAvailable,
        reviewer: { ...loaded.session.reviewer },
        sessionEndsAt: loaded.session.sessionEndsAt,
        persisted: loaded.persisted,
      };
    } else {
      if (loaded !== null && loaded.session.sessionEndsAt <= this.now()) {
        this.store.clear();
      }
      this.state = { status: "signed-out", encryptionAvailable, error: null };
    }
  }

  getDeploymentUrls(): DeploymentUrls | null {
    return this.deployment === null ? null : { ...this.deployment };
  }

  getPublicState(): DesktopAuthState {
    if (this.state.status === "signed-in") {
      return {
        status: "signed-in",
        encryptionAvailable: this.state.encryptionAvailable,
        reviewer: { ...this.state.reviewer },
        sessionEndsAt: this.state.sessionEndsAt,
        persisted: this.state.persisted,
      };
    }
    if (this.state.status === "awaiting-approval") {
      return {
        status: "awaiting-approval",
        encryptionAvailable: this.state.encryptionAvailable,
        prompt: { ...this.state.prompt },
      };
    }
    return {
      status: "signed-out",
      encryptionAvailable: this.state.encryptionAvailable,
      error: this.state.error,
    };
  }

  private emit(next: DesktopAuthState): void {
    this.state = next;
    this.onStateChanged?.(this.getPublicState());
  }

  private async fetchConfig(siteUrl: string, label: string): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await sendCredential(this.fetchFn, `${siteUrl}/critiqs/config`);
    } catch (error) {
      if (error instanceof RedirectRefusedError) throw error;
      throw new Error(`Can't reach ${label} at ${siteUrl}.`);
    }
    if (!response.ok) {
      throw new Error(`Can't reach ${label} at ${siteUrl} (${response.status}).`);
    }
    const config: unknown = await response.json().catch(() => null);
    if (!isRecord(config)) {
      throw new Error(`${label} at ${siteUrl} returned an invalid configuration.`);
    }
    return config;
  }

  private async resolveDeployment(): Promise<DeploymentUrls> {
    const siteUrl = siteUrlOf(this.backendUrl);
    requireSecureTokenTarget(this.backendUrl);
    requireSecureTokenTarget(siteUrl);

    const backendConfig = await this.fetchConfig(siteUrl, "the Critiqs backend");
    if (typeof backendConfig.protocol !== "number" || backendConfig.protocol < BACKEND_PROTOCOL) {
      throw new Error(`The Critiqs backend at ${this.backendUrl} runs an older protocol version.`);
    }
    if (typeof backendConfig.signInUrl !== "string" || backendConfig.signInUrl.trim() === "") {
      throw new Error(`The Critiqs backend at ${this.backendUrl} did not report a sign-in service URL.`);
    }
    const signInUrl = normalizeUrl(backendConfig.signInUrl.trim());
    requireSecureTokenTarget(signInUrl);

    const signInOrigin = new URL(signInUrl).origin;
    const siteOrigin = new URL(siteUrl).origin;
    const signInConfig =
      signInOrigin === siteOrigin
        ? backendConfig
        : await this.fetchConfig(signInOrigin, "the Critiqs sign-in service");

    if (typeof signInConfig.protocol !== "number" || signInConfig.protocol < SIGN_IN_PROTOCOL) {
      throw new Error(`The Critiqs sign-in service at ${signInUrl} runs an older protocol version.`);
    }
    if (signInConfig.deviceSignIn !== true || signInConfig.deviceSessions !== true) {
      throw new Error(`The Critiqs sign-in service at ${signInUrl} does not support desktop device sign-in.`);
    }

    this.deployment = { backendUrl: this.backendUrl, siteUrl, signInUrl };
    return this.deployment;
  }

  async startDeviceSignIn(): Promise<DesktopAuthState> {
    this.abortActivePoll();
    if (this.session !== null) {
      this.generation += 1;
    }
    const attemptId = this.signInAttemptId;
    const startedGeneration = this.generation;
    const isStillCurrent = () => this.signInAttemptId === attemptId && this.generation === startedGeneration;
    const encryptionAvailable = this.store.isEncryptionAvailable();

    let deployment: DeploymentUrls;
    try {
      deployment = await this.resolveDeployment();
    } catch (error) {
      if (!isStillCurrent()) return this.getPublicState();
      this.emit({ status: "signed-out", encryptionAvailable, error: formatError(error) });
      return this.getPublicState();
    }
    if (!isStillCurrent()) return this.getPublicState();

    const binding: OriginBinding = {
      backend: new URL(deployment.backendUrl).origin,
      site: new URL(deployment.siteUrl).origin,
    };
    const signInOrigin = new URL(deployment.signInUrl).origin;

    let response: Response;
    try {
      response = await sendCredential(this.fetchFn, `${deployment.signInUrl}/auth/device/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepSignedIn: true, backend: binding.backend, site: binding.site }),
      });
    } catch (error) {
      if (!isStillCurrent()) return this.getPublicState();
      this.emit({ status: "signed-out", encryptionAvailable, error: formatError(error) });
      return this.getPublicState();
    }
    if (!isStillCurrent()) return this.getPublicState();

    if (response.status === 429) {
      this.emit({ status: "signed-out", encryptionAvailable, error: "Too many sign-in attempts. Wait a minute and try again." });
      return this.getPublicState();
    }
    if (!response.ok) {
      this.emit({ status: "signed-out", encryptionAvailable, error: `Could not start sign-in (${response.status}).` });
      return this.getPublicState();
    }

    const started: unknown = await response.json().catch(() => null);
    if (!isStillCurrent()) return this.getPublicState();
    if (!isRecord(started)) {
      this.emit({ status: "signed-out", encryptionAvailable, error: "Sign-in service returned an invalid start response." });
      return this.getPublicState();
    }

    const startedShown = reportedShown(started);
    const refusal = approvalRefusal(deployment.signInUrl, binding, startedShown, undefined);
    if (refusal !== null) {
      this.emit({ status: "signed-out", encryptionAvailable, error: refusal });
      return this.getPublicState();
    }

    const userCode = started.userCode;
    const deviceCode = started.deviceCode;
    const expiresIn = typeof started.expiresIn === "number" && Number.isFinite(started.expiresIn) && started.expiresIn > 0
      ? started.expiresIn
      : 600;
    if (typeof userCode !== "string" || !USER_CODE_PATTERN.test(userCode)) {
      this.emit({ status: "signed-out", encryptionAvailable, error: "Sign-in service returned an invalid verification code." });
      return this.getPublicState();
    }
    if (typeof deviceCode !== "string" || deviceCode === "") {
      this.emit({ status: "signed-out", encryptionAvailable, error: "Sign-in service did not return a device code." });
      return this.getPublicState();
    }

    const verificationUrl = `${signInOrigin}/auth/device`;
    const expiresAt = this.now() + expiresIn * 1000;
    const initialInterval = Math.max(1, Number(started.interval) || DEFAULT_DEVICE_INTERVAL_S);
    const controller = new AbortController();
    this.activePoll = controller;

    this.emit({
      status: "awaiting-approval",
      encryptionAvailable,
      prompt: {
        userCode,
        verificationUrl,
        expiresAt,
        backendOrigin: binding.backend,
        siteOrigin: binding.site,
      },
    });

    try {
      await this.openVerificationUrl(verificationUrl);
    } catch {
      // Browser launcher failures still allow entering the code manually.
    }
    if (!isStillCurrent() || this.activePoll !== controller || controller.signal.aborted) {
      return this.getPublicState();
    }

    void this.pollDeviceGrant({
      deployment,
      binding,
      signInOrigin,
      startedShown,
      deviceCode,
      expiresAt,
      initialIntervalSeconds: initialInterval,
      controller,
      startedGeneration,
    });

    return this.getPublicState();
  }

  cancelDeviceSignIn(): DesktopAuthState {
    this.abortActivePoll();
    const encryptionAvailable = this.store.isEncryptionAvailable();
    if (this.state.status === "awaiting-approval") {
      this.emit({ status: "signed-out", encryptionAvailable, error: null });
    }
    return this.getPublicState();
  }

  async getAccessToken({ forceRefresh = false }: { forceRefresh?: boolean } = {}): Promise<string | null> {
    if (this.session === null) return null;
    if (!forceRefresh && this.session.expiresAt - this.now() > REFRESH_SKEW_MS) {
      return this.session.accessToken;
    }
    if (this.refreshInFlight !== null) {
      return await this.refreshInFlight;
    }
    const flight = this.performRefresh(forceRefresh).finally(() => {
      if (this.refreshInFlight === flight) this.refreshInFlight = null;
    });
    this.refreshInFlight = flight;
    return await flight;
  }

  async setDisplayName(name: string): Promise<boolean> {
    const trimmed = name.trim();
    if (trimmed === "" || trimmed.length > 60) return false;
    return await this.setDisplayNameInternal(trimmed, false);
  }

  private async setDisplayNameInternal(trimmed: string, retried: boolean): Promise<boolean> {
    if (this.refreshInFlight !== null) {
      await this.refreshInFlight;
    }
    if (this.session?.nextRefreshToken !== undefined) {
      await this.getAccessToken({ forceRefresh: true });
      if (this.session?.nextRefreshToken !== undefined) {
        return false;
      }
    }
    const current = this.session;
    if (current === null) return false;
    const startedGeneration = this.generation;

    let response: Response;
    try {
      requireSecureTokenTarget(current.signInUrl);
      response = await sendCredential(this.fetchFn, `${current.signInUrl}/auth/profile`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: new URL(current.signInUrl).origin,
        },
        body: JSON.stringify({ refreshToken: current.refreshToken, name: trimmed }),
      });
    } catch {
      return false;
    }

    if (response.status === 401) {
      if (this.refreshInFlight !== null) {
        await this.refreshInFlight;
      }
      if (this.generation !== startedGeneration || this.session === null) {
        return false;
      }
      if (this.session.refreshToken !== current.refreshToken) {
        return retried ? false : await this.setDisplayNameInternal(trimmed, true);
      }
      if (this.session.nextRefreshToken !== undefined) {
        return false;
      }
      this.clearLocalSession("Your sign-in has ended.");
      return false;
    }
    if (!response.ok) return false;
    await this.getAccessToken({ forceRefresh: true });
    return true;
  }

  async signOut(): Promise<DesktopAuthState> {
    const previous = this.session;
    this.generation += 1;
    this.abortActivePoll();
    this.session = null;
    this.store.clear();
    this.emit({ status: "signed-out", encryptionAvailable: this.store.isEncryptionAvailable(), error: null });

    if (previous !== null) {
      const origin = new URL(previous.signInUrl).origin;
      const tokens = [previous.refreshToken];
      if (previous.nextRefreshToken !== undefined && previous.nextRefreshToken !== previous.refreshToken) {
        tokens.push(previous.nextRefreshToken);
      }
      for (const refreshToken of tokens) {
        await this.revokeRefreshToken(previous.signInUrl, origin, refreshToken);
      }
    }

    return this.getPublicState();
  }

  private abortActivePoll(): void {
    this.signInAttemptId += 1;
    if (this.activePoll !== null) {
      this.activePoll.abort();
      this.activePoll = null;
    }
  }

  private clearLocalSession(error: string | null): void {
    this.generation += 1;
    this.session = null;
    this.store.clear();
    this.emit({ status: "signed-out", encryptionAvailable: this.store.isEncryptionAvailable(), error });
  }

  private async revokeRefreshToken(
    signInUrl: string,
    origin: string,
    refreshToken: string,
    onlyIfCurrent = false,
  ): Promise<void> {
    try {
      requireSecureTokenTarget(signInUrl);
      await sendCredential(this.fetchFn, `${signInUrl}/auth/sign-out`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ refreshToken, ...(onlyIfCurrent ? { onlyIfCurrent: true } : {}) }),
      });
    } catch {
      // Best-effort revocation; local credentials are already cleared or discarded.
    }
  }

  private async pollDeviceGrant(params: {
    deployment: DeploymentUrls;
    binding: OriginBinding;
    signInOrigin: string;
    startedShown: ReportedBinding;
    deviceCode: string;
    expiresAt: number;
    initialIntervalSeconds: number;
    controller: AbortController;
    startedGeneration: number;
  }): Promise<void> {
    const { deployment, binding, signInOrigin, startedShown, deviceCode, expiresAt, controller, startedGeneration } = params;
    let intervalSeconds = params.initialIntervalSeconds;
    const isActive = () => !controller.signal.aborted && this.activePoll === controller && this.generation === startedGeneration;
    const finishFailure = (error: string) => {
      if (!isActive()) return;
      this.activePoll = null;
      this.emit({ status: "signed-out", encryptionAvailable: this.store.isEncryptionAvailable(), error });
    };

    for (;;) {
      await this.sleep(intervalSeconds * 1000, controller.signal);
      if (!isActive()) return;
      if (this.now() > expiresAt) {
        finishFailure("The sign-in code expired before it was approved.");
        return;
      }

      let response: Response;
      try {
        response = await sendCredential(this.fetchFn, `${deployment.signInUrl}/auth/device/token`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceCode }),
          signal: controller.signal,
        });
      } catch (error) {
        if (!isActive()) return;
        if (error instanceof RedirectRefusedError) {
          finishFailure(error.message);
          return;
        }
        continue;
      }

      const body: unknown = await response.json().catch(() => null);
      const record = isRecord(body) ? body : {};

      if (response.status === 200 && typeof record.accessToken === "string") {
        const refreshToken = typeof record.refreshToken === "string" && record.refreshToken !== "" ? record.refreshToken : null;
        const mismatch = approvalRefusal(deployment.signInUrl, binding, startedShown, reportedShown(record));
        if (mismatch !== null) {
          if (refreshToken !== null) {
            await this.revokeRefreshToken(deployment.signInUrl, signInOrigin, refreshToken);
          }
          finishFailure(mismatch);
          return;
        }
        if (refreshToken === null) {
          finishFailure("Sign-in service approved without issuing a session refresh token.");
          return;
        }
        if (!isActive()) {
          await this.revokeRefreshToken(deployment.signInUrl, signInOrigin, refreshToken);
          return;
        }

        const nowMs = this.now();
        const expiresAtMs =
          typeof record.expiresAt === "number" && Number.isFinite(record.expiresAt)
            ? record.expiresAt
            : expiryFromToken(record.accessToken, nowMs);
        const sessionEndsAt =
          typeof record.sessionEndsAt === "number" && Number.isFinite(record.sessionEndsAt)
            ? record.sessionEndsAt
            : nowMs + 90 * 24 * 60 * 60_000;
        const reviewer = reviewerFromResponse(record.accessToken, record.reviewer);

        const nextSession: StoredAuthSession = {
          accessToken: record.accessToken,
          refreshToken,
          expiresAt: expiresAtMs,
          sessionEndsAt,
          reviewer,
          signInUrl: deployment.signInUrl,
          backendUrl: deployment.backendUrl,
        };
        const { persisted } = this.store.save(nextSession);
        this.session = nextSession;
        this.activePoll = null;
        this.emit({
          status: "signed-in",
          encryptionAvailable: this.store.isEncryptionAvailable(),
          reviewer: { ...reviewer },
          sessionEndsAt,
          persisted,
        });
        return;
      }

      const errorCode = record.error;
      if (errorCode === "authorization_pending") continue;
      if (errorCode === "slow_down") {
        intervalSeconds = Math.max(intervalSeconds + 5, Number(record.interval) || 0);
        continue;
      }
      if (errorCode === "access_denied") {
        finishFailure("Sign-in was denied in the browser.");
        return;
      }
      if (errorCode === "expired_token") {
        finishFailure("The sign-in code expired before it was approved.");
        return;
      }
      if (errorCode === "invalid_grant") {
        finishFailure("The sign-in approval is no longer valid.");
        return;
      }
      finishFailure(`Sign-in failed (${response.status}).`);
      return;
    }
  }

  private async performRefresh(forceRefresh: boolean): Promise<string | null> {
    const current = this.session;
    if (current === null) return null;
    const startedGeneration = this.generation;
    const signInOrigin = new URL(current.signInUrl).origin;

    const nextRefreshToken = current.nextRefreshToken ?? generateRefreshToken();
    if (current.nextRefreshToken === undefined) {
      const prepared: StoredAuthSession = { ...current, nextRefreshToken };
      this.session = prepared;
      this.store.save(prepared);
    }

    let response: Response;
    try {
      requireSecureTokenTarget(current.signInUrl);
      response = await sendCredential(this.fetchFn, `${current.signInUrl}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: signInOrigin },
        body: JSON.stringify({ refreshToken: current.refreshToken, nextRefreshToken }),
      });
    } catch {
      return forceRefresh || current.expiresAt <= this.now() ? null : current.accessToken;
    }

    if (response.status === 401) {
      if (this.generation === startedGeneration) {
        this.clearLocalSession("Your sign-in has ended. Sign in again.");
      }
      return null;
    }

    if (response.status === 400) {
      if (
        this.generation === startedGeneration &&
        this.session?.refreshToken === current.refreshToken &&
        this.session.nextRefreshToken !== undefined
      ) {
        const { nextRefreshToken: _dropped, ...cleaned } = this.session;
        this.session = cleaned;
        this.store.save(cleaned);
      }
      return forceRefresh || current.expiresAt <= this.now() ? null : current.accessToken;
    }

    const body: unknown = await response.json().catch(() => null);
    if (
      !response.ok ||
      !isRecord(body) ||
      typeof body.accessToken !== "string" ||
      typeof body.refreshToken !== "string"
    ) {
      return forceRefresh || current.expiresAt <= this.now() ? null : current.accessToken;
    }

    if (this.generation !== startedGeneration) {
      await this.revokeRefreshToken(current.signInUrl, signInOrigin, body.refreshToken, true);
      return null;
    }

    const expiresAt =
      typeof body.expiresAt === "number" && Number.isFinite(body.expiresAt)
        ? body.expiresAt
        : expiryFromToken(body.accessToken, this.now());
    const reviewer = reviewerFromResponse(body.accessToken, undefined, current.reviewer);
    const { nextRefreshToken: _spent, ...base } = current;
    const renewed: StoredAuthSession = {
      ...base,
      accessToken: body.accessToken,
      refreshToken: body.refreshToken,
      expiresAt,
      reviewer,
    };
    const { persisted } = this.store.save(renewed);
    this.session = renewed;
    this.emit({
      status: "signed-in",
      encryptionAvailable: this.store.isEncryptionAvailable(),
      reviewer: { ...reviewer },
      sessionEndsAt: renewed.sessionEndsAt,
      persisted,
    });
    return renewed.accessToken;
  }
}
