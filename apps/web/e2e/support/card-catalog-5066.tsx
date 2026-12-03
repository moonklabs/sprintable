/**
 * story 5066 (K5) — the 30 finished cards of the catalogue (doc chat-card-catalog-v1-20261130) as DATA over the REAL parts (`components/chat/blocks/`): the mock the PO and the teacher look at BEFORE the server's presets are built.
 * Pure data + the one component that lays a group out; no Sprintable read, nothing is sent. The words are sample words of this team's own rooms (the catalogue was cut from 560 real messages).
 */
import React from 'react';
import { BlockCard, type BlockFrame } from '../../src/components/chat/blocks/block-card';
import { ThingCardFace, type ThingCardData } from '../../src/components/chat/blocks/thing-card';
import { CorrectedNotice, StateChip, UpdatedLine } from '../../src/components/chat/blocks/v2-blocks';
import type { ChatBlockV2, StateWord } from '../../src/components/chat/blocks/block-types';
import type { IconName } from '../../src/components/ds/icon';

const h = React.createElement;
const SVG = (a: string, b: string) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><rect x="24" y="28" width="150" height="14" rx="4" fill="#fff" fill-opacity=".7"/><rect x="24" y="56" width="220" height="10" rx="4" fill="#fff" fill-opacity=".45"/><rect x="24" y="76" width="190" height="10" rx="4" fill="#fff" fill-opacity=".45"/></svg>`)}`;

interface Card { n: number; name: string; icon: IconName; state?: StateWord; blocks: ChatBlockV2[]; foot?: React.ReactNode; notice?: React.ReactNode; dim?: boolean }
const WHO = '디캄포 · 11-30 15:20';
const NEXT = (text: string, who = '디캄포'): ChatBlockV2 => ({ type: 'next', who, text });

const A: Card[] = [
  { n: 1, name: '진행 보고', icon: 'monitoring', state: 'working', foot: h(UpdatedLine, { time: '15:20', n: 3 }), blocks: [
    { type: 'header', text: '결제 화면 정리 — 오늘의 진행' },
    { type: 'progress', items: [
      { label: '결제 수단 목록 화면 정리', status: 'done', detail: 'PR 6110 병합 · dev 확인 완료' }, { label: '카드 입력 폼 검증 추가', status: 'active', detail: '테스트 12개 중 7개 통과', percent: 60 },
      { label: '영수증 이메일 문구 수정', status: 'blocked', detail: '문구 확인을 기다리는 중 — 유나 님 확인 필요' }, { label: '환불 안내 화면', status: 'pending' } ] },
    NEXT('카드 입력 폼 검증을 끝내고 PR을 올려요') ] },
  { n: 2, name: '상태 보고', icon: 'fact_check', foot: WHO, blocks: [
    { type: 'header', text: '상태 보고 — 블록 K1 서버 · 웹' }, { type: 'status', state: 'working', text: '웹 검사 진행 중' },
    { type: 'fields', fields: [{ label: '대상', value: '스토리 5061 · 브랜치 feat/5061-block-kit' }, { label: '커밋', value: 'b225c8321' }] },
    { type: 'checklist', items: [{ label: '서버 테스트 36개', state: 'pass', note: '변이 8개 모두 검출(테스트 실패)' }, { label: '웹 검사 70개', state: 'pass' }, { label: 'codex 검토', state: 'wait', note: 'PR 열린 뒤' }] },
    { type: 'text', text: '발견: 이벤트 카드를 같은 렌더러로 합치는 일(AC5)이 남았어요. 다른 레인에 영향은 없어요.' }, NEXT('렌더러까지 붙으면 PR을 열어요') ] },
  { n: 3, name: '작업 요청', icon: 'assignment', foot: '페드루 · 11-30 08:24', blocks: [
    { type: 'header', text: '작업 요청 — 카드 30종 시안' },
    { type: 'fields', fields: [{ label: '목표', value: '30종 전부를 한 번에 볼 수 있는 시안으로' }, { label: '범위', value: '시안까지 · 서버 템플릿은 승인 뒤' }, { label: '완료 기준', value: 'PO 화면 리뷰 → 최종 검토' }] },
    { type: 'text', text: '근거: 우리 방 메시지 560개를 종류별로 분류 (PO 조사)' }, { type: 'text', text: '추정(미확인): 한 페이지에 담으면 60KB를 넘음' }, NEXT('첫 답은 카드 분류와 블록 표', '디캄포') ] },
  { n: 4, name: '완료 · 인계', icon: 'done_all', state: 'done', foot: WHO, blocks: [
    { type: 'header', text: '5057 프로젝트 없는 에이전트 — 완료' }, { type: 'status', state: 'done', text: 'PR 병합됨 · dev 배포 반영 대기' },
    { type: 'fields', fields: [{ label: '완료한 작업', value: '목록 · 끄기 · 소유 확인' }, { label: '결과', value: '테스트 13개 · 변이 전부 검출' }] },
    { type: 'details', summary: '제한 사항 (2)', text: '병합 뒤 dev 확인은 배포가 끝나면 해요.\n프로젝트가 삭제된 시스템 발행자는 목록에서 빠질 수 있어요(기록만).' }, NEXT('dev 배포가 끝나면 확인 절차를 정리해요', '페드루'), { type: 'actions', items: [{ label: '완료 처리', tone: 'primary' }] } ] },
  { n: 5, name: '스토리 완료', icon: 'assignment_turned_in', state: 'done', foot: WHO, blocks: [
    { type: 'header', text: '스토리 5059 — 카드가 안 쓰임' }, { type: 'ref', kind: 'story', ref: 's1' },
    { type: 'checklist', items: [{ label: 'AC1 에이전트 글에 카드', state: 'pass' }, { label: 'AC2 변경 전 0/227 → 후 3/3', state: 'pass' }, { label: 'AC3 사람이 카드로', state: 'pass' }, { label: 'AC4 설정 없는 에이전트 점검', state: 'pass', note: 'Claude 9/10 · Codex 9/10' }, { label: 'AC5 도구 설명', state: 'pass' }] },
    { type: 'links', items: [{ label: 'PR 6106 에이전트 글을 카드로', kind: 'pr', meta: '병합 05:33Z' }, { label: 'PR 6107 방에 띄우기', kind: 'pr', meta: '병합 06:22Z' }] },
    { type: 'details', summary: '제한 사항 (6)', text: '채널 /deliver · /upload · /ws/chat은 포함하지 않음 — 측정한 3.5일 동안 0건.' }, { type: 'stat', items: [{ label: '목표 진척', value: '5', unit: '/ 5' }, { label: '병합 PR', value: '2' }] } ] },
  { n: 6, name: '인계', icon: 'forward', foot: WHO, blocks: [
    { type: 'header', text: '인계 — 5066 시안' }, { type: 'fields', fields: [{ label: '보내는 사람', value: '디캄포' }, { label: '받는 사람', value: '미르코' }] },
    { type: 'text', text: '인계 내용: 카드 데이터 파일 1개와 빌드 스크립트 2개.' }, { type: 'fields', fields: [{ label: '주의', value: '라이트/다크는 CSS 스위치 — 스크립트가 없어요' }] },
    { type: 'links', items: [{ label: 'card-catalog-5066.tsx', kind: 'file', meta: 'e2e/support' }, { label: '채팅 카드 목록 v1', kind: 'doc' }] }, NEXT('받으면 한 줄 알려 줘요', '미르코') ] },
  { n: 7, name: '스탠드업', icon: 'groups', foot: '11-30 09:00', blocks: [
    { type: 'header', text: '스탠드업 — 11-30' },
    { type: 'table', columns: ['사람', '어제', '오늘', '막힘'], rows: [['디캄포', '5059 완료', '5066 시안', '—'], ['미르코', '채팅 찾기', '결재 요청', '—'], ['유나', '문구 정리', '영수증 확인', '스토리 6113']] } ] },
];

const B: Card[] = [
  { n: 8, name: '결정 요청', icon: 'touch_app', state: 'waiting', foot: WHO, blocks: [
    { type: 'header', text: '환불 안내 화면을 어떻게 구성할까요?' }, { type: 'status', state: 'waiting', text: '페드루 님 결정을 기다려요 · 기한 오늘 18:00' },
    { type: 'choices', options: [{ label: '결제 설정 안으로 모으기', hint: '화면 하나 · 작업 2일', recommended: true }, { label: '고객 센터 쪽으로 모으기', hint: '문서 링크로 연결 · 작업 1일' }, { label: '지금대로 두기', hint: '이번에는 건드리지 않아요' }] },
    { type: 'details', summary: '이유', text: '규정이 두 곳에 흩어져 있어 문구가 어긋났어요. 한 곳으로 모으면 고칠 곳이 하나예요.' },
    { type: 'fields', fields: [{ label: '그동안 진행하는 작업', value: '카드 입력 폼 검증' }] } ] },
  { n: 9, name: '결정 사항', icon: 'bookmark', state: 'done', foot: '페드루 · 11-30 08:26', blocks: [
    { type: 'header', text: '결정 사항 — 환불 안내 화면' }, { type: 'fields', fields: [{ label: '질문', value: '어디로 모을까' }, { label: '선택', value: '결제 설정 안으로' }] },
    { type: 'text', text: '이유: 고칠 곳이 하나여야 문구가 다시 어긋나지 않아요.' }, { type: 'fields', fields: [{ label: '조건', value: '문구 확인 뒤 병합' }, { label: '범위 제외', value: '고객 센터 문서' }] } ] },
  { n: 10, name: '승인 요청', icon: 'verified_user', state: 'waiting', foot: WHO, blocks: [
    { type: 'header', text: '승인 요청 — 6108 병합' }, { type: 'fields', fields: [{ label: '요청 내용', value: '프로젝트 없는 에이전트 목록 PR 병합' }, { label: '사유', value: '검토 통과 · CI 통과' }] },
    { type: 'input', kind: 'text', label: '메모 (선택)', placeholder: '한 줄로 남겨 주세요' }, { type: 'actions', items: [{ label: '승인', tone: 'primary' }, { label: '반려', tone: 'danger' }] } ] },
  { n: 11, name: '실행 승인', icon: 'shield', state: 'waiting', foot: WHO, blocks: [
    { type: 'header', text: '디캄포의 실행 요청' }, { type: 'status', state: 'waiting', text: '삭제 — 사람의 승인이 필요해요' },
    { type: 'fields', fields: [{ label: '에이전트', value: '디캄포 은두카쿠' }, { label: '실행할 작업', value: '프로젝트에서 제외' }, { label: '대상', value: '스토리 5057 안내 문구' }] },
    { type: 'actions', items: [{ label: '승인', tone: 'primary' }, { label: '반려', tone: 'danger' }, { label: '항상 허용' }] } ] },
  { n: 12, name: '다시 실행', icon: 'replay', state: 'failed', foot: WHO, blocks: [
    { type: 'header', text: '이 명령을 다시 실행해 주세요' }, { type: 'code', title: '터미널', text: 'heavy-run.sh r61a -- run61.sh tests/test_5061_chat_blocks_realdb.py' },
    { type: 'status', state: 'failed', text: '마지막 결과 — 종료 코드 1 · 08:14' }, { type: 'actions', items: [{ label: '다시 실행', tone: 'primary' }] } ] },
  { n: 13, name: '간단한 질문', icon: 'chat_bubble', state: 'waiting', foot: WHO, blocks: [
    { type: 'header', text: '질문 하나만요' }, { type: 'text', text: '새 카드 이름을 한 줄로 알려 주세요.' }, { type: 'input', kind: 'text', label: '이름', placeholder: '예: 진행 보고' }, { type: 'actions', items: [{ label: '보내기', tone: 'primary' }] } ] },
  { n: 14, name: '설문 · 투표', icon: 'forum', foot: '7명 중 5명 투표', blocks: [
    { type: 'header', text: '시안 헤더 — 어느 쪽이 나을까요?' }, { type: 'text', text: '선택하면 바로 집계에 반영돼요.' },
    { type: 'choices', total: 5, options: [{ label: '채움 없는 헤더', votes: 3 }, { label: '옅은 채움', votes: 2 }, { label: '짙은 채움', votes: 0 }] } ] },
];

const C: Card[] = [
  { n: 15, name: 'PR', icon: 'merge', state: 'working', foot: React.createElement(UpdatedLine, { time: '15:21', n: 5 }), blocks: [
    { type: 'header', text: 'PR 6108 — 프로젝트 없는 에이전트' },
    { type: 'steps', items: [{ label: 'CI', state: 'done', time: '14:02' }, { label: '리뷰', state: 'done', time: '14:40' }, { label: 'QA', state: 'done', time: '15:05' }, { label: '병합', state: 'done', time: '15:12' }, { label: '배포', state: 'active', time: '15:21' }] },
    { type: 'stat', items: [{ label: '변경', value: '+420', unit: '−58' }, { label: '파일', value: '12' }, { label: '테스트', value: '13' }] },
    { type: 'links', items: [{ label: 'PR 6107 방에 띄우기', kind: 'pr', meta: '겹치는 파일 1개' }] }, NEXT('dev 배포 반영을 확인해요') ] },
  { n: 16, name: 'CI · 테스트 결과', icon: 'science', state: 'failed', foot: WHO, blocks: [
    { type: 'header', text: 'CI — 웹 단위 테스트' }, { type: 'status', state: 'failed', text: '1건 실패' },
    { type: 'stat', items: [{ label: '통과', value: '3221' }, { label: '실패', value: '1', delta: { dir: 'up', text: '+1', good: false } }, { label: '건너뜀', value: '2' }] },
    { type: 'code', title: '실패한 줄', text: 'FAIL src/components/chat/blocks/parse-blocks.test.ts\nAssertionError: expected [] to equal [ { type: "text" } ]' },
    { type: 'fields', fields: [{ label: '원인 유형', value: '회귀 (이번 변경이 원인)' }] }, { type: 'links', items: [{ label: '실행 로그', kind: 'link', meta: 'run 18823' }] } ] },
  { n: 17, name: '리뷰 결과', icon: 'fact_check', state: 'done', foot: 'codex · 11-30 14:40', blocks: [
    { type: 'header', text: '리뷰 결과 — 6108' }, { type: 'status', state: 'done', text: '통과 · 수정할 것 2건' },
    { type: 'stat', items: [{ label: '높음', value: '0' }, { label: '중간', value: '1' }, { label: '낮음', value: '2' }] },
    { type: 'checklist', items: [{ label: '화면 밖 줄 정렬이 없음(추가된 줄)', state: 'wait', note: '낮음 · 기록만' }, { label: '활성 상태에서 이름을 선점함', state: 'pass', note: '수정됨' }] }, NEXT('낮음 2건은 새 스토리로', '디캄포') ] },
  { n: 18, name: '배포', icon: 'rocket_launch', state: 'working', foot: WHO, blocks: [
    { type: 'header', text: 'dev 배포 — 9b4e5275' }, { type: 'fields', fields: [{ label: '환경', value: 'dev' }, { label: '버전', value: '9b4e5275' }] },
    { type: 'steps', items: [{ label: '배포', state: 'done', time: '05:53' }, { label: '정상 응답 확인', state: 'active' }, { label: '동작 확인', state: 'pending' }] }, { type: 'status', state: 'working', text: '서비스 반영을 기다려요' } ] },
  { n: 19, name: '변이 테스트', icon: 'tune', state: 'done', foot: WHO, blocks: [
    { type: 'header', text: '변이 테스트 — 되돌리면 실패' }, { type: 'stat', items: [{ label: '검출한 변이', value: '8', unit: '/ 8', delta: { dir: 'flat', text: '모두', good: true } }] },
    { type: 'table', columns: ['변이', '결과'], rows: [['사람 쓰기 허용', '실패'], ['ref 검사 빼기', '실패'], ['한도 99로', '실패']] } ] },
];

const D: Card[] = [
  { n: 20, name: '지표', icon: 'monitoring', blocks: [
    { type: 'header', text: '카드 지표 — 이번 주' },
    { type: 'stat', items: [{ label: '카드 비율', value: '3', unit: '/ 3', delta: { dir: 'up', text: '+3', good: true } }, { label: '메시지 길이 중앙값', value: '1,094', unit: '자' }, { label: '통과', value: '3221' }, { label: '응답', value: '420', unit: 'ms', delta: { dir: 'down', text: '−80', good: true } }] }, { type: 'context', text: '기간 11-24 ~ 11-30 · 조직 평균' } ] },
  { n: 21, name: '측정 결과', icon: 'speed', foot: WHO, blocks: [
    { type: 'header', text: '측정 — 설정 없는 에이전트 카드 점검' }, { type: 'fields', fields: [{ label: '측정 대상', value: '지시하지 않아도 카드가 나옴' }, { label: '환경', value: 'dev · 기본 환경' }] },
    { type: 'stat', items: [{ label: 'Claude Code', value: '9', unit: '/ 10' }, { label: 'Codex', value: '9', unit: '/ 10' }] }, { type: 'links', items: [{ label: 'probe-5059 결과', kind: 'file', meta: 'out/*.json' }] } ] },
  { n: 22, name: '비교표', icon: 'table', foot: WHO, blocks: [
    { type: 'header', text: '카드 생성 방식 비교' }, { type: 'table', columns: ['방식', '지시 내용', '실행 결과'], rows: [['서버가 생성', '템플릿 이름', '0건'], ['에이전트가 작성', '블록', '9/10'], ['사람이 표시', '선택기', '3/3']] } ] },
  { n: 23, name: '차트', icon: 'bar_chart', blocks: [
    { type: 'header', text: '카드로 표시된 메시지 — 7일' }, { type: 'chart', kind: 'bar', labels: ['24', '25', '26', '27', '28', '29', '30'], series: [{ name: '카드', points: [0, 0, 1, 3, 2, 6, 9] }, { name: '텍스트만', points: [40, 38, 41, 36, 39, 34, 30] }] }, { type: 'context', text: '날짜별 에이전트 메시지 수 · 조직 54bac162' } ] },
];

const E: Card[] = [
  { n: 24, name: '진행 막힘', icon: 'block', state: 'blocked', foot: WHO, blocks: [
    { type: 'header', text: '영수증 이메일 문구 — 막힘' }, { type: 'status', state: 'blocked', text: '유나 님 확인을 기다려요 · 어제 17:10부터' },
    { type: 'fields', fields: [{ label: '막힌 일', value: '문구 확인' }, { label: '기다리는 사람', value: '유나' }, { label: '언제부터', value: '11-29 17:10' }] },
    { type: 'text', text: '해결에 필요한 것: 문구 두 줄만 확인해 주면 바로 이어서 진행해요.' }, NEXT('답이 오면 문구를 반영해요') ] },
  { n: 25, name: '오류 · 장애', icon: 'warning', state: 'failed', foot: React.createElement(UpdatedLine, { time: '15:20', n: 4 }), blocks: [
    { type: 'header', text: '장애 — 목록이 비어 보임' }, { type: 'status', state: 'failed', text: '높음 · 대응 중' },
    { type: 'fields', fields: [{ label: '영향', value: '프로젝트 없는 에이전트가 목록에서 빠짐' }, { label: '발생 시각', value: '11-30 07:10' }, { label: '담당', value: '디캄포' }] },
    { type: 'steps', items: [{ label: '감지', state: 'done', time: '07:10' }, { label: '대응', state: 'active', time: '07:40' }, { label: '복구', state: 'pending' }] } ] },
  { n: 26, name: '정정', icon: 'edit_note', foot: '디캄포 · 11-30 15:30', blocks: [
    { type: 'header', text: '정정 — 이전 메시지의 값' }, { type: 'fields', fields: [{ label: '정정 전', value: '테스트 12개 통과', strike: true }, { label: '정정 후', value: '테스트 13개 통과' }] }, { type: 'ref', kind: 'story', ref: 's1' }, NEXT('이전 카드에 «수정됨» 표시를 달아요') ] },
  { n: 0, name: '수정됨 표시 — 이전 카드(정정된 뒤)', icon: 'monitoring', foot: WHO, notice: h(CorrectedNotice), dim: true, blocks: [
    { type: 'header', text: '진행 보고 — 카드 입력 폼' }, { type: 'fields', fields: [{ label: '테스트', value: '12개 통과', strike: true }, { label: '상태', value: '진행 중' }] }, NEXT('검증을 끝내요') ] },
];

const F: Card[] = [
  { n: 27, name: '공지', icon: 'campaign', foot: '페드루 · 11-30 09:00', blocks: [
    { type: 'header', text: '오늘 18시 dev 배포가 있어요' }, { type: 'text', text: '배포하는 동안 몇 분 정도 목록이 보이지 않을 수 있어요. 끝나면 이 카드가 업데이트돼요.' }, { type: 'links', items: [{ label: '배포 일정표', kind: 'doc' }] } ] },
  { n: 28, name: '일정 · 회의', icon: 'calendar_month', foot: WHO, blocks: [
    { type: 'header', text: '시안 리뷰 회의' }, { type: 'fields', fields: [{ label: '일시', value: '12-01 10:00 ~ 10:30' }, { label: '장소', value: '회의실 B · 링크' }, { label: '참석자', value: '페드루 · 디캄포 · 유나' }] }, { type: 'actions', items: [{ label: '수락', tone: 'primary' }, { label: '거절' }] } ] },
  { n: 29, name: '링크 · 파일 모음', icon: 'attach_file', foot: WHO, blocks: [
    { type: 'header', text: '시안 자료' }, { type: 'image', images: [{ src: SVG('#7db4ff', '#46deb2'), alt: '진행 보고 시안', caption: '진행 보고 — 라이트' }, { src: SVG('#ffb77d', '#7db4ff'), alt: '선택지 시안', caption: '선택지 — 다크' }] },
    { type: 'links', items: [{ label: 'blocks-1440-light.png', kind: 'file', meta: '412 KB' }, { label: '채팅 카드 목록 v1', kind: 'doc', meta: '문서' }, { label: 'PR 6108', kind: 'pr' }, { label: 'dev 확인 절차', kind: 'link' }] } ] },
];

const THINGS: ThingCardData[] = [
  { icon: 'assignment_turned_in', kindLabel: '스토리', number: 5066, status: { label: '진행 중', tone: 'info' }, title: '[블록 K5] 완성 카드 30종 — 블록 v2 + 서버 템플릿', meta: '담당 디캄포 · 우선순위 높음' },
  { icon: 'layers', kindLabel: '에픽', status: { label: '진행 중', tone: 'info' }, title: '채팅 카드 블록 킷', measure: { done: 3, total: 8, label: '스토리' }, meta: '스토리 8개 · 시작 11-30' },
  { icon: 'target', kindLabel: '스프린트', status: { label: '진행 중', tone: 'info' }, title: 'Sprint 12 — 결제 정리', measure: { done: 8, total: 12, label: '작업' }, meta: '11-24 ~ 12-07' },
  { icon: 'description', kindLabel: '문서', status: { label: '초안', tone: 'neutral' }, title: '채팅 카드 목록 v1', excerpt: '채팅방 메시지 560개를 종류별로 분류하고 슬랙 · A2UI · 어댑티브 카드와 비교해 정리한 30종 목록.' },
  { icon: 'image', kindLabel: '산출물', status: { label: '새 버전', tone: 'info' }, title: '[5061 K1 시안 v2] 진행 보고 · 항목 카드', meta: '버전 1 · 디캄포' },
  { icon: 'lightbulb', kindLabel: '가설', status: { label: '측정 중', tone: 'info' }, title: '지시하지 않아도 카드가 나온다', measure: { done: 9, total: 10, label: '점검' }, meta: '측정 기한 12-07' },
  { icon: 'fact_check', kindLabel: '증거', status: { label: '확인됨', tone: 'done' }, title: '5059 완료 근거 — Codex 9/10', meta: '스토리 5059에 첨부됨' },
  { icon: 'flag', kindLabel: '목표', status: { label: '진행 중', tone: 'info' }, title: '에이전트 카드 사용 3/3', measure: { done: 3, total: 3, label: '목표' }, meta: '11-30' },
  { icon: 'history', kindLabel: '회고', status: { label: '열림', tone: 'neutral' }, title: 'Sprint 11 회고', meta: '항목 14 · 투표 6' },
];

/** what a `ref` block of the mock points at (the card the viewer's own rights allow) — by the sample reference id */
const REFS: Record<string, ThingCardData> = {
  s1: { icon: 'assignment_turned_in', kindLabel: '스토리', number: 5059, status: { label: '완료', tone: 'done' }, title: '에이전트가 카드를 쓰지 않음 → 제품 기능으로', meta: '담당 디캄포 · 병합 2' },
};

export const GROUPS = {
  a: { title: '① 업무 흐름 (1~4) + 공통 영역', cards: A.slice(0, 4) }, g: { title: '① 업무 흐름 (5~7)', cards: A.slice(4) }, b: { title: '② 결정 · 승인 (8~14)', cards: B }, c: { title: '③ 개발 흐름 (15~19)', cards: C },
  d: { title: '④ 측정 · 데이터 (20~23)', cards: D }, e: { title: '⑤ 문제 (24~26) + 수정됨 표시', cards: E }, f: { title: '⑥ 알림 · 일반 (27~30)', cards: F },
} as const;
export type GroupKey = keyof typeof GROUPS;

/** the common slots of every card, drawn alone (page ①): the NEXT strip · «자세히» folded and open · the updated line */
const COMMON: Card[] = [
  { n: 0, name: '공통 영역 — 다음 단계 · 자세히 보기(접힘) · 자세히 보기(펼침)', icon: 'info', foot: WHO, blocks: [
    { type: 'header', text: '공통 영역' }, NEXT('여기에 «누가 · 무엇을»이 한 줄로 와요'), { type: 'details', summary: '자세히 보기 (접힘이 기본)', text: '긴 본문은 처음에는 접혀 있고, 이 줄을 누르면 펼쳐져요.' },
    { type: 'details', summary: '자세히 보기 (펼친 모양)', open: true, text: '펼치면 본문이 이렇게 나와요. 줄이 길면 줄바꿈하고 카드 밖으로 나가지 않아요.' } ] },
  { n: 0, name: '공통 영역 — 업데이트(같은 카드가 그 자리에서 바뀜)', icon: 'refresh', state: 'working', foot: React.createElement(UpdatedLine, { time: '15:21', n: 5 }), blocks: [
    { type: 'header', text: '단계가 바뀌면 이 카드가 업데이트돼요' }, { type: 'steps', items: [{ label: '리뷰', state: 'done', time: '14:40' }, { label: '병합', state: 'active', time: '15:21' }, { label: '배포', state: 'pending' }] } ] },
];

function CardCell({ c, groupIndex }: { c: Card; groupIndex: number }) {
  // (a card with a status block shows its state THERE — not twice)
  const frame: BlockFrame = { icon: c.icon, chip: c.state && !c.blocks.some((b) => b.type === 'status') ? h(StateChip, { state: c.state }) : undefined, foot: c.foot, notice: c.notice };
  const label = c.n > 0 ? `${c.n}. ${c.name}` : c.name;
  return h('div', { key: `${groupIndex}-${c.n}-${c.name}`, className: 'flex min-w-0 flex-col gap-1.5', 'data-card': c.n },
    h('div', { className: 'text-ds-small font-semibold text-ds-ink-3 [overflow-wrap:anywhere]' }, label),
    h('div', { className: c.dim ? 'opacity-70' : '' }, h(BlockCard, { blocks: c.blocks, frame, renderRef: (_k: string, r: string) => h(ThingCardFace, { data: REFS[r] ?? THINGS[0]! }) })));
}

export function GroupPage({ group }: { group: GroupKey }) {
  const g = GROUPS[group];
  const cards: readonly Card[] = group === 'a' ? [...g.cards, ...COMMON] : g.cards;
  return h('div', { className: 'flex min-w-0 flex-col gap-4' },
    h('h2', { className: 'm-0 text-ds-card-title font-semibold text-ds-ink' }, g.title),
    h('div', { className: 'grid min-w-0 gap-4', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))' } }, cards.map((c, i) => h(CardCell, { c, groupIndex: i, key: i })),
      group === 'f' ? h('div', { className: 'flex min-w-0 flex-col gap-1.5 [grid-column:1/-1]' },
        h('div', { className: 'text-ds-small font-semibold text-ds-ink-3' }, '30. 스프린터블 항목 카드 (9종)'),
        h('div', { className: 'grid min-w-0 gap-2', style: { gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 340px), 1fr))' } }, THINGS.map((d, i) => h(ThingCardFace, { key: i, data: d, onOpen: () => {} })))) : null));
}
