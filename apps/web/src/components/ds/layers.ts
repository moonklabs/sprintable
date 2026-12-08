/**
 * UI-3(a9d56577) · 4906 — «화면 층 규칙»: 한 화면의 면은 다섯 층이고, 이웃한 두 층은 눈으로 갈려야 한다(바탕과 글 줄이 같은 색이면 어디까지가 글인지 안 보인다 — 선생님 지적 11-12).
 * 층마다 쓰는 토큰은 여기 하나뿐이다(동기화하지 않고 단일화): 화면 코드는 아래 이름을 그대로 쓰고, `styles/layer-rule.test.ts`가 이 토큰들의 실제 값(라이트 · 다크)으로 층 사이 밝기차(OKLab L)를 계산해 지킨다.
 *
 *   층            토큰                  이웃과의 차이(라이트 / 다크)                       지키는 선
 *   바탕           ds-background          —
 *   내용 칸        ds-surface             바탕 → 내용 칸      +0.030 / +0.037                ≥ 0.03
 *   남의 글 줄     ds-surface-high        내용 칸 → 글 줄     −0.082 / +0.059                ≥ 0.05 — 에이전트 글도 같은 층(맨글로 바탕 위에 서지 않는다)
 *                                          바탕 → 글 줄 (4916)  −0.052 / +0.096                ≥ 0.05 — 대화 방은 내용 칸 판을 따로 깔지 않고 바탕(page) 위에 말풍선만 선다
 *   내 글 줄       ds-mine                내용 칸 → 글 줄     −0.152 / +0.124                ≥ 0.09 · 바탕 → 글 줄 −0.122 / +0.161 ≥ 0.09 · 남의 글과 밝기차 0.070 / 0.065(≥ 0.05) + 채도차 0.056 / 0.050(≥ 0.03)
 *   열린 카드      ds-action-soft         내용 칸 → 열린 카드 −0.048 / +0.080                ≥ 0.03 · 같은 줄 층 글 줄과 채도차 0.011 / 0.031(≥ 0.01) — 면만으로 가르지 않고 왼쪽 막대(ds-action)를 함께 둔다(4908)
 *   입력칸         ds-surface             story 5048 T0 ②a(키트: 흰 칸 + 선 · PO D4): 면은 내용 칸과 «같은 면» — 면 차이가 아니라 line-control 경계(3:1)가 가른다(내용 칸 · 바탕 · 글 줄 위 모두 ≥ 3:1).
 *                                          바탕 → 입력칸 (4916)  = 바탕 → 내용 칸            ≥ 0.03 — 채팅 입력칸은 바탕 위에 선다
 *   그림 우물      ds-surface-highest     글 줄/카드 면 → 우물  +0.044 / +0.044 (더 어둡게)   ≥ 0.03 — 카드 안 썸네일 칸(산출물 · 스토리지 격자, 4910)
 *   떠 있는 것     ds-surface-raised      (story 5048 T0 ①: 그림자 없음) 면 차이 + 1px 선으로 가른다 — 바탕 → 떠 있는 면 ≥ 0.03
 * 라이트는 «내용 칸이 바탕보다 밝고 글 줄 · 입력칸이 어둡게 들어가는» 꼴, 다크는 «글 줄이 올라오고 입력칸이 들어가는» 꼴이다 — 부호가 달라도 차이의 크기가 선을 지킨다.
 * story 5158(선생님 12-08 «페이지 · 카드 · 패널 = 흰색»): 라이트는 바탕 · 내용 칸 · 떠 있는 면 · 입력칸이 한 흰색(#ffffff)이라 위 표의 «바탕 → 내용 칸 ≥ 0.03»은 다크에서만 선다(라이트는 0 — 선과 여백이 가른다 ·
 * 시험 = styles/layer-rule.test.ts «라이트는 한 흰색»). 회색은 순간(올려놓음 `--ds-surface-soft` #f4f4f4 · 고름/누름 `--ds-surface-high` #ececec)과 기능 면(트랙 `--ds-surface-highest` #e2e2e2 ·
 * 보조 단추 · 선택지 얼굴 `--ds-surface-sunk` #f4f4f4)에만 쓴다. 표의 라이트 수치(−0.082 · −0.052 · −0.152 …)는 이 변경 前 값이다.
 * Tailwind가 클래스를 알아보게 문자열을 통째로 둔다.
 */
export const LAYER = {
  page: 'bg-ds-background',
  panel: 'bg-ds-surface',
  rowOthers: 'bg-ds-surface-high',
  rowMine: 'bg-ds-mine',
  rowSelected: 'bg-ds-action-soft',
  field: 'bg-ds-surface',
  /** 4910 — 카드(`rowOthers` 면) 안의 썸네일 칸: 면보다 한 단 더 들어가 그림 가장자리가 갈린다. */
  well: 'bg-ds-surface-highest',
  floating: 'bg-ds-surface-raised',
} as const;

/** 층 → 그 층이 쓰는 토큰 이름(`--ds-*`의 뒷부분). 시험이 값을 읽는 길. */
export const LAYER_TOKEN = {
  page: 'background',
  panel: 'surface',
  rowOthers: 'surface-high',
  rowMine: 'mine',
  rowSelected: 'action-soft',
  field: 'surface',
  well: 'surface-highest',
  floating: 'surface-raised',
} as const satisfies Record<keyof typeof LAYER, string>;

/** 이웃한 두 층 사이 밝기차(OKLab L)의 최소 크기. */
export const LAYER_MIN_STEP = {
  panelOverPage: 0.03,
  rowOthersOnPanel: 0.05,
  rowMineOnPanel: 0.09,
  /** 내 글과 남의 글 사이: 밝기차(OKLab L)와 채도차(OKLab C) — 연보라와 연회색이 나란히 서면 색조만으로는 안 갈린다(PO 11-12). */
  mineVsOthersLightness: 0.05,
  mineVsOthersChroma: 0.03,
  /** story 5048 T0 ②a: 입력칸은 내용 칸과 같은 면이라 면 차이 대신 경계 — line-control이 입력칸이 서는 면(내용 칸 · 바탕 · 글 줄) 위에서 비글자 3:1 이상. */
  fieldBoundary: 3,
  /** 4916 — 대화 방은 바탕(page) 위에 말풍선 · 입력칸이 선다(방 안에 따로 까는 판 0): 남의 글 · 내 글은 내용 칸 위와 같은 선, 입력칸은 경계가 함께 가르므로 바탕 → 내용 칸과 같은 0.03. */
  rowOthersOnPage: 0.05,
  rowMineOnPage: 0.09,
  /** 열린 카드(4908): 내용 칸과의 밝기차, 그리고 같은 줄 층(남의 글 줄)과의 채도차 — 밝기는 거의 같아 채도 + 왼쪽 막대로 갈린다. */
  rowSelectedOnPanel: 0.03,
  rowSelectedVsOthersChroma: 0.01,
  /** story 5048 T0 ①(키트 결: 무채색 면): 두 면이 «둘 다 무채색»(OKLab C < neutralChroma)이면 채도차 조항은 성립할 수 없다 — 그 쌍은 색조가 아니라 밝기로만 갈리므로, 채도차 대신 밝기차(OKLab L)를 지킨다.
   *  (채도차 조항이 막던 사고 «연보라 ↔ 연회색»은 색조가 있는 쌍에서만 생긴다.) 열린 카드 ↔ 글 줄은 0.02 · 내 글 ↔ 남의 글은 위 mineVsOthersLightness(0.05)가 그대로 지킨다. */
  neutralChroma: 0.02,
  rowSelectedVsOthersLightnessNeutral: 0.02,
  /** 카드 면(`rowOthers`) → 썸네일 우물(`well`). */
  wellOnRow: 0.03,
} as const;
