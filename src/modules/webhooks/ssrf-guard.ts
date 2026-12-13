import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { AuthDomainError } from "@/modules/auth";

function parseIpv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    result = (result << 8) | n;
  }
  return result >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = parseIpv4ToInt(ip);
  if (n === null) return true;

  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8
  if (first === 10) return true; // 10.0.0.0/8 RFC1918
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 CGNAT
  if (first === 127) return true; // 127.0.0.0/8 loopback
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 RFC1918
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 RFC1918
  if (first === 192 && second === 0) return true; // 192.0.0.0/16
  if (first === 198 && (second === 18 || second === 19)) return true; // 198.18.0.0/15 benchmark
  if (first >= 224) return true; // multicast & reserved
  return false;
}

function extractMappedIpv4FromIpv6(ip: string): string | null {
  const lower = ip.toLowerCase().trim();
  // Dotted form: ::ffff:127.0.0.1
  const dotted = lower.match(/^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (dotted?.[1]) return dotted[1];

  // Hex form: ::ffff:7f00:0001 or 0:0:0:0:0:ffff:a9fe:a9fe
  const hex = lower.match(/^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
  }
  return null;
}

export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().replace(/^\[|\]$/g, "");
  const version = net.isIP(ip);
  if (version === 0) return true;
  if (version === 4) return isBlockedIpv4(ip);

  // IPv6
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1" || lower === "0:0:0:0:0:0:0:1" || lower === "0:0:0:0:0:0:0:0") {
    return true;
  }

  // IPv4-mapped IPv6 (ex.: ::ffff:127.0.0.1, ::ffff:169.254.169.254)
  const mappedV4 = extractMappedIpv4FromIpv6(lower);
  if (mappedV4) {
    return isBlockedIpv4(mappedV4);
  }

  // ULA fc00::/7, link-local fe80::/10, multicast ff00::/8
  const firstGroup = lower.split(":")[0] || "0";
  const firstHex = parseInt(firstGroup, 16);
  if (Number.isNaN(firstHex)) return true;
  if ((firstHex & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((firstHex & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((firstHex & 0xff00) === 0xff00) return true; // ff00::/8

  return false;
}

export type DnsResolverFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultResolver: DnsResolverFn = async (hostname) => {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
};

export interface ValidatedWebhookTarget {
  url: URL;
  pinnedIp: string;
  pinnedFamily: 4 | 6;
}

export async function validateAndResolveWebhookUrl(
  rawUrl: string,
  resolver: DnsResolverFn = defaultResolver,
): Promise<ValidatedWebhookTarget> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "URL de webhook inválida.");
  }

  if (url.protocol !== "https:") {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Webhooks exigem HTTPS obrigatório.");
  }
  if (url.username || url.password) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "URL de webhook não pode conter credenciais.");
  }

  const host = url.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Destino interno não permitido para webhooks.");
  }

  if (net.isIP(host.replace(/^\[|\]$/g, "")) !== 0) {
    if (isBlockedIpAddress(host)) {
      throw new AuthDomainError(400, "VALIDATION_ERROR", "Endereço IP privado ou reservado bloqueado (anti-SSRF).");
    }
    const clean = host.replace(/^\[|\]$/g, "");
    return { url, pinnedIp: clean, pinnedFamily: net.isIP(clean) === 6 ? 6 : 4 };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await resolver(host);
  } catch {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Não foi possível resolver o host do webhook.");
  }

  if (addresses.length === 0) {
    throw new AuthDomainError(400, "VALIDATION_ERROR", "Host do webhook sem registros DNS válidos.");
  }

  for (const rec of addresses) {
    if (isBlockedIpAddress(rec.address)) {
      throw new AuthDomainError(400, "VALIDATION_ERROR", "Destino DNS aponta para IP privado/reservado (anti-SSRF).");
    }
  }

  const chosen = addresses[0]!;
  return {
    url,
    pinnedIp: chosen.address,
    pinnedFamily: chosen.family === 6 ? 6 : 4,
  };
}

export interface SafeWebhookPostResult {
  statusCode: number;
  responseSnippet: string;
}

/**
 * Envia POST HTTPS fixando o IP já validado (anti-DNS rebinding), revalidando o
 * endereço efetivamente conectado no socket, sem seguir redirecionamentos e com
 * limites estritos de timeout e tamanho de resposta.
 */
export async function sendSsrfSafeWebhookPost(
  rawUrl: string,
  headers: Record<string, string>,
  rawBody: string,
  options: { timeoutMs?: number; maxResponseBytes?: number; resolver?: DnsResolverFn } = {},
): Promise<SafeWebhookPostResult> {
  const target = await validateAndResolveWebhookUrl(rawUrl, options.resolver);
  const timeoutMs = options.timeoutMs ?? 5_000;
  const maxResponseBytes = options.maxResponseBytes ?? 8_192;

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        protocol: "https:",
        hostname: target.url.hostname,
        port: target.url.port ? Number(target.url.port) : 443,
        path: `${target.url.pathname}${target.url.search}`,
        method: "POST",
        headers: {
          ...headers,
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(rawBody, "utf8"),
        },
        lookup: (_hostname, _opts, cb) => {
          cb(null, target.pinnedIp, target.pinnedFamily);
        },
        timeout: timeoutMs,
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        // Redirecionamentos desabilitados por padrão (anti-SSRF redirect bypass)
        if (statusCode >= 300 && statusCode < 400) {
          res.resume();
          reject(new Error(`Webhook redirect blocked (HTTP ${statusCode})`));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total <= maxResponseBytes) {
            chunks.push(chunk);
          }
        });
        res.on("end", () => {
          resolve({
            statusCode,
            responseSnippet: Buffer.concat(chunks).toString("utf8").slice(0, 512),
          });
        });
      },
    );

    req.on("socket", (socket) => {
      socket.on("connect", () => {
        const remote = socket.remoteAddress;
        if (!remote || isBlockedIpAddress(remote)) {
          req.destroy(new Error("Connected destination IP blocked by anti-SSRF revalidation"));
        }
      });
    });

    req.on("timeout", () => {
      req.destroy(new Error("Webhook request timed out"));
    });
    req.on("error", reject);

    req.write(rawBody);
    req.end();
  });
}
