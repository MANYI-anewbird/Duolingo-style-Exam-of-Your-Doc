import { aiChat, extractJsonObject } from "../../lib/deepseek";
import type { AiProvider } from "../../lib/deepseek";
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
  provider?: AiProvider;
};

type KnowledgeNodeRaw = {
  title?: string;
  point?: string;
  isKey?: boolean;
};

type AnalyzeResult = {
  category: string;
  summary: string;
  keyTopics: string[];
  knowledge: Array<{ id: string; title: string; point: string; isKey: boolean }>;
  excerpt: string;
  note?: string;
};

type PartialAnalysis = {
  category?: string;
  summary?: string;
  keyTopics?: string[];
  knowledge?: KnowledgeNodeRaw[];
};

async function analyzeChunk(
  fileName: string,
  chunk: string,
  chunkIndex: number,
  chunkCount: number,
  apiKey?: string,
  provider?: AiProvider,
): Promise<PartialAnalysis> {
  const label = chunkCount > 1 ? ` (part ${chunkIndex + 1} of ${chunkCount})` : "";
  const raw = await aiChat(
    [
      {
        role: "system",
        content: `You are Lumio, an education librarian building a useful knowledge tree for mastery learning.

Return ONLY valid JSON with keys:
- category: short subject folder name
- summary: 2-5 sentences on core concepts to master (not authorship/publication trivia)
- knowledge: array of teachable nodes. Each node: { title, point, isKey }
  - title: short concept name
  - point: one clear sentence the learner must understand
  - isKey: true only for the most important concepts (about 30-45% of nodes)
- keyTopics: titles of isKey nodes (for compatibility)

Hard rules:
- Only meaningful concepts, mechanisms, relationships, methods, trade-offs.
- NEVER include trivia like "what paragraph X says", filenames, authors, citations, or wording recall.
- Prefer transferable understanding over document-local trivia.
- Aim for 8-16 knowledge nodes total across the material when possible.`,
      },
      {
        role: "user",
        content: `Build a knowledge tree for mastery${label}.\nFile: ${fileName}\n\nDocument content:\n${chunk}`,
      },
    ],
    { temperature: 0.2, apiKey, provider },
  );

  return extractJsonObject<PartialAnalysis>(raw);
}

function mergeAnalyses(parts: PartialAnalysis[]): {
  category: string;
  summary: string;
  keyTopics: string[];
  knowledge: Array<{ id: string; title: string; point: string; isKey: boolean }>;
} {
  const categories = parts.map((part) => (part.category || "").trim()).filter(Boolean);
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

  const summaries = parts.map((part) => (part.summary || "").trim()).filter(Boolean);
  const summary =
    summaries.length <= 1
      ? summaries[0] || "Core ideas from this material for mastery practice."
      : summaries.map((item, index) => `(${index + 1}) ${item}`).join(" ");

  const knowledgeMap = new Map<string, { title: string; point: string; isKey: boolean }>();
  for (const part of parts) {
    const nodes = Array.isArray(part.knowledge) ? part.knowledge : [];
    for (const node of nodes) {
      const title = String(node.title || "").trim();
      if (!title) continue;
      const key = title.toLowerCase();
      const existing = knowledgeMap.get(key);
      const point = String(node.point || title).trim();
      const isKey = Boolean(node.isKey) || Boolean(existing?.isKey);
      knowledgeMap.set(key, {
        title: existing?.title || title,
        point: point.length >= (existing?.point.length || 0) ? point : existing!.point,
        isKey,
      });
    }
    // fallback from keyTopics
    const topics = Array.isArray(part.keyTopics) ? part.keyTopics : [];
    for (const topic of topics) {
      const title = String(topic).trim();
      if (!title) continue;
      const key = title.toLowerCase();
      if (!knowledgeMap.has(key)) {
        knowledgeMap.set(key, { title, point: title, isKey: true });
      } else {
        const existing = knowledgeMap.get(key)!;
        knowledgeMap.set(key, { ...existing, isKey: true });
      }
    }
  }

  let knowledge = Array.from(knowledgeMap.values()).map((node, index) => ({
    id: `k_${index + 1}`,
    title: node.title,
    point: node.point,
    isKey: node.isKey,
  }));

  // Ensure some key nodes
  const keyCount = knowledge.filter((node) => node.isKey).length;
  if (knowledge.length > 0 && keyCount === 0) {
    knowledge = knowledge.map((node, index) => ({
      ...node,
      isKey: index < Math.max(1, Math.ceil(knowledge.length * 0.35)),
    }));
  }

  knowledge = knowledge.slice(0, 16);
  const keyTopics = knowledge.filter((node) => node.isKey).map((node) => node.title).slice(0, 8);

  return {
    category,
    summary: summary.slice(0, 4000),
    keyTopics,
    knowledge,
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
      parts.push(
        await analyzeChunk(
          fileName,
          chunks[i],
          i,
          chunks.length,
          body.apiKey,
          body.provider,
        ),
      );
    }

    const merged = mergeAnalyses(parts);
    if (chunks.length > 1) {
      note = [note, `Analyzed in ${chunks.length} parts and merged.`].filter(Boolean).join(" ");
    }

    const result: AnalyzeResult = {
      category: merged.category || "Uncategorized",
      summary: merged.summary,
      keyTopics: merged.keyTopics,
      knowledge: merged.knowledge,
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
