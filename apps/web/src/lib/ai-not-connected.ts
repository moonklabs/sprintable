/**
 * story 5164 — «이 서버에는 AI가 연결되어 있지 않아요»: the one answer a server without Vertex credentials gives to every AI button.
 * The server (backend `ai_availability`) refuses at once with code `AI_NOT_CONNECTED` instead of running its queue and failing after a long wait;
 * the screens show ONE sentence (`common.aiNotConnected`) and do not suggest trying again — asking again cannot help.
 */
export const AI_NOT_CONNECTED_CODE = 'AI_NOT_CONNECTED';

/** whether a non-ok response is that refusal (reads a clone — the caller's body stays readable). The BFF envelope carries it as `error.code`; a raw FastAPI body as `detail.code`. */
export async function isAiNotConnected(res: Response): Promise<boolean> {
  if (res.ok) return false;
  try {
    const body = (await res.clone().json()) as { error?: { code?: unknown }; detail?: { code?: unknown }; code?: unknown } | null;
    const code = body?.error?.code ?? body?.detail?.code ?? body?.code;
    return code === AI_NOT_CONNECTED_CODE;
  } catch {
    return false;
  }
}
