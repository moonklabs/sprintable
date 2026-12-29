// 문서 app 단일화(2026-08-10 선생님 지시): app 자기 도메인 canonical 직지정(랜딩 301 제거로 app.sprintable.ai 가 자기 /llms.txt 를 직접 서빙).
// 본체 설정 화면(agent-api-key-manager)과 연결 창 키 화면(paired-chat/agent-keys)이 같은 주소를 쓰도록 한 곳에 둔다.
export const LLMS_URL = 'https://app.sprintable.ai/llms.txt';
