import { guard } from "@/lib/auth";
import { approveTask, rejectTask } from "@/lib/tasks";

export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const denied = await guard();
  if (denied) return denied;
  const { id } = await ctx.params;
  const { action } = (await req.json().catch(() => ({}))) as { action?: string };
  try {
    if (action === "approve") return Response.json({ task: await approveTask(Number(id)) });
    if (action === "reject") return Response.json({ task: await rejectTask(Number(id)) });
    return Response.json({ error: "bad action" }, { status: 400 });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "error" }, { status: 400 });
  }
}
