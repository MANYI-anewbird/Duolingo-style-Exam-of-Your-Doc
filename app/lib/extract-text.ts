import { base64ToArrayBuffer } from "./base64";

const MAX_CHARS = 45000;

export function truncateText(text: string, max = MAX_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[Truncated for analysis]`;
}

export async function extractTextFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  mimeType: string,
): Promise<{ text: string; note?: string }> {
  const lower = fileName.toLowerCase();
  const type = mimeType.toLowerCase();

  if (
    type.startsWith("text/") ||
    lower.endsWith(".txt") ||
    lower.endsWith(".md") ||
    lower.endsWith(".markdown") ||
    lower.endsWith(".csv") ||
    lower.endsWith(".json")
  ) {
    return { text: truncateText(decodeText(buffer)) };
  }

  if (type.includes("pdf") || lower.endsWith(".pdf")) {
    try {
      const { extractText } = await import("unpdf");
      const result = await extractText(new Uint8Array(buffer), { mergePages: true });
      const text = Array.isArray(result.text) ? result.text.join("\n") : String(result.text || "");
      const cleaned = text.replace(/\s+/g, " ").trim();
      if (!cleaned) {
        return {
          text: `File name: ${fileName}`,
          note: "PDF had little extractable text; analysis will rely on the file name.",
        };
      }
      return { text: truncateText(cleaned) };
    } catch {
      return {
        text: `File name: ${fileName}`,
        note: "Could not parse PDF text; analysis will rely on the file name.",
      };
    }
  }

  return {
    text: `File name: ${fileName}\nMIME type: ${mimeType || "unknown"}`,
    note: "This file type has limited text extraction in v1. Classification uses the file name and any available metadata.",
  };
}

function decodeText(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(buffer);
  } catch {
    return "";
  }
}

export { base64ToArrayBuffer };
