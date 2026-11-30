// story 5064 (K4) — the BUILDER screen as a still picture (the «시안»): the real DS parts (Button · Chip · Banner · Icon) and the real card part (`BlockCard`) laid out as the screen an organisation admin builds a chat template on.
// One markup per page; the page is responsive by CSS only (three columns on a wide window, one column on a phone) and the light / dark switch is CSS (the page builder `artifact/build-5064.cjs` makes the static HTML).
// Words follow the confirmed vocabulary table (doc 13617cde): common product words, no translated-sounding words, one word for one meaning (테스트 · 스토리 · 완료 · 진행 중 …). The words the table does not have are
// listed in the report as «새 낱말»: 템플릿 · 변수 · 필수 / 선택 · 블록 추가 · 카드 구성 · 구분선 · 체크리스트 · 지표 · 수정 필요 · 보기 전용 · 보내는 형식 · 마우스 · 키보드.
// (PO review 11-30: no empty band under a head · the phone shows the composition first and opens «블록 추가» from a button · one word for one action (열기) · desktop hands: double-click · right-click menu · drag · ⌘S · Delete.)
import React from 'react';
import { BlockCard } from '../../src/components/chat/blocks/block-card';
import { Banner } from '../../src/components/ds/banner';
import { Button } from '../../src/components/ds/button';
import { Chip } from '../../src/components/ds/chip';
import { Icon, type IconName } from '../../src/components/ds/icon';
import type { ChatBlockV2 } from '../../src/components/chat/blocks/block-types';

const h = React.createElement;

/** `{{variable}}` drawn as a chip: the admin picks a variable from the list, never types braces */
function VarChip({ name }: { name: string }) {
  return <Chip tone="action" mono icon="function">{name}</Chip>;
}

type Part = string | { v: string };
const P = (...p: Part[]) => p;

interface Row { label: string; value: Part[] }
interface Block { icon: IconName; kind: string; rows: Row[]; falls?: string }

const CANVAS: Block[] = [
  { icon: 'title', kind: '제목', rows: [{ label: '제목', value: P({ v: 'title' }) }] },
  { icon: 'tune', kind: '상태', rows: [{ label: '상태', value: P({ v: 'state' }) }], falls: '변수 «state»가 비어 있으면 이 블록은 카드에서 빠져요' },
  { icon: 'description', kind: '본문', rows: [{ label: '본문', value: P('이유: ', { v: 'why' }) }], falls: '변수 «why»가 비어 있으면 이 블록은 카드에서 빠져요' },
  { icon: 'checklist', kind: '진행 상황', rows: [{ label: '항목', value: P({ v: 'items' }) }], falls: '변수 «items»가 비어 있으면 이 블록은 카드에서 빠져요' },
];

const PALETTE: { group: string; items: { icon: IconName; name: string; hint: string }[] }[] = [
  { group: '텍스트', items: [{ icon: 'title', name: '제목', hint: '카드 제목' }, { icon: 'description', name: '본문', hint: '문단' }, { icon: 'format_quote', name: '작은 글', hint: '맨 아래 작은 글' }, { icon: 'code', name: '코드', hint: '모양 그대로 · 복사' }, { icon: 'unfold_more', name: '자세히 보기', hint: '접어 두는 긴 글' }] },
  { group: '정보', items: [{ icon: 'view_list', name: '칸', hint: '이름 · 값 쌍' }, { icon: 'table', name: '표', hint: '행과 열' }, { icon: 'remove', name: '구분선', hint: '영역 나눔' }, { icon: 'bar_chart', name: '지표', hint: '큰 숫자와 변화' }] },
  { group: '진행', items: [{ icon: 'checklist', name: '진행 상황', hint: '항목별 상태' }, { icon: 'play_arrow', name: '단계', hint: '시간순 단계' }, { icon: 'check_box', name: '체크리스트', hint: '통과 · 실패' }, { icon: 'tune', name: '상태', hint: '상태 한 단어' }, { icon: 'arrow_forward', name: '다음 단계', hint: '누가 · 무엇을' }] },
  { group: '결정', items: [{ icon: 'radio_button_checked', name: '선택지', hint: '하나 고르기' }, { icon: 'ads_click', name: '단추', hint: '눌러서 응답' }] },
];

const VARS = [
  { name: 'title', kind: '글', req: true, hint: '릴리스 이름 한 줄' },
  { name: 'state', kind: '선택', req: false, hint: '진행 중 · 완료' },
  { name: 'why', kind: '글', req: false, hint: '배포한 이유' },
  { name: 'items', kind: '목록', req: false, hint: '항목 {이름 · 상태}' },
];

const FULL: ChatBlockV2[] = [
  { type: 'header', text: 'v1.2 릴리스' } as ChatBlockV2,
  { type: 'status', state: 'done' } as ChatBlockV2,
  { type: 'text', text: '이유: 고객 요청이 가장 많았어요' } as ChatBlockV2,
  { type: 'progress', items: [{ label: 'API 정리', status: 'done' }, { label: '화면 연결', status: 'active', percent: 60 }, { label: '문서', status: 'pending' }] } as ChatBlockV2,
];
const REQ_ONLY: ChatBlockV2[] = [{ type: 'header', text: 'v1.2 릴리스' } as ChatBlockV2];

function Section({ title, hint, children, className }: { title: string; hint?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={`flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3 ${className ?? ''}`}>
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="m-0 text-ds-body font-semibold text-ds-ink">{title}</h3>
        {hint ? <p className="m-0 text-ds-small text-ds-ink-3">{hint}</p> : null}
      </div>
      {children}
    </section>
  );
}

function Words({ parts }: { parts: Part[] }) {
  return <span className="flex min-w-0 flex-wrap items-center gap-1 text-ds-body text-ds-ink">{parts.map((p, i) => (typeof p === 'string' ? <span key={i}>{p}</span> : <VarChip key={i} name={p.v} />))}</span>;
}

function CanvasBlock({ b, n, last }: { b: Block; n: number; last: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface-high p-3">
      <div className="flex min-w-0 items-center gap-2">
        <Icon name="drag_indicator" className="shrink-0 text-ds-ink-3" />
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-ds-surface-sunk text-ds-small text-ds-ink-2">{n}</span>
        <Icon name={b.icon} className="shrink-0 text-ds-ink-2" />
        <span className="min-w-0 flex-1 text-ds-body font-semibold text-ds-ink">{b.kind}</span>
        <Button variant="quiet" aria-label="위로 이동" className="size-ds-touch shrink-0 p-0"><Icon name="expand_less" /></Button>
        <Button variant="quiet" aria-label="아래로 이동" className="size-ds-touch shrink-0 p-0" disabled={last}><Icon name="expand_more" /></Button>
        <Button variant="quiet" aria-label="삭제" className="size-ds-touch shrink-0 p-0"><Icon name="delete" /></Button>
      </div>
      {b.rows.map((r) => (
        <div key={r.label} className="flex min-w-0 flex-col gap-1">
          <span className="text-ds-small text-ds-ink-3">{r.label}</span>
          <div className="flex min-h-ds-touch min-w-0 items-center rounded-ds-control border border-ds-line-control bg-ds-surface px-3 py-1"><Words parts={r.value} /></div>
        </div>
      ))}
      {b.falls ? <p className="m-0 flex min-w-0 items-center gap-1.5 text-ds-small text-ds-ink-3"><Icon name="info" size={14} className="shrink-0" />{b.falls}</p> : null}
    </div>
  );
}

function Palette() {
  return (
    <Section className="hidden lg:flex" title="블록 추가" hint="누르거나 카드 구성으로 끌어다 놓아요 — 채팅 카드가 지원하는 블록만 보여요">
      <div className="flex min-w-0 flex-col gap-3">
        {PALETTE.map((g) => (
          <div key={g.group} className="flex min-w-0 flex-col gap-1">
            <span className="text-ds-small font-semibold text-ds-ink-3">{g.group}</span>
            <div className="grid min-w-0 gap-1 sm:grid-cols-2 lg:grid-cols-1">
              {g.items.map((it) => (
                <Button key={it.name} variant="secondary" className="h-auto min-h-ds-touch w-full min-w-0 justify-start gap-2 whitespace-normal px-3 py-1.5 text-left font-normal">
                  <Icon name={it.icon} className="shrink-0 text-ds-ink-2" />
                  <span className="flex min-w-0 flex-col"><span className="text-ds-body text-ds-ink">{it.name}</span><span className="text-ds-small text-ds-ink-3">{it.hint}</span></span>
                  <Icon name="add" className="ml-auto shrink-0 text-ds-ink-3" />
                </Button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Section>
  );
}

/** the phone: «블록 추가» is a button under the composition that opens the list (a folded part) — the list never stands above the card being built */
function PhoneAdd() {
  return (
    <details className="lg:hidden">
      <summary className="flex min-h-ds-touch cursor-pointer list-none items-center justify-center gap-1.5 rounded-ds-control border border-ds-line-control bg-ds-surface-sunk px-4 text-ds-body font-medium text-ds-ink"><Icon name="add" />블록 추가</summary>
      <div className="mt-2 flex min-w-0 flex-col gap-2">
        {PALETTE.map((g) => (
          <div key={g.group} className="flex min-w-0 flex-col gap-1">
            <span className="text-ds-small font-semibold text-ds-ink-3">{g.group}</span>
            <div className="grid min-w-0 grid-cols-2 gap-1">
              {g.items.map((it) => (
                <Button key={it.name} variant="secondary" className="h-auto min-h-ds-touch w-full min-w-0 justify-start gap-2 whitespace-normal px-3 py-1.5 text-left font-normal"><Icon name={it.icon} className="shrink-0 text-ds-ink-2" /><span className="min-w-0 text-ds-body text-ds-ink">{it.name}</span></Button>
              ))}
            </div>
          </div>
        ))}
      </div>
    </details>
  );
}

function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="rounded-ds-control border border-ds-line-control bg-ds-surface-sunk px-1.5 font-mono text-ds-mono-md text-ds-ink">{children}</kbd>;
}

/** the desktop hands (a Mac app): what the mouse and the keyboard do on this screen */
function Hands({ where }: { where: 'builder' | 'list' }) {
  const rows: [React.ReactNode, string][] = where === 'builder'
    ? [['끌기', '카드 구성의 블록은 왼쪽 손잡이로 끌어 순서를 바꿔요 · 블록 추가에서 끌어다 놓아도 돼요'], [<Kbd key="s">⌘S</Kbd>, '저장'], [<Kbd key="d">Delete</Kbd>, '선택한 블록 삭제'], [<Kbd key="u">⌘↑ ⌘↓</Kbd>, '선택한 블록을 위 · 아래로 이동']]
    : [['더블클릭', '템플릿을 열어요'], ['오른쪽 클릭', '메뉴가 열려요 — 열기 · 복제 · 삭제']];
  return (
    <Section className="hidden sm:flex" title="마우스 · 키보드" hint="맥 앱에서 쓰는 마우스 · 키보드 동작이에요">
      <div className="flex min-w-0 flex-col gap-1.5">
        {rows.map(([k, v], i) => <div key={i} className="flex min-w-0 items-start gap-3 text-ds-small"><span className="w-24 shrink-0 text-ds-ink">{k}</span><span className="min-w-0 text-ds-ink-2 [overflow-wrap:anywhere]">{v}</span></div>)}
      </div>
      {where === 'list' ? (
        <div className="flex w-48 min-w-0 flex-col rounded-ds-control border border-ds-line bg-ds-surface-raised p-1 text-ds-body text-ds-ink">
          {['열기', '복제', '삭제'].map((m) => <span key={m} className="rounded-ds-control px-3 py-1.5">{m}</span>)}
        </div>
      ) : null}
    </Section>
  );
}

function VarsTable() {
  return (
    <Section title="변수" hint="에이전트가 채우는 값이에요. 블록 안에서 골라 넣어요 — 중괄호를 직접 입력하지 않아도 돼요">
      <div className="flex min-w-0 flex-col gap-1.5">
        {VARS.map((s) => (
          <div key={s.name} className="flex min-w-0 flex-wrap items-center gap-2 rounded-ds-control border border-ds-line bg-ds-surface-high px-3 py-2">
            <VarChip name={s.name} />
            <span className="text-ds-small text-ds-ink-2">{s.kind}</span>
            {s.req ? <Chip tone="needs-hand" dot>필수</Chip> : <span className="text-ds-small text-ds-ink-3">선택</span>}
            <span className="min-w-0 flex-1 text-ds-small text-ds-ink-3 [overflow-wrap:anywhere]">{s.hint}</span>
          </div>
        ))}
        <Button variant="secondary" className="self-start"><Icon name="add" />변수 추가</Button>
      </div>
    </Section>
  );
}

function Preview() {
  return (
    <Section title="미리 보기" hint="저장하면 채팅 방에 이렇게 표시돼요 — 변수를 모두 채운 경우와 필수 변수만 채운 경우를 모두 검사해요">
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-ds-small font-semibold text-ds-ink-3"><Icon name="visibility" size={14} />변수를 모두 채웠을 때</span>
          <BlockCard blocks={FULL} frame={{ icon: 'rocket_launch' }} />
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <span className="flex items-center gap-1.5 text-ds-small font-semibold text-ds-ink-3"><Icon name="visibility" size={14} />필수 변수만 채웠을 때 (빈 변수가 든 블록은 빠져요)</span>
          <BlockCard blocks={REQ_ONLY} frame={{ icon: 'rocket_launch' }} />
        </div>
      </div>
    </Section>
  );
}

function CallShape() {
  return (
    <Section title="에이전트가 보내는 형식" hint="저장하면 에이전트는 템플릿 이름과 값만 보내요 — 카드는 서버가 만들어요">
      <pre className="m-0 whitespace-pre-wrap rounded-ds-control border border-ds-line bg-ds-surface-sunk p-3 font-mono text-ds-mono-md text-ds-ink [overflow-wrap:anywhere]">{'preset: "org.release_note"\nvalues: {\n  "title": "v1.2 릴리스",\n  "why": "고객 요청이 가장 많았어요",\n  "items": [{ "label": "API 정리", "status": "done" }]\n}'}</pre>
      <p className="m-0 text-ds-small text-ds-ink-3">같은 방식으로 카드 업데이트와 수정 표시도 쓸 수 있어요. 에이전트는 목록 도구로 템플릿 이름과 변수를 먼저 확인해요.</p>
    </Section>
  );
}

function BuilderHead({ readOnly }: { readOnly?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-ds-small text-ds-ink-3">조직 설정 › 카드 템플릿</span>
          <h2 className="m-0 text-ds-card-title font-semibold text-ds-ink">릴리스 노트 <span className="font-mono text-ds-mono-md text-ds-ink-3">org.release_note</span></h2>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {readOnly ? <Chip icon="lock">보기 전용 — 조직 관리자만 만들고 수정할 수 있어요</Chip> : <><Button variant="quiet">취소</Button><Button variant="primary"><Icon name="save" />저장</Button></>}
        </div>
      </div>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[220px_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-1"><span className="text-ds-small font-semibold text-ds-ink">이름</span><div className="flex min-h-ds-touch items-center rounded-ds-control border border-ds-line-control bg-ds-surface px-3 text-ds-body text-ds-ink">릴리스 노트</div></div>
        <div className="flex min-w-0 flex-col gap-1"><span className="text-ds-small font-semibold text-ds-ink">용도 <span className="font-normal text-ds-ink-3">(에이전트가 읽어요)</span></span><div className="flex min-h-ds-touch items-center rounded-ds-control border border-ds-line-control bg-ds-surface px-3 text-ds-body text-ds-ink [overflow-wrap:anywhere]">릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지</div></div>
      </div>
    </div>
  );
}

function PageA() {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <BuilderHead />
      <Banner tone="info">검사 통과 — 변수를 모두 채운 경우와 필수 변수만 채운 경우 모두 카드로 표시할 수 있어요. 저장할 수 있어요.</Banner>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[250px_minmax(0,1fr)_minmax(0,390px)]">
        <Palette />
        <div className="flex min-w-0 flex-col gap-4">
          <Section title="카드 구성" hint="위에서 아래 순서로 카드에 표시돼요. 값이 비어 있는 변수가 든 블록은 빠져요">
            <div className="flex min-w-0 flex-col gap-2">{CANVAS.map((b, i) => <CanvasBlock key={i} b={b} n={i + 1} last={i === CANVAS.length - 1} />)}</div>
            <PhoneAdd />
          </Section>
          <VarsTable />
        </div>
        <div className="flex min-w-0 flex-col gap-4"><Preview /><CallShape /><Hands where="builder" /></div>
      </div>
    </div>
  );
}

const FORMS = [
  { name: 'release_note', title: '릴리스 노트', about: '릴리스를 배포했을 때 무엇이 나갔고 왜 배포했는지', vars: 4, blocks: 4, by: '윤재 · 11-30 16:20', broken: false },
  { name: 'incident_note', title: '장애 보고', about: '장애가 났을 때의 영향 · 원인 · 대응', vars: 6, blocks: 5, by: '윤재 · 11-28 10:02', broken: true },
  { name: 'weekly_wrap', title: '주간 정리', about: '한 주를 마치며 한 일 · 막힌 일 · 다음 주 계획', vars: 5, blocks: 6, by: '페드루 · 11-27 18:40', broken: false },
];

function PageB() {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5"><span className="text-ds-small text-ds-ink-3">조직 설정</span><h2 className="m-0 text-ds-card-title font-semibold text-ds-ink">카드 템플릿</h2></div>
        <Button variant="primary"><Icon name="add" />새 템플릿</Button>
      </div>
      <p className="m-0 text-ds-small text-ds-ink-3">조직에서 자주 쓰는 카드를 템플릿으로 만들어 두면 에이전트는 이름과 값만 보내요. 기본 템플릿 23개는 항상 쓸 수 있어요.</p>
      <div className="flex min-w-0 flex-col gap-2">
        {FORMS.map((f) => (
          <div key={f.name} className="flex min-w-0 flex-col gap-2 rounded-ds-control border border-ds-line bg-ds-surface p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="text-ds-body font-semibold text-ds-ink">{f.title}</span>
              <span className="font-mono text-ds-mono-md text-ds-ink-3">org.{f.name}</span>
              {f.broken ? <Chip tone="failed" dot>수정 필요</Chip> : <Chip tone="done" dot>사용 중</Chip>}
              <span className="ml-auto flex shrink-0 items-center gap-1"><Button variant="secondary"><Icon name="edit" />열기</Button><Button variant="quiet" aria-label="삭제" className="size-ds-touch p-0"><Icon name="delete" /></Button></span>
            </div>
            <p className="m-0 text-ds-small text-ds-ink-2 [overflow-wrap:anywhere]">{f.about}</p>
            <p className="m-0 text-ds-small text-ds-ink-3">변수 {f.vars} · 블록 {f.blocks} · 마지막 수정 {f.by}</p>
            {f.broken ? <Banner tone="failed">3번째 블록(지도)는 더 이상 지원하지 않아요. 고치기 전까지 이 템플릿으로 보내는 메시지는 글로만 표시돼요. 에이전트에게도 같은 내용이 안내돼요.</Banner> : null}
          </div>
        ))}
      </div>
      <Hands where="list" />
      <Section title="저장할 수 없을 때" hint="검사에서 걸리면 어디가 문제인지 그 자리에서 알려줘요 — 아무것도 저장되지 않아요">
        <Banner tone="failed">변수 «why»를 쓰는 블록이 없어요 — 블록에 넣거나 변수를 지워 주세요.</Banner>
        <Banner tone="failed">3번째 블록(지도): 지원하지 않는 블록 종류예요. 블록 추가에 있는 종류만 쓸 수 있어요.</Banner>
      </Section>
      <Section title="관리자가 아닌 경우" hint="조직 멤버는 템플릿 목록과 보내는 형식을 볼 수 있어요. 만들기 · 수정 · 삭제는 조직 관리자만 할 수 있어요">
        <BuilderHead readOnly />
      </Section>
    </div>
  );
}

const MAP: [string, string][] = [
  ['이벤트 정의의 block_template을 JSON으로 직접 입력', '블록을 골라 카드 구성에 추가 — 지원하지 않는 블록은 고를 수도 없어요'],
  ['`{{payload.필드}}`를 직접 입력 (오타가 나도 빈 값으로 지나가요)', '변수 칩 — 변수 목록에서 골라 넣어요 · 쓰지 않는 변수나 없는 변수는 저장할 때 알려줘요'],
  ['payload_schema JSON', '변수 표 (이름 · 종류 · 필수 여부 · 설명) — 종류는 글 · 선택 · 숫자 · 예/아니오 · 목록 · 항목'],
  ['선택지 · 단추는 JSON으로만 입력', '«선택지» · «단추» 블록을 추가하면 돼요 (누르면 에이전트가 선택한 값을 받아요)'],
  ['샘플 payload로 미리 보기', '미리 보기 두 가지 — 변수를 모두 채웠을 때 · 필수 변수만 채웠을 때 (저장할 때 검사하는 두 경우와 같아요)'],
  ['저장은 조직 관리자만', '그대로 — 관리자만 만들고 수정하고 삭제해요 · 멤버는 보기만 해요'],
  ['MCP로 block_template을 쓸 수 없음', '에이전트는 도구로 템플릿 이름 · 변수 · 보내는 형식을 확인하고 이름과 값만 보내요'],
  ['이벤트 정의에서만 쓰는 템플릿', '같은 빌더로 이벤트 정의의 카드 템플릿도 만들어요 (`{{변수}}`를 `{{payload.변수}}`로 바꾸는 한 단계 — 빌더 다음 단계)'],
];

function PageC() {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <h2 className="m-0 text-ds-card-title font-semibold text-ds-ink">지금 기능 → 빌더에서의 위치</h2>
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="hidden min-w-0 gap-3 px-3 text-ds-small font-semibold text-ds-ink-3 sm:grid sm:grid-cols-2"><span>지금 (이벤트 정의 화면)</span><span>빌더에서</span></div>
        {MAP.map(([now, then], i) => (
          <div key={i} className="grid min-w-0 gap-1 rounded-ds-control border border-ds-line bg-ds-surface p-3 sm:grid-cols-2 sm:gap-3">
            <span className="text-ds-body text-ds-ink-2 [overflow-wrap:anywhere]"><span className="mr-1 text-ds-small text-ds-ink-3 sm:hidden">지금 </span>{now}</span>
            <span className="flex min-w-0 items-start gap-1.5 text-ds-body text-ds-ink [overflow-wrap:anywhere]"><Icon name="arrow_forward" size={16} className="mt-1 shrink-0 text-ds-ink-3 sm:hidden" />{then}</span>
          </div>
        ))}
      </div>
      <CallShape />
    </div>
  );
}

export const GROUPS = {
  a: { title: '카드 템플릿 만들기', Page: PageA },
  b: { title: '템플릿 목록', Page: PageB },
  c: { title: '지금 기능 → 빌더에서의 위치', Page: PageC },
} as const;
export type GroupKey = keyof typeof GROUPS;

export function BuilderPage({ group }: { group: GroupKey }) {
  const g = GROUPS[group];
  return h('div', { className: 'flex min-w-0 flex-col gap-4' }, h('h1', { className: 'm-0 text-ds-card-title font-semibold text-ds-ink' }, g.title), h(g.Page));
}
