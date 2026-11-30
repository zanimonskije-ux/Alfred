/** Turns a stored `data:image/...;base64,...` string into a binary image response. */
export function dataUrlResponse(dataUrl: string | null | undefined) {
  if (!dataUrl) return new Response("not found", { status: 404 });
  const m = dataUrl.match(/^data:(image\/[\w+.-]+);base64,([\s\S]*)$/);
  if (!m) return new Response("bad image", { status: 500 });
  return new Response(Buffer.from(m[2], "base64"), {
    headers: { "content-type": m[1], "cache-control": "no-store" },
  });
}
