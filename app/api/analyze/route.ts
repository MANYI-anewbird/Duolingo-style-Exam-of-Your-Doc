import { deepSeekChat, extractJsonObject } from "../../lib/deepseek";
import { base64ToArrayBuffer, extractTextFromBuffer } from "../../lib/extract-text";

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

    const raw = await deepSeekChat(
      [
        {
          role: "system",
          content:
            "You are Lumio, an education librarian and tutor. Analyze study documents and return ONLY valid JSON with keys: category (short subject folder name), summary (2-5 sentences covering the core concepts a learner must master — not authorship or publication details), keyTopics (array of 4-8 teachable concepts/skills from the content). Focus on knowledge inside the material. Ignore authors, citations, and filenames unless the subject itself is bibliographic.",
        },
        {
          role: "user",
          content: `Organize this study material for mastery learning.\n\nDocument content:\n${text}`,
        },
      ],
      { temperature: 0.2, apiKey: body.apiKey },
    );

    const parsed = extractJsonObject<{
      category?: string;
      summary?: string;
      keyTopics?: string[];
    }>(raw);

    const result: AnalyzeResult = {
      category: (parsed.category || "Uncategorized").trim() || "Uncategorized",
      summary: (parsed.summary || "").trim(),
      keyTopics: Array.isArray(parsed.keyTopics)
        ? parsed.keyTopics.map((topic) => String(topic).trim()).filter(Boolean).slice(0, 8)
        : [],
      excerpt: text.slice(0, 16000),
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
