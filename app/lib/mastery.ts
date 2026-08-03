import type { StoredDocument } from "./documents";

export type QuizAttempt = {
  id: string;
  quizId: string;
  documentId: string;
  documentName: string;
  startedAt: number;
  finishedAt: number;
  correct: number;
  total: number;
  accuracy: number;
  sessionXp: number;
  bestStreak: number;
  topicDeltas?: Record<string, number>;
};

const LOCAL_ATTEMPT_KEY = "lumio-quiz-attempts-v1";

const INTERVAL_DAYS = [0, 1, 2, 4, 7, 14] as const;

function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function clampMastery(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(5, Math.round(value)));
}

function readAttempts(): QuizAttempt[] {
  try {
    const raw = localStorage.getItem(LOCAL_ATTEMPT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as QuizAttempt[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeAttempts(items: QuizAttempt[]) {
  localStorage.setItem(LOCAL_ATTEMPT_KEY, JSON.stringify(items.slice(0, 300)));
}

export function createAttemptId(): string {
  return createId();
}

export async function listAttemptsForDocument(documentId: string): Promise<QuizAttempt[]> {
  return readAttempts()
    .filter((item) => item.documentId === documentId)
    .sort((a, b) => b.finishedAt - a.finishedAt);
}

export async function listRecentAttempts(limit = 20): Promise<QuizAttempt[]> {
  return readAttempts()
    .sort((a, b) => b.finishedAt - a.finishedAt)
    .slice(0, limit);
}

export async function clearAttemptsForDocument(documentId: string): Promise<void> {
  writeAttempts(readAttempts().filter((item) => item.documentId !== documentId));
}

export async function saveAttempt(
  input: Omit<QuizAttempt, "id"> & { id?: string },
): Promise<QuizAttempt> {
  const attempt: QuizAttempt = {
    id: input.id || createId(),
    quizId: input.quizId,
    documentId: input.documentId,
    documentName: input.documentName,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    correct: input.correct,
    total: input.total,
    accuracy: input.accuracy,
    sessionXp: input.sessionXp,
    bestStreak: input.bestStreak,
    topicDeltas: input.topicDeltas,
  };
  const rest = readAttempts().filter((item) => item.id !== attempt.id);
  writeAttempts([attempt, ...rest]);
  return attempt;
}

export function nextReviewAtForMastery(mastery: number, accuracy: number, from = Date.now()): number {
  let level = clampMastery(mastery);
  if (accuracy < 0.5) level = Math.max(0, level - 1);
  else if (accuracy < 0.7) level = Math.max(0, level);
  const days = INTERVAL_DAYS[level] ?? 14;
  return from + days * 24 * 60 * 60 * 1000;
}

function topicScoreDelta(accuracy: number): number {
  if (accuracy >= 0.85) return 1;
  if (accuracy >= 0.7) return 0;
  if (accuracy >= 0.5) return -1;
  return -2;
}

function docScoreDelta(accuracy: number): number {
  if (accuracy >= 0.9) return 1;
  if (accuracy >= 0.75) return 1;
  if (accuracy >= 0.55) return 0;
  if (accuracy >= 0.4) return -1;
  return -1;
}

/** Map question prompts to topics by token overlap; fall back to equal session signal. */
export function mapOutcomesToTopics(
  topics: string[],
  correctPrompts: string[],
  missedPrompts: string[],
): Record<string, number> {
  const deltas: Record<string, number> = {};
  if (topics.length === 0) return deltas;

  for (const topic of topics) {
    deltas[topic] = 0;
  }

  function bestTopic(prompt: string): string | null {
    const words = prompt
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter((w) => w.length > 2);
    let best: string | null = null;
    let bestScore = 0;
    for (const topic of topics) {
      const topicWords = topic
        .toLowerCase()
        .split(/[^a-z0-9\u4e00-\u9fff]+/)
        .filter(Boolean);
      const hit = topicWords.filter((tw) => words.some((w) => w.includes(tw) || tw.includes(w))).length;
      if (hit > bestScore) {
        bestScore = hit;
        best = topic;
      }
    }
    return bestScore > 0 ? best : null;
  }

  let mapped = 0;
  for (const prompt of correctPrompts) {
    const topic = bestTopic(prompt);
    if (topic) {
      deltas[topic] = (deltas[topic] || 0) + 1;
      mapped += 1;
    }
  }
  for (const prompt of missedPrompts) {
    const topic = bestTopic(prompt);
    if (topic) {
      deltas[topic] = (deltas[topic] || 0) - 1;
      mapped += 1;
    }
  }

  if (mapped === 0) {
    const total = correctPrompts.length + missedPrompts.length;
    const accuracy = total > 0 ? correctPrompts.length / total : 0;
    const shared = topicScoreDelta(accuracy);
    for (const topic of topics) {
      deltas[topic] = shared;
    }
  }

  return deltas;
}

export function updateMasteryFromAttempt(
  doc: StoredDocument,
  attempt: Pick<QuizAttempt, "accuracy" | "topicDeltas">,
  topicDeltas?: Record<string, number>,
): Pick<
  StoredDocument,
  "mastery" | "topicMastery" | "lastPracticedAt" | "nextReviewAt" | "practiceCount"
> {
  const accuracy = Math.max(0, Math.min(1, attempt.accuracy));
  const mastery = clampMastery((doc.mastery || 0) + docScoreDelta(accuracy));
  const prevTopics = { ...(doc.topicMastery || {}) };
  const deltas = topicDeltas || attempt.topicDeltas || {};

  for (const topic of doc.keyTopics || []) {
    if (prevTopics[topic] == null) prevTopics[topic] = 0;
  }

  for (const [topic, delta] of Object.entries(deltas)) {
    prevTopics[topic] = clampMastery((prevTopics[topic] || 0) + delta);
  }

  // Ensure all current key topics exist
  for (const topic of doc.keyTopics || []) {
    if (prevTopics[topic] == null) prevTopics[topic] = 0;
  }

  const now = Date.now();
  return {
    mastery,
    topicMastery: prevTopics,
    lastPracticedAt: now,
    nextReviewAt: nextReviewAtForMastery(mastery, accuracy, now),
    practiceCount: (doc.practiceCount || 0) + 1,
  };
}

export function isDue(doc: StoredDocument, now = Date.now()): boolean {
  if (doc.status !== "ready") return false;
  if (!doc.nextReviewAt) return true;
  return doc.nextReviewAt <= now;
}

export function sortDueDocs(docs: StoredDocument[], now = Date.now()): StoredDocument[] {
  return docs
    .filter((doc) => isDue(doc, now))
    .sort((a, b) => {
      const masteryDiff = (a.mastery || 0) - (b.mastery || 0);
      if (masteryDiff !== 0) return masteryDiff;
      const aDue = a.nextReviewAt || 0;
      const bDue = b.nextReviewAt || 0;
      return aDue - bDue;
    });
}

export function sortCoolingDocs(docs: StoredDocument[], now = Date.now()): StoredDocument[] {
  return docs
    .filter((doc) => doc.status === "ready" && doc.nextReviewAt != null && doc.nextReviewAt > now)
    .sort((a, b) => (a.nextReviewAt || 0) - (b.nextReviewAt || 0));
}

export function formatReviewEta(nextReviewAt: number | undefined, now = Date.now()): string {
  if (!nextReviewAt) return "Due now";
  const diff = nextReviewAt - now;
  if (diff <= 0) return "Due now";
  const hours = Math.ceil(diff / (60 * 60 * 1000));
  if (hours < 24) return `In ${hours}h`;
  const days = Math.ceil(hours / 24);
  return `In ${days}d`;
}

export function formatRelativeTime(ts: number, now = Date.now()): string {
  const diff = Math.max(0, now - ts);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "Just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 14) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}
