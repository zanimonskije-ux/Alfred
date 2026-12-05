import { guard } from "@/lib/auth";
import { deleteMemory, listMemories } from "@/lib/brain";

export const dynamic = "force-dynamic";

export async function GET() {
  const denied = await guard();
  if (denied) return denied;
  return Response.json({ memories: await listMemories() });
}

export async function DELETE(req: Request) {
  const denied = await guard();
  if (denied) return denied;
  const { id } = (await req.json().catch(() => ({}))) as { id?: number };
  if (!id) return Response.json({ error: "bad request" }, { status: 400 });
  await deleteMemory(id);
  return Response.json({ ok: true });
}
