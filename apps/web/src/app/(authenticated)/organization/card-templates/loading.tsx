// story 5064 (K4) — «카드 템플릿» 라우트 로딩: 도착 화면과 같은 틀 + 위 막대 제목 폴백(story #4326 방식 · organization/events/loading.tsx와 같은 꼴).
import { RouteTopBarFallback } from '@/components/nav/flat-tab-top-bar';
import { OrgScreenLoading } from '@/components/organization/org-screen-loading';

export default function Loading() {
  return (
    <>
      <RouteTopBarFallback route="organization/card-templates" />
      <OrgScreenLoading />
    </>
  );
}
