// story 5064 (K4 · W2) — 만들기 화면 라우트 로딩: 도착 화면과 같은 틀 + 위 막대 제목 폴백(card-templates/loading.tsx와 같은 꼴).
import { RouteTopBarFallback } from '@/components/nav/flat-tab-top-bar';
import { OrgScreenLoading } from '@/components/organization/org-screen-loading';

export default function Loading() {
  return (
    <>
      <RouteTopBarFallback route="organization/card-templates/builder" />
      <OrgScreenLoading />
    </>
  );
}
