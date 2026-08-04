import { aiChat, extractJsonObject } from "../../lib/deepseek";
import type { AiProvider } from "../../lib/deepseek";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type QuizBody = {
  fileName?: string;
  summary?: string;
  excerpt?: string;
  keyTopics?: string[];
  count?: number;
  style?: "all_mcq" | "mixed";
  apiKey?: string;
  provider?: AiProvider;
};

type GeneratedQuestion = {
  type: "mcq" | "fill" | "order";
  prompt: string;
  options?: string[];
  answer: string | string[];
  explanation?: string;
};

const META_PATTERNS =
  /\b(author|authors|writer|written by|who wrote|filename|file name|title of (the )?(paper|article|document)|published|publisher|citation|doi|arxiv|which paper|this document is called|name of the (file|document|paper))\b/i;

export async function POST(request: Request) {
  try {
    const body = (await request.json()) as QuizBody;
    const summary = (body.summary || "").trim();
    const excerpt = (body.excerpt || "").trim();
    const keyTopics = Array.isArray(body.keyTopics) ? body.keyTopics : [];
    const count = [5, 10, 15].includes(Number(body.count)) ? Number(body.count) : 5;
    const style = body.style === "mixed" ? "mixed" : "all_mcq";

    if (!summary && !excerpt) {
      return Response.json(
        { error: "Document has no summary yet. Analyze it first." },
        { status: 400 },
      );
    }

    const typeInstruction =
      style === "all_mcq"
        ? "All questions must be type mcq with exactly 4 plausible options and one correct answer string that exactly matches one option. Wrong options should be common misconceptions, not nonsense."
        : "Mix question types across mcq, fill, and order. For mcq: 4 options and answer matching one option. For fill: test a key term/relationship; answer is the exact concept phrase. For order: steps in a real process/algorithm from the content; answer is the correct ordered array.";

    const raw = await aiChat(
      [
        {
          role: "system",
          content: `You are Lumio, an expert tutor creating mastery checks.

Goal: verify whether the learner fully understands the IDEAS in the material — concepts, mechanisms, relationships, trade-offs, and how to apply them.

Hard rules:
- NEVER ask about authors, writers, filenames, titles, publication year, citations, journals, or document metadata.
- NEVER ask "according to the article/paper/document..." trivia that only tests memory of wording.
- DO ask about definitions in use, cause-effect, compare/contrast, what happens if X, which statement is true, and step order of real processes.
- Prefer application and understanding over recall of obscure names.
- Every question must be answerable from the provided content's knowledge.
- Explanations should teach the concept in 1-2 sentences.

Return ONLY valid JSON:
{"questions":[{"type":"mcq"|"fill"|"order","prompt":"...","options":["..."],"answer":"..."|["..."],"explanation":"..."}]}

Generate exactly ${count} high-quality questions. ${typeInstruction}`,
        },
        {
          role: "user",
          content: `Create a mastery quiz for these learning objectives / topics:
${keyTopics.length ? keyTopics.map((topic) => `- ${topic}`).join("\n") : "- (derive from content)"}

Concept summary (for your understanding):
${summary}

Source content to test mastery of:
${excerpt.slice(0, 16000)}`,
        },
      ],
      { temperature: 0.35, apiKey: body.apiKey, provider: body.provider },
    );

    const parsed = extractJsonObject<{ questions?: GeneratedQuestion[] }>(raw);
    const questions = Array.isArray(parsed.questions) ? parsed.questions : [];
    if (questions.length === 0) {
      throw new Error("Model returned no questions");
    }

    const normalized = questions
      .map((question, index) => {
        const type =
          question.type === "fill" || question.type === "order" ? question.type : "mcq";
        const options = Array.isArray(question.options)
          ? question.options.map((option) => String(option).trim()).filter(Boolean)
          : undefined;
        return {
          id: `q_${index + 1}`,
          type,
          prompt: String(question.prompt || `Question ${index + 1}`).trim(),
          options,
          answer: question.answer,
          explanation: question.explanation
            ? String(question.explanation).trim()
            : undefined,
        };
      })
      .filter((question) => !isMetaQuestion(question))
      .slice(0, count);

    if (normalized.length === 0) {
      throw new Error("Generated questions were too low-quality. Please try again.");
    }

    return Response.json({ questions: normalized });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Quiz generation failed";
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
