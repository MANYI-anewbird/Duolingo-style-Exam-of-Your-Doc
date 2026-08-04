import type { QuizQuestion, QuizQuestionType } from "./documents";

export type KnowledgeNode = {
  id: string;
  title: string;
  point: string;
  isKey: boolean;
};

export type BankQuestion = QuizQuestion & {
  isKey: boolean;
  knowledgeId?: string;
  everCorrect?: boolean;
  seenCount?: number;
  missCount?: number;
};

export type QuestionBank = {
  documentId: string;
  questions: BankQuestion[];
  createdAt: number;
  updatedAt: number;
};

export type PracticePool = "key" | "all";
export type PracticeCount = 5 | 10 | 15 | "full";
export type PracticeStyle = "all_mcq" | "mixed";

export type PracticeConfig = {
  pool: PracticePool;
  count: PracticeCount;
  style: PracticeStyle;
};

const LOCAL_BANK_KEY = "lumio-question-banks-v1";

function createId(prefix = "k"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function readBanks(): QuestionBank[] {
  try {
    const raw = localStorage.getItem(LOCAL_BANK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as QuestionBank[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeBanks(banks: QuestionBank[]) {
  localStorage.setItem(LOCAL_BANK_KEY, JSON.stringify(banks));
}

export function normalizeKnowledge(
  nodes: Array<Partial<KnowledgeNode> & { title?: string }> | undefined,
): KnowledgeNode[] {
  if (!Array.isArray(nodes)) return [];
  const out: KnowledgeNode[] = [];
  for (const node of nodes) {
    const title = String(node.title || "").trim();
    if (!title) continue;
    out.push({
      id: node.id || createId("k"),
      title,
      point: String(node.point || title).trim(),
      isKey: Boolean(node.isKey),
    });
  }
  return out;
}

export async function getQuestionBank(documentId: string): Promise<QuestionBank | null> {
  return readBanks().find((bank) => bank.documentId === documentId) || null;
}

export async function saveQuestionBank(bank: QuestionBank): Promise<QuestionBank> {
  const next = {
    ...bank,
    updatedAt: Date.now(),
  };
  const rest = readBanks().filter((item) => item.documentId !== bank.documentId);
  writeBanks([next, ...rest]);
  return next;
}

export async function clearQuestionBank(documentId: string): Promise<void> {
  writeBanks(readBanks().filter((bank) => bank.documentId !== documentId));
}

export function bankProgress(bank: QuestionBank | null | undefined): number {
  if (!bank || bank.questions.length === 0) return 0;
  const mastered = bank.questions.filter((q) => q.everCorrect).length;
  return Math.round((mastered / bank.questions.length) * 100);
}

export function bankStats(bank: QuestionBank | null | undefined): {
  total: number;
  keyTotal: number;
  mastered: number;
  keyMastered: number;
  progress: number;
} {
  const questions = bank?.questions || [];
  const key = questions.filter((q) => q.isKey);
  const mastered = questions.filter((q) => q.everCorrect).length;
  const keyMastered = key.filter((q) => q.everCorrect).length;
  return {
    total: questions.length,
    keyTotal: key.length,
    mastered,
    keyMastered,
    progress: questions.length ? Math.round((mastered / questions.length) * 100) : 0,
  };
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function takeUnique(source: BankQuestion[], n: number, used: Set<string>): BankQuestion[] {
  const picked: BankQuestion[] = [];
  for (const item of source) {
    if (picked.length >= n) break;
    if (used.has(item.id)) continue;
    used.add(item.id);
    picked.push(item);
  }
  return picked;
}

/** Key-first ordering for full runs. */
export function orderKeyFirst(questions: BankQuestion[]): BankQuestion[] {
  const key = questions.filter((q) => q.isKey);
  const rest = questions.filter((q) => !q.isKey);
  return [...key, ...rest];
}

/**
 * Build a practice round:
 * - full: entire pool, key-first
 * - sample: 60% never-correct + 20% previously missed + 20% past-correct
 *   fall back new → wrong → past when a bucket is short
 * Within a round, no duplicate ids.
 */
export function samplePracticeRound(
  bank: QuestionBank,
  config: PracticeConfig,
): BankQuestion[] {
  const keyOnly = bank.questions.filter((q) => q.isKey);
  let poolQuestions =
    config.pool === "key" ? keyOnly : [...bank.questions];

  // If key pool is thinner than the requested sample, fill from the full bank.
  if (
    config.pool === "key" &&
    config.count !== "full" &&
    poolQuestions.length > 0 &&
    poolQuestions.length < Number(config.count)
  ) {
    const used = new Set(poolQuestions.map((q) => q.id));
    const fillers = bank.questions.filter((q) => !used.has(q.id));
    poolQuestions = [...poolQuestions, ...fillers];
  }

  if (poolQuestions.length === 0) {
    // Key selected but empty — fall back to all so practice still works.
    if (config.pool === "key" && bank.questions.length > 0) {
      poolQuestions = [...bank.questions];
    } else {
      return [];
    }
  }

  if (config.count === "full") {
    // Full key pool stays key-only; empty key falls back above.
    const fullPool =
      config.pool === "key" && keyOnly.length > 0 ? keyOnly : poolQuestions;
    const typed =
      config.style === "all_mcq"
        ? (() => {
            const mcq = fullPool.filter((q) => q.type === "mcq");
            return mcq.length >= Math.min(3, fullPool.length) ? mcq : fullPool;
          })()
        : fullPool;
    return orderKeyFirst(typed);
  }

  const target = Math.min(Number(config.count), poolQuestions.length);
  const used = new Set<string>();

  const typedPool =
    config.style === "all_mcq"
      ? (() => {
          const mcq = poolQuestions.filter((q) => q.type === "mcq");
          return mcq.length >= Math.min(3, poolQuestions.length)
            ? mcq
            : poolQuestions;
        })()
      : poolQuestions;

  const neverCorrect = shuffle(typedPool.filter((q) => !q.everCorrect));
  const wrongPool = shuffle(
    typedPool.filter((q) => (q.missCount || 0) > 0),
  );
  const pastCorrect = shuffle(typedPool.filter((q) => q.everCorrect));

  let needNew = Math.round(target * 0.6);
  let needWrong = Math.round(target * 0.2);
  let needPast = target - needNew - needWrong;
  if (needPast < 0) needPast = 0;

  // Prefer key items inside each bucket
  const byKeyFirst = (list: BankQuestion[]) =>
    shuffle(list.filter((q) => q.isKey)).concat(shuffle(list.filter((q) => !q.isKey)));

  const picked: BankQuestion[] = [];
  picked.push(...takeUnique(byKeyFirst(neverCorrect), needNew, used));
  picked.push(...takeUnique(byKeyFirst(wrongPool), needWrong, used));
  picked.push(...takeUnique(byKeyFirst(pastCorrect), needPast, used));

  if (picked.length < target) {
    const leftover = byKeyFirst(typedPool.filter((q) => !used.has(q.id)));
    picked.push(...takeUnique(leftover, target - picked.length, used));
  }

  // Soft key-first presentation while keeping mix
  return orderKeyFirst(picked).slice(0, target);
}

export function applySessionToBank(
  bank: QuestionBank,
  outcomes: Array<{ questionId: string; correct: boolean; missed: boolean }>,
): QuestionBank {
  const map = new Map(outcomes.map((item) => [item.questionId, item]));
  const questions = bank.questions.map((question) => {
    const outcome = map.get(question.id);
    if (!outcome) return question;
    return {
      ...question,
      seenCount: (question.seenCount || 0) + 1,
      everCorrect: question.everCorrect || outcome.correct,
      missCount: (question.missCount || 0) + (outcome.missed ? 1 : 0),
    };
  });
  return {
    ...bank,
    questions,
    updatedAt: Date.now(),
  };
}

export function stripBankMeta(questions: BankQuestion[]): QuizQuestion[] {
  return questions.map((question) => ({
    id: question.id,
    type: question.type as QuizQuestionType,
    prompt: question.prompt,
    options: question.options,
    answer: question.answer,
    explanation: question.explanation,
  }));
}

export function createKnowledgeId(): string {
  return createId("k");
}

export function createBankQuestionId(): string {
  return createId("bq");
}
