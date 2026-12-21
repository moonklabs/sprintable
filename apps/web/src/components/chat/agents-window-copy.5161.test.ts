// story 5161 — the words the agents window shows around «삭제» are the product's words: the product says «스토리», never the team's «장»; and the «could not read» line
// must say what really happens: the server counts open stories but never refuses the delete (agent_retire.py retire_one), so the person is asked to look at the stories first.
import { describe, expect, it } from 'vitest';
import ko from '../../../messages/ko.json';
import en from '../../../messages/en.json';

type Bag = Record<string, unknown>;
const KO_WINDOW = (ko as Bag & { chats: { agentsWindow: Record<string, string> } }).chats.agentsWindow;
const KO_SETTINGS = (ko as Bag & { settings: Record<string, string> }).settings;
const EN_WINDOW = (en as Bag & { chats: { agentsWindow: Record<string, string> } }).chats.agentsWindow;

// the team's word «장» as a word of its own, with or without a particle (not inside 확장 · 장기 · 장의사 …): «열린 장» · «장 기록» · «장이» · «장과» · «장으로» …
const TEAM_WORD = /(?:^|[^가-힣])장(?:으로|이|은|을|를|가|도|의|과|와|에|만|로)?(?![가-힣])/;

// every line the window draws on the delete path: the window's own keys + the shared agent-action keys it reuses
const SETTINGS_KEYS = ['retireAgentDialogTitle', 'retireAgentDialogBody', 'retireAgentOpenStories', 'retireAgentDialogConfirm', 'retireAgent', 'agentRetired', 'agentRetireBusy', 'agentActionFailed', 'deactivateAgentDialogBody'] as const;

describe('5161 · the delete path of the agents window speaks the product\'s words', () => {
  it('⭐no line the window shows says «장» (the product word is «스토리»)', () => {
    for (const k of SETTINGS_KEYS) expect(typeof KO_SETTINGS[k], `settings.${k} must exist`).toBe('string');
    const lines: Array<[string, string]> = [
      ...Object.entries(KO_WINDOW).map(([k, v]): [string, string] => [`chats.agentsWindow.${k}`, v]),
      ...SETTINGS_KEYS.map((k): [string, string] => [`settings.${k}`, KO_SETTINGS[k]!]),
    ];
    const bad = lines.filter(([, v]) => typeof v === 'string' && TEAM_WORD.test(v)).map(([k]) => k);
    expect(bad).toEqual([]);
  });

  it('the four lines that name the work say «스토리»', () => {
    expect(KO_SETTINGS.retireAgentDialogBody).toContain('스토리 기록은 남아요');
    expect(KO_SETTINGS.retireAgentOpenStories).toContain('열린 스토리가 {count}개');
    expect(KO_WINDOW.retirePlanNone).toContain('열린 스토리는 없어요');
    expect(KO_WINDOW.retirePlanUnknown).toContain('열린 스토리가 있는지');
  });

  it('the open-stories line keeps the timing of the English one: the stories are handed to someone else AFTER the agent is gone, and it speaks of all {count} of them', () => {
    expect(KO_SETTINGS.retireAgentOpenStories).toContain('{count}개');
    expect(KO_SETTINGS.retireAgentOpenStories).toContain('없어진 뒤');
    expect(KO_SETTINGS.retireAgentOpenStories).toContain('이 스토리들을');
    expect((en as Bag & { settings: Record<string, string> }).settings.retireAgentOpenStories).toMatch(/after/i);
  });

  it('⭐«could not read» tells the truth: open stories never stop a delete, so the person looks at the stories first (the server is not the one who checks)', () => {
    expect(KO_WINDOW.retirePlanUnknown).not.toContain('다시 확인해요');
    expect(KO_WINDOW.retirePlanUnknown).not.toContain('서버');
    expect(KO_WINDOW.retirePlanUnknown).toContain('막히지 않으니');
    expect(KO_WINDOW.retirePlanUnknown).toContain('스토리 목록');
    expect(EN_WINDOW.retirePlanUnknown).not.toMatch(/checks again/i);
    expect(EN_WINDOW.retirePlanUnknown).toMatch(/do not stop the delete/i);
  });

  it('the team-word pattern itself: catches «장» alone and with particles, leaves ordinary words alone', () => {
    for (const bad of ['열린 장이 있어요', '지난 장 기록', '맡은 장과 함께', '장으로 옮겨요', '장은 남아요']) expect(TEAM_WORD.test(bad), bad).toBe(true);
    for (const ok of ['확장 기능', '장기 보관', '장의사', '장도리', '스토리 기록은 남아요']) expect(TEAM_WORD.test(ok), ok).toBe(false);
  });
});

// story 5165 — the window speaks the words people already know from Notion · Slack · Toss: «에이전트 추가» · «삭제», never the team's own «들이기» · «지우기».
// (a first-time reader should not meet a word that only this team uses)
describe('5165 · the agents window says «추가» and «삭제»', () => {
  const TEAM_MADE_UP = /들이기|지우기|지우면|지운 뒤|지워져요|지웠어요|갈래|가름|새로 들|읽지 못했어요/;
  // «읽지 못했어요» is not what people say about a list or a check: the window says «불러오지» (it also says «불러오는 중») and «확인하지»
  const LINES: Array<[string, string]> = [
    ...Object.entries(KO_WINDOW).map(([k, v]): [string, string] => [`chats.agentsWindow.${k}`, v]),
    ...SETTINGS_KEYS.map((k): [string, string] => [`settings.${k}`, KO_SETTINGS[k]!]),
  ];

  it('⭐no line the window shows or the delete path reuses holds a made-up team word', () => {
    const bad = LINES.filter(([, v]) => typeof v === 'string' && TEAM_MADE_UP.test(v)).map(([k]) => k);
    expect(bad).toEqual([]);
  });

  it('the second tab, the second step, the button and the dialog use the common words', () => {
    expect(KO_WINDOW.tabHire).toBe('에이전트 추가');
    expect(KO_WINDOW.stepTwoTitle).toBe('2단계 · 삭제');
    expect(KO_WINDOW.adminOnlyNote).toContain('삭제');
    expect(KO_SETTINGS.retireAgent).toBe('삭제');
    expect(KO_SETTINGS.retireAgentDialogConfirm).toBe('삭제');
    expect(KO_SETTINGS.retireAgentDialogTitle).toBe('{name} 삭제');
    expect(EN_WINDOW.tabHire).toBe('Add agent');
  });

  it('the made-up-word pattern itself: catches the words people reported, leaves ordinary words alone', () => {
    for (const bad of ['새로 들이기', '지우기', '2단계 · 지우기', '지우면 되돌릴 수 없어요', '세 갈래', '가름']) expect(TEAM_MADE_UP.test(bad), bad).toBe(true);
    for (const ok of ['에이전트 추가', '삭제', '삭제하면 되돌릴 수 없어요', '갈라진 길', '지우개']) expect(TEAM_MADE_UP.test(ok), ok).toBe(false);
  });
});
