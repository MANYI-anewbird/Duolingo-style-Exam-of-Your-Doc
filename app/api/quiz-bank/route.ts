import { aiChat, extractJsonObject } from "../../lib/deepseek";
import type { AiProvider } from "../../lib/deepseek";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type KnowledgeNode = {
  id?: string;
  title?: string;
  point?: string;
  isKey?: boolean;
};

type BankBody = {
  fileName?: string;
  summary?: string;
  excerpt?: string;
  knowledge?: KnowledgeNode[];
  style?: "all_mcq" | "mixed";
  apiKey?: string;
  provider?: AiProvider;
};

type GeneratedQuestion = {
  type?: "mcq" | "fill" | "order";
  prompt?: string;
  options?: string[];
  answer?: string | string[];
  explanation?: string;
  knowledgeTitle?: string;
  isKey?: boolean;
};

const META_PATTERNS =
  /\b(author|authors|writer|written by|who wrote|filename|file name|title of (the )?(paper|article|document)|published|publisher|citation|doi|arxiv|which paper|this document is called|name of the (file|document|paper)|paragraph\s+\d+|section\s+\d+)\b/i;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as BankBody;
    const summary = (body.summary || "").trim();
    const excerpt = (body.excerpt || "").trim();
    const knowledge = Array.isArray(body.knowledge) ? body.knowledge : [];
    const style = body.style === "mixed" ? "mixed" : "all_mcq";
    const apiKey = body.apiKey;
    const provider = body.provider;

    if (!summary && !excerpt && knowledge.length === 0) {
      return Response.json(
        { error: "Document has no knowledge tree yet. Analyze it first." },
        { status: 400 },
      );
    }

    const nodes = knowledge
      .map((node) => ({
        id: String(node.id || ""),
        title: String(node.title || "").trim(),
        point: String(node.point || "").trim(),
        isKey: Boolean(node.isKey),
      }))
      .filter((node) => node.title);

    const targetCount = Math.max(
      12,
      Math.min(50, nodes.length > 0 ? Math.max(nodes.length * 2, 16) : 20),
    );

    const typeInstruction =
      style === "all_mcq"
        ? "All questions must be type mcq with exactly 4 plausible options and one correct answer string that exactly matches one option."
        : "Mix mcq, fill, and order. For mcq: 4 options. For fill: exact concept phrase. For order: real process steps as ordered array.";

    const knowledgeBlock =
      nodes.length > 0
        ? nodes
            .map(
              (node) =>
                `- [${node.isKey ? "KEY" : "ALL"}] ${node.title}: ${node.point || node.title}`,
            )
            .join("\n")
        : "- (derive meaningful concepts from content)";

    const raw = await aiChat(
      [
        {
          role: "system",
          content: `You are Lumio, building a durable mastery question bank from a knowledge tree.

Goal: each question checks whether the learner understands a useful concept — not document trivia.

Hard rules:
- NEVER ask about authors, filenames, titles, citations, paragraph/section numbers, or wording recall.
- NEVER ask "according to the article..." trivia.
- DO ask definitions-in-use, cause-effect, compare/contrast, what-if, true statements, process order.
- Cover KEY nodes thoroughly; also cover ALL nodes.
- Every question must map to one knowledge title via knowledgeTitle.
- Mark isKey true when the mapped node is KEY.
- Prefer application/understanding over obscure name recall.

Return ONLY valid JSON:
{"questions":[{"type":"mcq"|"fill"|"order","prompt":"...","options":["..."],"answer":"..."|["..."],"explanation":"...","knowledgeTitle":"...","isKey":true|false}]}

Generate about ${targetCount} high-quality questions (aim ${targetCount - 4}-${targetCount + 4}). ${typeInstruction}`,
        },
        {
          role: "user",
          content: `File: ${body.fileName || "untitled"}

Knowledge tree:
${knowledgeBlock}

Concept summary:
${summary}

Source content:
${excerpt.slice(0, 14000)}`,
        },
      ],
      { temperature: 0.35, apiKey, provider },
    );

    const parsed = extractJsonObject<{ questions?: GeneratedQuestion[] }>(raw);
    const questions = Array.isArray(parsed.questions) ? parsed.questions : [];
    if (questions.length === 0) {
      throw new Error("Model returned no questions");
    }

    const titleToNode = new Map(nodes.map((node) => [node.title.toLowerCase(), node]));

    const normalized = questions
      .map((question, index) => {
        const type =
          question.type === "fill" || question.type === "order" ? question.type : "mcq";
        const options = Array.isArray(question.options)
          ? question.options.map((option) => String(option).trim()).filter(Boolean)
          : undefined;
        const knowledgeTitle = String(question.knowledgeTitle || "").trim();
        const matched = knowledgeTitle
          ? titleToNode.get(knowledgeTitle.toLowerCase())
          : undefined;
        const isKey =
          typeof question.isKey === "boolean"
            ? question.isKey
            : Boolean(matched?.isKey);

        return {
          id: `bq_${index + 1}`,
          type,
          prompt: String(question.prompt || `Question ${index + 1}`).trim(),
          options,
          answer: question.answer,
          explanation: question.explanation
            ? String(question.explanation).trim()
            : undefined,
          isKey,
          knowledgeId: matched?.id,
          knowledgeTitle: matched?.title || knowledgeTitle || undefined,
        };
      })
      .filter((question) => question.prompt && !isMetaQuestion(question))
      .slice(0, 60);

    if (normalized.length < 5) {
      throw new Error("Question bank too small. Please retry analysis.");
    }

    // Ensure key coverage if we have key nodes
    const keyNodes = nodes.filter((node) => node.isKey);
    if (keyNodes.length > 0) {
      const hasKeyQ = normalized.some((q) => q.isKey);
      if (!hasKeyQ) {
        for (let i = 0; i < Math.min(normalized.length, keyNodes.length); i += 1) {
          normalized[i] = { ...normalized[i], isKey: true };
        }
      }
    }

    return Response.json({
      questions: normalized,
      stats: {
        total: normalized.length,
        keyTotal: normalized.filter((q) => q.isKey).length,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Question bank generation failed";
    return Response.json({ error: message }, { status: 500 });
  }
}

function isMetaQuestion(question: {
  prompt: string;
  options?: string[];
  explanation?: string;
}): boolean {
  const haystack = [question.prompt, ...(question.options || []), question.explanation || ""].join(
    " ",
  );
  return META_PATTERNS.test(haystack);
}
