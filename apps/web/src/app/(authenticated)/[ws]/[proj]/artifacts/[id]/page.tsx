import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { ArtifactDetailView } from '@/components/canvas/artifact-detail-view';
import { CHAT_RETURN_PARAM, parseChatReturnToken } from '@/lib/chat-return-href';

/**
 * story #2713 — standalone 아티팩트 상세(딥링크 가능). 갤러리(`../page.tsx`)와 동일하게
 * proxy.ts(S1)가 실어 보낸 x-resolved-project-id 를 서버 경계에서 읽어 인가를 상속한다 —
 * 이 라우트가 `[ws]/[proj]` 트리 아래 있는 것 자체가 갤러리와 같은 project-access 계열
 * 게이트를 통과했다는 뜻이라 신규 인가 로직 0. 하단 탭 소속은 mobile-tab-bar.tsx의 fallback
 * 규칙(flow/inbox/chats 외 전부 "more")이 이 하위 경로에도 그대로 적용돼 별도 배선 불요.
 */
export default async function ArtifactDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const h = await headers();
  const projectId = h.get('x-resolved-project-id');
  if (!projectId) notFound();
  const { id } = await params;
  // story 5065 — the chat room (and line) this screen was opened from (`?from=<room>[.<message>]`): used only as exactly that token of ids, anything else is ignored
  const rawFrom = (searchParams ? await searchParams : {})[CHAT_RETURN_PARAM];
  const backTo = parseChatReturnToken(Array.isArray(rawFrom) ? rawFrom[0] : rawFrom);

  // story #4343 — 작성자 이름표(프로젝트 범위)를 받게 URL이 가리키는 프로젝트를 넘긴다(갤러리와 같은 원천).
  return <ArtifactDetailView artifactId={id} projectId={projectId} backTo={backTo} />;
}
