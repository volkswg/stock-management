import "server-only";
import { randomBytes } from "node:crypto";

type BridgeEnvironment = "preview" | "production";

export type OpenClawBridgeConnection = {
  endpoint: URL;
  origin: string;
  token: string;
  environment: BridgeEnvironment;
};

type BridgeSettings = {
  address: string | undefined;
  origin: string | undefined;
  token: string | undefined;
  environment: BridgeEnvironment;
  pathname: string;
  allowProductionQuickTunnel: boolean;
};

export function openClawBridgeConnection({
  address, origin, token, environment, pathname, allowProductionQuickTunnel,
}: BridgeSettings): OpenClawBridgeConnection | undefined {
  if (!address || !origin || !token || !/^[a-f0-9]{64}$/.test(token)) return;

  let endpoint: URL, app: URL;
  try {
    endpoint = new URL(address);
    app = new URL(origin);
  } catch {
    return;
  }
  if (app.protocol !== "https:" || app.origin !== origin || app.port ||
      endpoint.protocol !== "https:" || endpoint.origin === origin || endpoint.pathname !== pathname ||
      endpoint.port || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) return;

  const quickTunnel = /^[a-z0-9-]+\.trycloudflare\.com$/.test(endpoint.hostname);
  if (environment === "preview" && !quickTunnel) return;
  if (environment === "production" && quickTunnel && !allowProductionQuickTunnel) return;
  if (!quickTunnel && (!/^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(endpoint.hostname) ||
      /(?:^|\.)(?:trycloudflare\.com|localhost|local|internal|test|example|invalid)$/.test(endpoint.hostname))) return;

  return { endpoint, origin, token, environment };
}

export function createOpenClawBridgeRequest(
  { endpoint, token }: OpenClawBridgeConnection,
  { challengeHeader, signal, timeoutMs }: { challengeHeader: string; signal: AbortSignal; timeoutMs: number },
) {
  const challenge = randomBytes(16).toString("hex");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);

  return {
    challenge,
    deadline,
    post(body: object) {
      return fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          [challengeHeader]: challenge,
        },
        body: JSON.stringify(body),
        cache: "no-store",
        redirect: "error",
        signal: deadline,
      });
    },
  };
}
