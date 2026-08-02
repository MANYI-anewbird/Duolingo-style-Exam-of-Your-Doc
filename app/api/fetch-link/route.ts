import { truncateText } from "../../lib/extract-text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 2_000_000;
const FETCH_TIMEOUT_MS = 12_000;

type FetchLinkBody = {
  url?: string;
};

function isPrivateHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "0.0.0.0" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  // IPv4 literal checks
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const parts = ipv4.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return true;
    const [a, b] = parts;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }

  // Basic IPv6 local/link-local
  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80")) {
    return true;
  }

  return false;
}

function normalizeUrl(raw: string): URL {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Paste a link first");
  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withProtocol);
  } catch {
    throw new Error("That doesn’t look like a valid link");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Only http and https links are supported");
  }
  if (isPrivateHostname(parsed.hostname)) {
    throw new Error("That link can’t be imported");
  }
  return parsed;
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => {
      const n = Number(code);
      return Number.isFinite(n) ? String.fromCharCode(n) : "";
    });
}

function extractFromHtml(html: string, fallbackTitle: string): { title: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const ogTitleMatch = html.match(
    /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["'][^>]*>/i,
  ) || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["'][^>]*>/i);

  const title = decodeHtmlEntities(
    (ogTitleMatch?.[1] || titleMatch?.[1] || fallbackTitle)
      .replace(/\s+/g, " ")
      .trim() || fallbackTitle,
  );

  let cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ");

  const articleMatch = cleaned.match(/<article[\s\S]*?<\/article>/i);
  if (articleMatch) cleaned = articleMatch[0];
  else {
    const mainMatch = cleaned.match(/<main[\s\S]*?<\/main>/i);
    if (mainMatch) cleaned = mainMatch[0];
  }

  const text = decodeHtmlEntities(
    cleaned
      .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|br|tr|section|header|footer)>/gi, "\n")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+\n/g, "\n")
      .replace(/\n\s+/g, "\n")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim(),
  );

  return { title, text };
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as FetchLinkBody;
    const url = normalizeUrl(body.url || "");

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

    let response: Response;
    try {
      response = await fetch(url.toString(), {
        method: "GET",
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "User-Agent": "LumioLinkBot/1.0 (+https://lumio.app)",
          Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8",
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (!response.ok) {
      throw new Error(`Couldn’t open that link (${response.status})`);
    }

    const finalUrl = new URL(response.url || url.toString());
    if (isPrivateHostname(finalUrl.hostname)) {
      throw new Error("That link can’t be imported");
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > MAX_BYTES) {
      throw new Error("That page is too large to import");
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > MAX_BYTES) {
      throw new Error("That page is too large to import");
    }

    const raw = buffer.toString("utf8");
    let title = finalUrl.hostname;
    let text = "";

    if (contentType.includes("application/json")) {
      title = `JSON · ${finalUrl.hostname}`;
      text = raw;
    } else if (contentType.includes("text/plain") || contentType.includes("markdown")) {
      title = finalUrl.pathname.split("/").filter(Boolean).pop() || finalUrl.hostname;
      text = raw;
    } else if (
      contentType.includes("text/html") ||
      contentType.includes("application/xhtml") ||
      raw.trimStart().startsWith("<")
    ) {
      const extracted = extractFromHtml(raw, finalUrl.hostname);
      title = extracted.title.slice(0, 120);
      text = extracted.text;
    } else {
      throw new Error("This link type isn’t supported yet. Try an article or text page.");
    }

    const cleaned = text.replace(/\s+/g, " ").trim();
    if (cleaned.length < 80) {
      throw new Error("Couldn’t find enough readable text on that page");
    }

    const bodyText = truncateText(
      `Source: ${finalUrl.toString()}\nTitle: ${title}\n\n${text}`,
    );

    return Response.json({
      url: finalUrl.toString(),
      title,
      text: bodyText,
      mimeType: "text/plain",
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.name === "AbortError"
          ? "Timed out while opening that link"
          : error.message
        : "Couldn’t import that link";
    return Response.json({ error: message }, { status: 400 });
  }
}
