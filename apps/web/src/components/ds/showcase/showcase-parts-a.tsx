'use client';

import { useState } from 'react';
import { Avatar } from '../avatar';
import { Banner } from '../banner';
import { Button, buttonVariants } from '../button';
import { Card, CardInset } from '../card';
import { Checkbox } from '../checkbox';
import { AgentTag, Chip, Tag } from '../chip';
import { CountBadge } from '../count-badge';
import { DataText } from '../data-text';
import { EmptyState } from '../empty-state';
import { ErrorState } from '../error-state';
import { Field } from '../field';
import { FilterBar } from '../filter-bar';
import { IconButton } from '../icon-button';
import { Input, Textarea } from '../input';
import { Kbd } from '../kbd';
import { ListRow } from '../list-row';
import { PageFrame } from '../page-frame';
import { PageHead } from '../page-head';
import { RowList, RowListItem } from '../row-list';
import { ContextMenu, ContextMenuTrigger, Menu, MenuContent, MenuGroup, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from '../menu';
import { NativeSelect } from '../select';
import { Radio, RadioGroup } from '../radio';
import { SectionHeader } from '../section-header';
import { Skeleton, SkeletonGroup } from '../skeleton';
import { StatusLabel } from '../status-label';
import { TabNav, TabNavLink } from '../tab-nav';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../tabs';
import { BigTabsList, BigTabsTrigger } from '../big-tabs';
import { Slider } from '../slider';
import { Toggle } from '../toggle';
import { ToastCard } from '../toast-card';
import { ToastContainer } from '../toast';
import { Block, Row } from './showcase-layout';

const noop = () => {};
/** story 5242 — 손잡이를 끌거나 방향키로 움직이는 견본 한 줄(값은 이 견본만 가진다) */
function SliderDemo() {
  const [v, setV] = useState(4);
  return <Slider value={v} min={0} max={10} step={2} aria-label="정도" onChange={setV} />;
}

const BUTTON_VARIANTS = ['primary', 'secondary', 'quiet', 'danger'] as const;

/** 변형 하나의 상태 줄 — 목록 `.map` 안에 단추를 직접 두지 않는다(같은 이름 단추가 줄마다 반복되는 꼴을 가드가 막는다). */
function ButtonVariantRow({ variant }: { variant: (typeof BUTTON_VARIANTS)[number] }) {
  return (
    <Row label={variant}>
      <Button variant={variant}>기본</Button>
      <Button variant={variant} disabled>끔</Button>
      <Button variant={variant} loading>불러오는 중</Button>
      <Button variant={variant} size="lg">큰 단추</Button>
      <Button variant={variant} iconStart={<span aria-hidden="true">+</span>}>글 앞 아이콘</Button>
    </Row>
  );
}

/** 부품 견본 ① — 단추 · 표시 · 면 · 입력 · 탐색. */
export function ShowcasePartsA() {
  return (
    <>
      <Block title="Button — 변형 × 상태">
        {BUTTON_VARIANTS.map((v) => <ButtonVariantRow key={v} variant={v} />)}
      </Block>
      <Block title="IconButton — 이름 필수 · 크기 · 주 행동">
        <Row label="quiet">
          <IconButton icon="close" label="닫기" />
          <IconButton icon="close" label="닫기" size="lg" />
          <IconButton icon="close" label="닫기" disabled />
        </Row>
        <Row label="primary">
          <IconButton icon="add" label="새 대화" variant="primary" size="lg" />
          <IconButton icon="add" label="새 대화" variant="primary" size="xl" />
        </Row>
      </Block>
      <Block title="Chip · CountBadge · StatusLabel — 뜻은 글이 싣는다">
        <Row label="Chip">
          {(['neutral', 'needs-hand', 'done', 'failed', 'info', 'action'] as const).map((t) => (
            <Chip key={t} tone={t} dot>{t}</Chip>
          ))}
        </Row>
        <Row label="Chip · DataText (4928 — 한국어 글은 본문 글꼴 · 데이터 조각만 고정폭)">
          <Chip tone="needs-hand" dot>서명 대기</Chip>
          <Chip mono>#4821</Chip>
          <span className="text-ds-small text-ds-ink-3">실행 시각 <DataText>10-02 10:44</DataText> · 토큰 <DataText>1,204</DataText></span>
        </Row>
        <Row label="Tag">
          <Tag>읽기 전용</Tag>
          <AgentTag />
        </Row>
        <Row label="CountBadge">
          <CountBadge count={3} />
          <CountBadge count={120} />
          <CountBadge kind="needs-hand" count={2} label="확인 필요" />
        </Row>
        <Row label="StatusLabel">
          {(['online', 'idle', 'offline', 'working', 'needs-hand', 'failed'] as const).map((s) => (
            <StatusLabel key={s} status={s} label={s} />
          ))}
        </Row>
      </Block>
      <Block title="Avatar — 사람은 동그라미 · 에이전트는 네모">
        <Row>
          <Avatar name="지우" actorType="human" size={32} />
          <Avatar name="개발" actorType="agent" size={32} />
          <Avatar name="개발" actorType="agent" size={32} isWorking presenceStatus="online" />
          <Avatar name={null} label="이름 없음" actorType="human" size={32} />
          <Avatar name="지우" actorType="human" size={18} decorative />
        </Row>
      </Block>
      <Block title="Card · CardInset · SectionHeader · EmptyState">
        <div className="mb-2 grid gap-2 sm:grid-cols-3">
          <Card className="p-3 text-ds-body">기본 카드</Card>
          <Card selected className="p-3 text-ds-body">고른 카드</Card>
          <Card className="flex flex-col items-start gap-2 p-3 text-ds-body"><Chip tone="needs-hand" dot>확인 필요</Chip>확인이 필요한 카드</Card>
        </div>
        <CardInset className="mb-2">abc123 · 카드 안 데이터 칸</CardInset>
        <SectionHeader title="일하는 중" count={<CountBadge count={4} />} />
        <SectionHeader title="끝남" collapsed onToggle={noop} />
        <SectionHeader title="확인 필요" tone="needs-hand" collapsed={false} onToggle={noop} count={<CountBadge kind="needs-hand" count={2} label="확인 필요" />} />
        <EmptyState icon="inbox" title="손댈 일이 없어요" description="에이전트들이 알아서 가고 있어요" action={<Button size="md">일감 보기</Button>} />
      </Block>
      <Block title="한 쪽 틀 — PageFrame · PageHead(제목 없음) · FilterBar · RowList(우클릭 = ⋯ 메뉴 · ↑↓ Enter Esc) · EmptyState inline (4913)">
        <PageFrame width="reading" className="p-0 sm:p-0">
          <PageHead description="이 화면이 무엇을 하는지 한 줄 — 제목은 앱 틀 위 막대에 있어요" actions={<Button variant="primary">주 행동 하나</Button>} />
          <FilterBar aria-label="견본 거르기" collapseLabel="필터" activeCount={1} leading={<Chip tone="action">전체</Chip>} trailing={<Chip>보관됨 보기</Chip>} />
          <RowList aria-label="견본 목록" header={{ title: '구획 제목', trailing: '2' }}>
            <RowListItem
              title="행 제목 — 우클릭해 보세요"
              subtitle="둘째 줄"
              statusMark={<Chip tone="done" dot>끝남</Chip>}
              actions={[{ key: 'open', label: '열기', onSelect: noop }, { key: 'del', label: '지우기', variant: 'danger', separatorBefore: true, onSelect: noop }]}
              actionsLabel="더보기"
              expanded
              onExpandedChange={noop}
              detail={<span className="text-ds-small text-ds-ink-2">행 안 펼침(한 단 올린 면)</span>}
            />
            <div role="listitem"><EmptyState size="inline" title="목록 사이 빈 칸" /></div>
          </RowList>
        </PageFrame>
      </Block>
      <Block title="ListRow — 기본 · 촘촘 · 대화(60) · 고름 · 확인 필요">
        <div className="overflow-hidden rounded-ds-control border border-ds-line">
          <ListRow leading={<Avatar name="개발" actorType="agent" size={32} decorative />} title="결제 수단 두 개 추가" subtitle="PR-4821 · 14:02" trailing={<Chip tone="done" dot>끝남</Chip>} />
          <ListRow density="compact" title="촘촘한 줄" trailing={<Kbd>⌘K</Kbd>} />
          <ListRow density="chat" leading={<Avatar name="개발" actorType="agent" size={32} decorative />} title="대화 목록 줄" subtitle="마지막 말 미리보기 · 14:02" />
          <ListRow selected title="고른 줄" subtitle="aria-current" />
          <ListRow needsHand needsHandLabel="확인 필요" title="승인이 필요해요" trailing={<Button variant="primary">보기</Button>} />
        </div>
      </Block>
      <Block title="Banner — 안내 · 사람이 지금 할 일 · 실패 · 그 밖">
        <div className="flex flex-col gap-1.5">
          <Banner tone="info">새 판이 준비됐어요.</Banner>
          <Banner tone="needs-hand" action={<Button size="md" variant="secondary">보기</Button>}>승인이 필요해요.</Banner>
          <Banner tone="failed" onDismiss={noop}>저장하지 못했어요.</Banner>
          <Banner tone="note">일부만 불러왔어요.</Banner>
        </div>
      </Block>
      <Block title="ErrorState — 영역 전체를 못 그릴 때(EmptyState와 같은 뼈대 · 제목은 잉크 · 색은 아이콘에만) · inline">
        <ErrorState title="일감을 불러오지 못했어요" description="잠시 뒤에 다시 해 주세요" onRetry={noop} />
        <ErrorState size="inline" title="목록 사이 에러 칸" onRetry={noop} />
      </Block>
      <Block title="ToastCard — 오류 · 되돌리기 · 정보">
        <div className="flex flex-col gap-2">
          <ToastCard kind="error" title="저장하지 못했어요" body="잠시 뒤에 다시 해 주세요" onDismiss={noop} />
          <ToastCard kind="undo" title="첨부를 지웠어요" body="아주-긴-파일-이름.pdf" bodySingleLine actionLabel="되돌리기" onAction={noop} onDismiss={noop} />
          <ToastCard kind="info" title="복사했어요" onDismiss={noop} />
        </div>
        <p className="m-0 mb-1 mt-3 text-ds-small text-ds-ink-3">ToastContainer — 쌓기(최신이 맨 아래 · 오래된 것은 위로). 수명 5초(되돌리기 8초)는 제공자 몫이라 견본에서는 닫히지 않는다.</p>
        <ToastContainer
          onDismiss={noop}
          toasts={[
            { id: 'a', title: '저장했어요', type: 'success' },
            { id: 'b', title: '첨부를 지웠어요', body: '아주-긴-파일-이름.pdf', bodySingleLine: true, action: { label: '되돌리기', onClick: noop } },
            { id: 'c', title: '저장하지 못했어요', type: 'error' },
          ]}
        />
      </Block>
      <Block title="Checkbox · Radio · Toggle — 보이는 이름 필수">
        <Row label="Checkbox">
          <Checkbox label="기본" />
          <Checkbox label="고름" defaultChecked />
          <Checkbox label="끔" disabled />
          <Checkbox label="끔 + 고름" disabled defaultChecked />
        </Row>
        <Row label="Radio">
          <RadioGroup aria-label="범위" defaultValue="org" className="flex flex-wrap gap-3">
            <Radio value="org" label="조직 전체" />
            <Radio value="project" label="프로젝트" />
            <Radio value="off" label="끔" disabled />
          </RadioGroup>
        </Row>
        <Row label="Slider">
          <div className="flex w-64 min-w-0 flex-col gap-2">
            <SliderDemo />
            <Slider value={6} min={0} max={10} step={2} aria-label="정도(끔)" disabled onChange={noop} />
          </div>
        </Row>
        <Row label="Toggle">
          <Toggle label="원격 제어" onText="켬" offText="끔" />
          <Toggle label="원격 제어" onText="켬" offText="끔" defaultChecked />
          <Toggle label="원격 제어" onText="켬" offText="끔" disabled />
        </Row>
      </Block>
      <Block title="Input · Textarea · Field · NativeSelect — 기본 · 오류 · 끔">
        <div className="grid gap-2 sm:grid-cols-2">
          <Input aria-label="이름" placeholder="기본" />
          <Input aria-label="이름 오류" aria-invalid defaultValue="형식이 틀려요" />
          <Input aria-label="이름 끔" disabled defaultValue="끔" />
          <NativeSelect aria-label="역할" defaultValue="b"><option value="a">관리자</option><option value="b">구성원</option></NativeSelect>
        </div>
        <Textarea aria-label="메모" className="mt-2" placeholder="여러 줄" />
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <Field label="이메일" hint="회사 메일">{(c) => <Input {...c} />}</Field>
          <Field label="이메일" error="이메일 형식이 아니에요">{(c) => <Input {...c} />}</Field>
        </div>
      </Block>
      <Block title="Tabs · TabNav · Menu · Kbd">
        <Tabs defaultValue="a">
          <TabsList>
            <TabsTrigger value="a">한 칸</TabsTrigger>
            <TabsTrigger value="b">두 칸</TabsTrigger>
            <TabsTrigger value="c" disabled>끔</TabsTrigger>
          </TabsList>
          <TabsContent value="a"><p className="m-0 py-2 text-ds-body text-ds-ink-2">같은 화면 안 칸 갈아 보이기</p></TabsContent>
          <TabsContent value="b"><p className="m-0 py-2 text-ds-body text-ds-ink-2">두 번째 칸</p></TabsContent>
        </Tabs>
        <Tabs defaultValue="a">
          {/* story 5048 T0 ②b — 큰 제목 탭(24 Semibold) */}
          <BigTabsList aria-label="큰 제목 탭">
            <BigTabsTrigger value="a">대화</BigTabsTrigger>
            <BigTabsTrigger value="b">문서</BigTabsTrigger>
          </BigTabsList>
          <TabsContent value="a"><p className="m-0 py-2 text-ds-body text-ds-ink-2">큰 제목이 곧 탭</p></TabsContent>
          <TabsContent value="b"><p className="m-0 py-2 text-ds-body text-ds-ink-2">두 번째 칸</p></TabsContent>
        </Tabs>
        <TabNav aria-label="팀">
          <TabNavLink asChild active><a href="#members">구성원</a></TabNavLink>
          <TabNavLink asChild><a href="#agents">에이전트</a></TabNavLink>
          <TabNavLink asChild><a href="#runs">실행</a></TabNavLink>
        </TabNav>
        <Row>
          <Menu>
            <MenuTrigger className={buttonVariants()}>메뉴 열기</MenuTrigger>
            <MenuContent>
              <MenuGroup>
                <MenuLabel>작업</MenuLabel>
                <MenuItem icon="edit" shortcut={<Kbd>E</Kbd>}>이름 바꾸기</MenuItem>
                <MenuItem>위로</MenuItem>
              </MenuGroup>
              <MenuSeparator />
              <MenuItem variant="danger">삭제</MenuItem>
            </MenuContent>
          </Menu>
          <span className="text-ds-small text-ds-ink-3">단축키 표기:</span>
          <Kbd>⌘</Kbd><Kbd>K</Kbd>
        </Row>
        <Row>
          {/* 우클릭 메뉴 — 같은 Menu 부품(MenuContent · MenuItem)을 마우스 자리에 연다(데스크톱 손길; 같은 항목은 늘 ⋯ 단추에도 있어야 한다). */}
          <ContextMenu>
            <ContextMenuTrigger className="rounded-ds-panel border border-dashed border-ds-line-control px-4 py-3 text-ds-small text-ds-ink-2">여기를 오른쪽 단추로 누르기</ContextMenuTrigger>
            <MenuContent>
              <MenuItem icon="open_in_full">열기</MenuItem>
              <MenuItem icon="download">내려받기</MenuItem>
              <MenuSeparator />
              <MenuItem icon="delete" variant="danger">삭제</MenuItem>
            </MenuContent>
          </ContextMenu>
        </Row>
      </Block>
      <Block title="Skeleton — 불러오는 중(장식 막대 + 읽히는 안내 하나)">
        <SkeletonGroup label="불러오는 중…" className="flex flex-col gap-2">
          <Skeleton variant="text" size="title" className="w-1/3" />
          <Skeleton variant="text" size="body" />
          <Skeleton variant="rect" className="h-ds-row" />
        </SkeletonGroup>
      </Block>
    </>
  );
}
