import { deepSeekChat, extractJsonObject } from "../../lib/deepseek";
import {
  base64ToArrayBuffer,
  chunkTextForAnalysis,
  extractTextFromBuffer,
  truncateText,
} from "../../lib/extract-text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type AnalyzeBody = {
  fileName?: string;
  mimeType?: string;
  text?: string;
  contentBase64?: string;
  apiKey?: string;
};

type AnalyzeResult = {
  category: string;
  summary: string;
  keyTopics: string[];
  excerpt: string;
  note?: string;
};

type PartialAnalysis = {
  category?: string;
  summary?: string;
  keyTopics?: string[];
};

async function analyzeChunk(
  fileName: string,
  chunk: string,
  chunkIndex: number,
  chunkCount: number,
  apiKey?: string,
): Promise<PartialAnalysis> {
  const label =
    chunkCount > 1 ? ` (part ${chunkIndex + 1} of ${chunkCount})` : "";
  const raw = await deepSeekChat(
    [
      {
        role: "system",
        content:
          "You are Lumio, an education librarian and tutor. Analyze study documents and return ONLY valid JSON with keys: category (short subject folder name), summary (2-5 sentences covering the core concepts a learner must master — not authorship or publication details), keyTopics (array of 4-8 teachable concepts/skills from the content). Focus on knowledge inside the material. Ignore authors, citations, and filenames unless the subject itself is bibliographic.",
      },
      {
        role: "user",
        content: `Organize this study material for mastery learning${label}.\nFile: ${fileName}\n\nDocument content:\n${chunk}`,
      },
    ],
    { temperature: 0.2, apiKey },
  );

  return extractJsonObject<PartialAnalysis>(raw);
}

function mergeAnalyses(parts: PartialAnalysis[]): {
  category: string;
  summary: string;
  keyTopics: string[];
} {
  const categories = parts
    .map((part) => (part.category || "").trim())
    .filter(Boolean);
  const categoryCounts = new Map<string, number>();
  for (const category of categories) {
    categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
  }
  let category = "Uncategorized";
  let best = 0;
  for (const [name, count] of categoryCounts) {
    if (count > best) {
      best = count;
      category = name;
    }
  }
  if (category === "Uncategorized" && categories[0]) category = categories[0];

  const summaries = parts
    .map((part) => (part.summary || "").trim())
    .filter(Boolean);
  const summary =
    summaries.length <= 1
      ? summaries[0] || "Core ideas from this material for mastery practice."
      : summaries.map((item, index) => `(${index + 1}) ${item}`).join(" ");

  const topicSet: string[] = [];
  for (const part of parts) {
    const topics = Array.isArray(part.keyTopics) ? part.keyTopics : [];
    for (const topic of topics) {
      const cleaned = String(topic).trim();
      if (!cleaned) continue;
      if (!topicSet.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
        topicSet.push(cleaned);
      }
    }
  }

  return {
    category,
    summary: summary.slice(0, 4000),
    keyTopics: topicSet.slice(0, 8),
  };
}

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as AnalyzeBody;
    const fileName = (body.fileName || "untitled").trim();
    const mimeType = body.mimeType || "application/octet-stream";

    let text = (body.text || "").trim();
    let note: string | undefined;

    if (!text && body.contentBase64) {
      const buffer = base64ToArrayBuffer(body.contentBase64);
      const extracted = await extractTextFromBuffer(buffer, fileName, mimeType);
      text = extracted.text;
      note = extracted.note;
    }

    if (!text) {
      text = `File name: ${fileName}`;
      note = "No extractable text found; analysis uses the file name.";
    }

    const fullText = text;
    const chunks = chunkTextForAnalysis(truncateText(fullText, 42000), 3);
    const parts: PartialAnalysis[] = [];
    for (let i = 0; i < chunks.length; i += 1) {
      parts.push(await analyzeChunk(fileName, chunks[i], i, chunks.length, body.apiKey));
    }

    const merged = mergeAnalyses(parts);
    if (chunks.length > 1) {
      note = [note, `Analyzed in ${chunks.length} parts and merged.`]
        .filter(Boolean)
        .join(" ");
    }

    const result: AnalyzeResult = {
      category: merged.category || "Uncategorized",
      summary: merged.summary,
      keyTopics: merged.keyTopics,
      excerpt: fullText.slice(0, 16000),
      note,
    };

    if (!result.summary) {
      result.summary = `Core ideas from this material for mastery practice.`;
    }

    return Response.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Analysis failed";
    return Response.json({ error: message }, { status: 500 });
  }
}
