import { base64ToArrayBuffer } from "./base64";

export const MAX_CHARS = 45000;
export const CHUNK_CHARS = 14000;

export function truncateText(text: string, max = MAX_CHARS): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n[Truncated for analysis]`;
}

/** Split long text into up to 3 overlapping-friendly chunks for multi-pass analysis. */
export function chunkTextForAnalysis(text: string, maxChunks = 3, chunkSize = CHUNK_CHARS): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  if (cleaned.length <= chunkSize) return [cleaned];

  const chunks: string[] = [];
  const step = Math.ceil(cleaned.length / maxChunks);
  for (let i = 0; i < maxChunks; i += 1) {
    const start = i * step;
    if (start >= cleaned.length) break;
    const end = Math.min(cleaned.length, start + chunkSize);
    chunks.push(cleaned.slice(start, end));
    if (end >= cleaned.length) break;
  }
  return chunks.length > 0 ? chunks : [cleaned.slice(0, chunkSize)];
}

function isDocx(fileName: string, mimeType: string): boolean {
  const lower = fileName.toLowerCase();
  const type = mimeType.toLowerCase();
  return (
    lower.endsWith(".docx") ||
    type.includes("application/vnd.openxmlformats-officedocument.wordprocessingml.document") ||
    type.includes("application/vnd.ms-word.document.12")
  );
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

  if (isDocx(fileName, mimeType)) {
    try {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ arrayBuffer: buffer });
      const cleaned = String(result.value || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!cleaned) {
        return {
          text: `File name: ${fileName}`,
          note: "DOCX had little extractable text; analysis will rely on the file name.",
        };
      }
      return {
        text: truncateText(cleaned),
        note: cleaned.length > MAX_CHARS ? "DOCX text was truncated for analysis." : undefined,
      };
    } catch {
      return {
        text: `File name: ${fileName}`,
        note: "Could not parse DOCX text; analysis will rely on the file name.",
      };
    }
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

  if (lower.endsWith(".doc") && !lower.endsWith(".docx")) {
    return {
      text: `File name: ${fileName}\nMIME type: ${mimeType || "unknown"}`,
      note: "Legacy .doc is not supported yet. Export to .docx or PDF for better analysis.",
    };
  }

  if (lower.endsWith(".ppt") || lower.endsWith(".pptx") || type.includes("presentation")) {
    return {
      text: `File name: ${fileName}\nMIME type: ${mimeType || "unknown"}`,
      note: "PowerPoint extraction is not supported yet. Export slides to PDF for better analysis.",
    };
  }

  if (type.startsWith("image/")) {
    return {
      text: `File name: ${fileName}\nMIME type: ${mimeType || "unknown"}`,
      note: "Image OCR is not available yet. Upload a PDF or DOCX with selectable text.",
    };
  }

  return {
    text: `File name: ${fileName}\nMIME type: ${mimeType || "unknown"}`,
    note: "This file type has limited text extraction. Classification uses the file name and any available metadata.",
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
