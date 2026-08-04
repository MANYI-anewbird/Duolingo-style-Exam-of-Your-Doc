export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Whether the server has any AI key configured (does not expose the key). */
export async function GET() {
  const ready = Boolean(
    process.env.DEEPSEEK_API_KEY?.trim() ||
      process.env.OPENAI_API_KEY?.trim() ||
      process.env.ANTHROPIC_API_KEY?.trim() ||
      process.env.MOONSHOT_API_KEY?.trim() ||
      process.env.KIMI_API_KEY?.trim(),
  );
  return Response.json({ ready });
}
