# session-door-v1 계약 — 서버 ↔ 감독자 «기기 세션 문» (초안 1 · 2026-12-17 · 카디르 · 검토 = 디디)

범위: 본체 맥의 **감독자**(앱 본체)와 **서버 자식**(번들 파이썬) 사이의 문 하나. 이 장은 **바이트 모양 · 메시지 · 칸 · 오류 낱말 · 벡터**를 정한다. 결속 줄 · 초대 · confirm 원자 조건 · 철회 같은 **서버 안 일**은 서버 설계(디디 메모 §1 ⓐ)가 정하고, 이 장은 그 결과가 문 위에서 어떻게 보이는지만 정한다. 설계 정본은 `gateway-design-v3-draft8` §2.2 · §4.2 · §4.4 · §6. 낱말·칸 이름이 두 곳에서 부딪히면 **이 장이 이긴다**.
상태 표시: **정함** = 이 장이 결정 · **읽음** = 코드 · 문서에서 본 사실 · **안 잼** = 측정하지 않은 것.

## 0. 이 장의 하나뿐인 사본
- **정본은 이 저장소(웹 · 공개)의 두 파일뿐**이다: `contracts/session-door-v1.md` + `contracts/session-door-v1-vectors.json`. 서버 시험(실 DB)은 같은 체크아웃에서 이 둘과 허용표 `contracts/wp-gateway-allow-v1.json`을 읽는다. 이유: 서버가 · 허용표가 · 서버 시험이 이미 여기 있고, 공개 저장소라 앱 쪽 CI가 비밀 없이 커밋 고정으로 받을 수 있다.
- **앱 저장소(감독자)에는 이 글의 사본을 두지 않는다.** 앱 저장소는 `contracts/door-pin.json` = `{ "web_repo": "moonklabs/sprintable", "commit": "<40 hex>", "files": { "<경로>": "<sha256>" } }` 한 파일만 가진다. `scripts/fetch-door-contract.mjs`(앱 저장소 · 문 조각의 첫 PR)가 **그 커밋의** 두 파일(+ 허용표)을 받아 sha256을 핀과 대조한 뒤 git이 무시하는 `.door-contract/`에 놓고, 감독자 시험은 **그것만** 읽는다. 받은 바이트 ≠ 핀 · 핀이 가리키는 파일이 그 커밋에 없음 · 다운로드 실패 = **앱 CI RED**(안 받고 통과하는 길 없음). 로컬에서는 `SPRINTABLE_WEB_CHECKOUT=<경로>`가 있으면 그 체크아웃의 같은 경로 파일을 **같은 sha256으로** 대조한다(네트워크 없이 · 같은 판정 함수).
- 서버 쪽 대칭: 이 저장소의 `backend/tests/test_5153_session_door_contract.py`가 벡터 파일을 **자기 기준 코드로 다시 만들어 비교**한다 — 벡터를 손으로 고치거나 한쪽 규칙만 바꾸면 빨강. 같은 벡터를 감독자는 TypeScript로 다시 계산한다(다르면 앱 쪽 빨강).
- **허용표**: 지금 두 저장소에 바이트 같은 사본이 있다(sha256 `bfdae1bd…fff039d` · 측정함) — 앱 쪽은 손으로 옮기고 해시만 핀한다(`contracts/wp-policy-table.json`). 이 장은 새 사본을 만들지 않는다. 허용표를 이 핀 길(`door-pin.json`)로 옮겨 앱 쪽 사본을 없애는 일은 문 조각 첫 앱 PR에서 한다(**정함** · 그 PR 前엔 지금의 해시 핀이 그대로 판정).
- **받은 뒤에도 다시 해시한다**: 감독자 시험이 `.door-contract/`를 **읽을 때마다** 핀의 sha256과 다시 대조한다(받을 때 한 번이 아님 — 받은 뒤 손으로 고친 사본은 다음 읽기에서 RED). 읽는 함수는 하나(`readDoorContract`)이고 시험은 이 함수로만 읽는다.
- **지금 상태(정직)**: 앱 저장소에는 아직 `contracts/door-pin.json` · `scripts/fetch-door-contract.mjs` · `readDoorContract`가 **없다** — 문 조각 첫 앱 PR이 만든다. 그 PR이 병합되기 前에는 위 앱 쪽 강제는 문장일 뿐이다.
- **한계(정직)**: 이 저장소는 앱의 핀이 뒤처졌는지 알 수 없다. 이 두 파일을 바꾸는 PR은 본문에 «앱 `door-pin.json` 올림 필요»를 적는다(강제 아님).

## 1. 문의 몸 (정함)
- **통로**: 감독자가 서버 자식을 띄울 때 넘긴 **이름 없는 `socketpair` 한 끝**(경로 · 리스닝 소켓 없음 · 웹 포트에 이 길 0). 서버는 시작 때 이 FD에서 **한 연결만** 받는다. 서버는 감독자의 **직접 자식**이어야 한다(중간 실행기 금지 — 아래 신원 칸이 부모 pid로 계산됨).
- **열쇠**: per-start 32바이트 CSPRNG. 감독자가 **상속 파이프 FD로만** 준다(argv · env · 파일 아님 · 다른 자식으로 안 넘기고 부모 쪽 복사본은 즉시 폐기). FD 번호 · 파일 액션은 서버 자식 띄우는 조각(앱)이 정하고, 이 장은 «문 FD 하나 + 열쇠 FD 하나 · 그 밖 상속 FD 0 · 모두 `CLOEXEC`»만 요구한다.
- **틀(frame)**: `u32 BE 길이 ‖ 본문`, 길이 ≥ 1 · ≤ `frame_message_max`(= 1 + 8 + 4 + 262,144 + 32 = 262,189). 길이 0 · 상한 초과는 **본문을 기다리기 前에** 연결을 닫는다(`wp-link-frame.ts`와 같은 규칙).
- **채널 기계**(앱의 `wp-channel-proto.ts`와 **같은 바이트 모양** · 이름만 다름): `HELLO = 0x01 ‖ version(1)=1 ‖ nonce(32)` · `PROOF = 0x02 ‖ mac(32)` · `RECORD = 0x03 ‖ seq(u64 BE) ‖ len(u32 BE) ‖ payload ‖ mac(32)`. `lp(x) = u16 BE 길이 ‖ x`. 양쪽이 먼저 HELLO를 하나씩 보내고, **상대의 HELLO에 대한 PROOF**를 보내며, 둘 다 통과한 뒤에만 RECORD를 읽는다.
  - 역할: `server` · `supervisor`. 신원 `idServer` = 서버 프로세스의 pid(u32 BE · 4바이트) · `idSupervisor` = 감독자 pid(u32 BE · 4바이트) — 서버는 `os.getpid()` · `os.getppid()`, 감독자는 자기 pid · 자식 pid. (**커널 서명 검사가 아니다** — §2.3.)
  - `proof(응답하는 쪽) = HMAC-SHA256(열쇠, lp(라벨) ‖ lp(묻는 쪽 nonce) ‖ lp(답하는 쪽 nonce) ‖ lp(idServer) ‖ lp(idSupervisor))`, 라벨 = 서버의 PROOF는 `door-v1-srv` · 감독자의 PROOF는 `door-v1-sup`.
  - `방향 열쇠 = HMAC-SHA256(열쇠, lp(라벨) ‖ lp(서버 nonce) ‖ lp(감독자 nonce) ‖ lp(idServer) ‖ lp(idSupervisor))`, 라벨 = 서버가 보내는 쪽 `door-v1-key-srv2sup` · 감독자가 보내는 쪽 `door-v1-key-sup2srv`. `record mac = HMAC-SHA256(보내는 쪽 방향 열쇠, 0x03 ‖ seq ‖ len ‖ payload)`.
  - 라벨이 **데몬 통로(`ipc-v1-*`)와 달라서** 그 통로의 PROOF · RECORD는 이 문에서 아무것도 아니다. 반사된 PROOF · 다른 연결의 RECORD · 이미 쓴 번호 · 건너뛴 번호 · MAC 불일치 · 인증 前 RECORD · 다른 버전 HELLO = 연결을 **영구히 닫는다**(다음 메시지를 시도하지 않음). 닫히면 열쇠를 지운다.
- **RECORD의 payload** = UTF-8 JSON 객체 하나(§3), ≤ `record_payload_max`(262,144 B). 요청 한 개 = 레코드 한 개.
- **번호 범위**: `seq`는 양쪽 모두 **2^53 − 1 미만**이어야 한다(앱의 채널 기계가 `Number.MAX_SAFE_INTEGER` 이상을 거절 — 같은 한계를 이 문에도 둔다). 그 값에 닿으면 채널을 닫고 문을 새로 연다(열쇠도 새것).
- 시간 상한(HELLO·PROOF 마감 · 요청 하나의 마감 · 동시 처리 수)은 **정함 아님 · 안 잼**(§9).

## 2. 정한 것 넷

### 2.1 초대 ID
- **줄 위(wire) 형식**: 소문자 16진 **32자**(= CSPRNG 128비트), 정규식 `^[0-9a-f]{32}$`. 대문자 · 길이 틀림 · 구분 기호 포함 · 앞뒤 공백 = `bad_request`. 서버는 이 길이 · 철자로만 받는다.
- **사람에게 보이는 형식**: 같은 32자를 **4자씩 8묶음 · 하이픈 · 대문자**(`0011-2233-…-EEFF`). **전체를 보인다**(앞자리만 잘라 보이지 않음). 눈으로 대조하는 일은 8자리 확인 번호(pairing-v3 SAS)와 이 전체 표기가 한다.
- 초대 ID는 **서버가 만들고**(`create_invitation`의 결과) 기기가 보내는 값이 아니다. 페어링 QR · 코드와의 연결 `pairing_ref → invitation_id`는 **호스트 안에서만**(줄 위에 안 나감).
- 이 낱말이 지금 `pairing-v3-contract.md`에는 0건이다(읽음). 이 장이 형식의 **정본**이고, `pairing-v3` §6에는 «초대 ID 형식 = session-door-v1 §2.1» 한 줄만 둔다(앱 저장소의 작은 PR · 본문 사본 없음).

### 2.2 터치 ID 맥과 암호만 되는 맥
**서버가 «터치 ID 맥»을 아는 길은 단 하나다 — 소유자 폰(`approver`)이 승인한 Secure Enclave 공개키에 대한, 이 작업에 묶인 서명.** 그 밖의 모든 경우 서버는 `requires_approver = true`로 적는다(안전한 쪽). 글자로 못박는 규칙(아래 `R` · `M` · `A` 줄은 기준 코드의 같은 문장과 **글자 그대로** 같아야 하고 아니면 시험이 빨갛다. **규범은 이 줄들과 벡터뿐이고, 줄 밖의 설명 글이 이것과 어긋나면 줄 · 벡터가 이긴다**):
- **R1** A `password` presence always gives `requires_approver = true`.
- **R2** A signature counts as Touch ID only if the key named by `presence.key_id` is `attested` when the operation is decided — the `key_state` that `presence_challenge` answered is a hint and is never used for the decision.
- **R3** `key_id` is `SHA-256` of the public key's X9.62 bytes (hex) — a caller never chooses it (a registration that sends one is `bad_request`; a `presence.key_id` that is not the hash of the registered public key is `presence_bad_signature`), so one `key_id` is one public key for ever; registering it again is a no-op and never changes its state.
- **R4** A key is `attested` only when the owner's phone (`approver` DeviceKey) approved that `key_id`; a key in any other state is treated as `password`.
- **R5** Every operation that needs a presence signs its own message (§2.2): the signature covers the operation name, the evidence's `kind` and `key_id`, every value of that operation's field list and the server's nonce — and the server uses no value from the request that is not in that list.
- **R6** Counters of 64 bits (`generation`) travel as decimal strings; both senders write every other number as plain digits (no fraction, exponent, sign or leading zero) — a receiver that can see the text rejects anything else, a receiver that cannot (JSON.parse) accepts exactly the integers of the allowed range; a boolean, a string or a non-integer where a number is wanted is `bad_request`.
- **R7** A request whose `id` was already used on this connection, or one that arrives while another is open, closes the channel (no answer is sent).
- **R8** A refused `confirm` carries `abort: true` exactly when its error is one of the list in §6 (`confirm` aborting errors); every other error leaves `abort: false` — the attempt is still pending and may be tried again.
- **R8b** An ended attempt ends its invitation: a `confirm` refused with `abort: true`, an `abort`, and a lease that ran out (120 s after `consume`) all leave the invitation `invitation_expired` (after a refused `confirm` the host's `abort` does it; a lapse is found by the next call on that invitation) — a new try needs a new `create_invitation`. One invitation = one `binding_id` (the server picks it when the invitation is made and returns it; `consume` compares the signed value with it) = one signed tuple. A refusal with `abort: false` leaves the attempt as it was (same id).
- **R9** A registration is accepted only with `kind: "se"` and a signature that verifies under the very public key being registered (`password`, no signature or another key's signature is `presence_missing` or `presence_bad_signature`); it registers the key as `unattested` and nothing more.
- **R10** A nonce is valid once, for 60 seconds from its issue by the server's own clock, for the host it was issued to; the state of the key is read when the operation is decided, not when the nonce was issued.

**증거 모양**(`presence` · `create_invitation` · `consume` · `confirm` · `presence_key_register`): `{ "nonce": "<32 hex>", "kind": "se" | "password", "key_id"?: "<64 hex>", "sig"?: "<DER hex>" }`. `kind: "se"`는 `key_id` · `sig`가 반드시 있다. 증거가 없거나(`kind` 없음) → `presence_missing`, nonce를 모르거나 이미 썼거나 60초가 지났으면 → `presence_stale`, 서명이 이 작업 · 이 키에 안 맞거나 `key_id`가 모르는 키면 → `presence_bad_signature`. 결정표(`vectors.presence.decision`)가 `(kind, key_id의 키 상태, 서명 유효)` → `requires_approver`를 고정한다: 오직 **`se` + `attested` 키 + 유효한 서명**만 «필요 없음».
- **작업 메시지** = `"door-v1-presence" ‖ lp(op) ‖ lp("se") ‖ lp(key_id) ‖ lp(아래 칸 1) ‖ … ‖ lp(nonce 16바이트)` — 연산마다 칸 목록이 다르다(모든 칸은 줄 위 문자열의 UTF-8 · 이 목록이 **서버가 서명 뒤에 쓰는 요청 값의 전부**여야 한다 · R5). 칸이 둘 이상 겹치는 문자열은 없다(모두 `lp`). `project_ids`는 오름차순으로 `,`로 이은 한 문자열, `generation`은 십진 문자열, `ttl_s`는 십진 문자열, `account_ref`는 `device_only:<표시 이름>` 또는 `member:<user_id>`, `public_key_x962_hex`는 소문자 hex:
- **M** `consume`: host_id, invitation_id, binding_id, pin_type, pin_id, account_id, role, scope_hash, app_key_hash, host_instance_nonce
- **M** `confirm`: host_id, invitation_id, binding_id, pin_type, pin_id, account_id, role, scope_hash, app_key_hash, host_instance_nonce, generation, attempt_handle
- **M** `create_invitation`: host_id, kind, account_ref, max_role, org_id, project_ids, ttl_s
- **M** `presence_key_register`: host_id, public_key_x962_hex

- **v1 `password` 증거 = 초대당 한 번의 사람 확인(PO 12-18)**: 감독자는 사람 확인(암호)을 초대를 만들 때만 받고, 같은 초대의 `consume` · `confirm`에는 그 확인이 유효한 동안(= 감독자 메모리에서 그 초대의 만료 · abort · 끝난 시도(R8b) · 감독자 재시작 前까지) 연산 직전에 `presence_challenge`로 받은 **새 nonce**만 붙여 `{nonce, kind:"password"}`를 보낸다(다시 쓰는 nonce 없음). 서버는 `password` 증거를 연산마다 **똑같이** 본다(nonce를 이 호스트에 한 번 · 60초 · R1로 `requires_approver = true`) — «초대당 한 번»을 서버가 세지 않는다. v1은 R1로 모든 결속이 `requires_approver`이고 `confirm`은 폰 서명 승인(§2.5)이 있어야만 열린다. `se`가 열리면 R5대로 연산마다 새 서명이다.
- **nonce는 서버가 낸다**: `presence_challenge { host_id, key_id? }` → `{ nonce(32 hex = 16바이트), expires_in_s: 60, key_state }` (`key_state`는 **그 `key_id`의 키** 상태 · `key_id`가 없거나 모르면 `none`). 한 번만 쓰이고(서버가 쓴 nonce 표에 원자적으로 남김) 60초 뒤 죽는다 — **시계를 감독자에게 묻지 않는다**. `key_state`(`none` | `unattested` | `attested`)는 **화면에 보이는 힌트**일 뿐 판정에 쓰지 않는다(R2).
- **공개키가 서버에 등록되는 때**: ① 소유자가 **그 맥에서 «사람 초대» 기능을 처음 켜는 한 번의 등록**(`presence_key_register`, 터치 ID 맥에서만) — 이때 서버 상태는 `unattested`. ② 소유자 **폰(`approver`)이 그 `key_id`(지문)를 보고 DeviceKey로 승인해야** `attested`가 된다(문 밖 · 서버의 기존 폰 서명 길 · R4). `unattested` 키의 서명은 `password`와 똑같이 취급한다. 이유: 서버는 키가 진짜 Secure Enclave 키인지 증명서 없이 알 수 없으므로(같은 사용자 프로그램이 소프트웨어 키를 «터치 ID»라고 등록하는 길을 막아야 함) **사람이 가진 폰이 그 키를 한 번 본다**. 폰이 없으면 터치 ID 맥의 이점이 없고 폰 승인 길로 가는 것이 같은 높이다(설계 §6 (나+)).
- 지문이 바뀌어 키가 무효가 되면(생체 세트 변경) 서명이 안 만들어지므로 자연히 `password` 길이 된다 — 서버 쪽 해제 작업은 없음.

### 2.3 서버는 커널 상대 신원을 직접 보지 않는다
**정함: 서버(파이썬)는 `LOCAL_PEERTOKEN` · `SecCodeCheckValidity`를 부르지 않는다. 감독자가 서버를 띄울 때 하는 확인 + per-start 열쇠 + 양방향 challenge로 갈음한다.**
- 이유(한 줄): 문의 반대편은 감독자가 만든 `socketpair`의 한 쌍뿐이라 그 FD를 쥔 쪽 + 같은 실행의 열쇠를 가진 쪽만 PROOF를 만들 수 있고, 서버가 ctypes로 Security.framework를 부르는 무게(번들 파이썬 · 서명 지정 요구 동기화)에 비해 **얻는 것이 «상대가 감독자 바이너리인가»인데 그 FD는 감독자 외에는 쥘 수 없기 때문**이다.
- 대신 감독자가 한다: 서버 자식을 띄우기 前에 **자기가 띄우는 서버 바이너리**를 확인하고(앱의 5c 포장 검사가 번들을 고정함) · 자식 pid가 곧 서버 pid이며 · 열쇠 FD를 그 자식에게만 넘긴다. 서버의 확인은 «FD 위에서 열쇠로 PROOF가 맞음 + `getppid()`가 신원 칸의 감독자 pid와 같음»까지다.
- **잔여(정직)**: 같은 사용자의 다른 프로세스가 감독자의 열쇠 FD나 서버의 FD를 **디버거로 붙여** 읽는 길은 이 문의 보장 밖이다(앱의 강화된 런타임 · 디버그 권한 없음 · 5c의 권한 파일 검사가 막는 것) — 설계 §5.1과 같은 선언.
- 이 걷기(대역 감독자)로는 커널 신원 부분을 재지 않는다(디디 메모 §4와 같음).

### 2.4 한 사본
§0 그대로. 한 줄 요약: **정본 = 웹 저장소 · 앱은 `contracts/door-pin.json`(커밋 + sha256)으로만 읽음 · 불일치 = 앱 CI RED · 손으로 옮기는 사본 0.**

### 2.5 소유자 폰의 승인 서명 (문 밖 · 서버의 승인 기록)
**누가 «소유자 폰»인가: 호스트 감독자가 문으로 올려 준 `approver` 핀의 `phoneSpki` 목록(`set_approver_pins`) — 이 목록의 권위 = 감독자(기준선 · PO 12-18).** 서버는 그 호스트의 목록에 있는 키의 서명만 승인으로 읽고, **`confirm`이 열리는 순간에도 그 키가 목록에 있어야 한다**(폰을 호스트에서 뺀 순간 그 폰의 승인은 무효 · 다시 넣으면 다시 유효). 서명은 앱이 폰에서 만든다. 그 «승인»은 호스트 감독자가 문으로 나르거나(`approve_binding` op · §3 · 폰 승인 길 H · PO 12-19) 서버 경로로 보낸다(문 밖 · 라우트는 S7). 이 절은 **무엇에 서명하는가**를 못박고, 문 위의 모양은 §3 · §6이 정한다.
- **S1** The signature is ECDSA P-256 / SHA-256 (DER, hex) by a phone's DeviceKey over `"door-v1-approval" ‖ lp(op) ‖ lp(key_id) ‖ lp(each value of THAT operation's list) ‖ lp(nonce 16 bytes)`; `key_id` is the SHA-256 (hex) of the phone's SubjectPublicKeyInfo (DER, 91 bytes) as the host listed it.
- **S2** The nonce is the one `presence_challenge` gives for the host (once, 60 seconds, that host) — a nonce spent by an approval is spent for presence too; the server uses no value from the request that is not in the operation's list, except the binding it names (which must be the list's `binding_id`).
- **S3** `approve_binding` covers the binding's own tuple AND its `generation`: the server compares every value with the binding row at that moment (`tuple_mismatch` on any difference); an approval is for ONE binding at ONE generation and opens `confirm` only for that pair, while its key is still on the host's list; a binding that is not `pending` is `not_pending`.
- **S4** `acknowledge_notice` is «I saw the new device» and approves nothing (a binding that needs an approver stays `approver_required` after it); `revoke_notice` ends the binding (reason `owner_phone`) and acknowledges the notice; a notice is acknowledged once, and nothing but a listed phone's signature acknowledges or revokes it (not the host, not the owner's web session, not the local bootstrap).
- **S5** `confirm` 시점에 승인한 키가 호스트 목록에 없으면(폰을 뺌 · 목록을 바꿈) 문 낱말은 §6 `approver_required`다(결속은 pending 그대로 · `abort:false` — 같은 승인 기록은 키가 목록에 돌아오면 다시 유효). 감독자는 `ready` 뒤 **첫 `create_invitation` 前에 `set_approver_pins`를 올린다**; 한 번도 안 올린 호스트의 목록은 비어 있다(서버는 그렇게 본다 — 어떤 키도 `approver_unknown`이라 승인이 불가능하고 `confirm`은 `approver_required`). 서버는 올린 목록을 저장하므로 `ready`마다 다시 올려도 같은 결과다.
- **S** `approve_binding`: host_id, binding_id, pin_type, pin_id, account_id, role, scope_hash, app_key_hash, host_instance_nonce, generation
- **S** `acknowledge_notice`: host_id, binding_id, pin_id, account_id, role, scope_hash
- **S** `revoke_notice`: host_id, binding_id, pin_id, account_id, role, scope_hash
- **S** `authorize_secret_op`: host_id, binding_id, generation, request_handle, op, agent_id, args_hash
- **S6** `authorize_secret_op` (story 5236) is the phone's «yes» to ONE secret operation a connected computer asked for (`op` = `agent_key_issue` · `agent_key_revoke`): the server wrote the request (its exact arguments · the binding at its generation · a 4-digit confirm code the phone and the computer both show) and the supervisor listed it (`open_secret_op_requests`); the phone shows EVERY argument (the agent · the whole tool scope · the expiry · the number of keys that stop · the computer that asked · the confirm code), computes `args_hash` from what it shows (vectors `secret_op`: ids lower-case · scope ascending without repeats · expiry in UTC to the second) and signs per S1 over the 7 values above. The server compares every value with the request's own row (`tuple_mismatch`), requires the request to be open (not approved · not spent · not ended · made less than 60 s ago: `secret_request_not_open`) and its binding to be `confirmed` at the same generation (`binding_revoked` · `generation_mismatch`), and writes the approval — which the route that does the work spends ONCE, within 60 s, in the transaction that also makes or ends the key, by one statement that names the binding · generation · operation · agent · `args_hash` and finds the signing key still on the host's list. Reachable from this door only (the supervisor's FD) — never from a web route, the local bootstrap or a person's session.
- 승인 쪽 오류 낱말(서버 서비스의 낱말 · 웹 경로는 이대로 · 문 op `approve_binding`은 이 중 `approver_missing` · `approver_unknown` · `approval_bad_signature` · `not_pending`을 §6에 올려 쓰고 `bad_request` · `presence_stale` · `tuple_mismatch` · `binding_unknown`은 §6에 이미 있다): `bad_request` · `presence_stale`(nonce) · `approver_missing`(증거 없음) · `approver_unknown`(그 호스트 목록에 없는 키) · `approval_bad_signature` · `tuple_mismatch` · `binding_unknown` · `not_pending` · `notice_unknown` · `already_acknowledged`.
- **`attest_key`(= R4의 «폰이 `key_id`를 승인»)는 이 조각에 없다**: v1 증거는 `password`뿐이라 `se` 키를 `attested`로 올릴 일이 없다. `se` 조각을 열 때의 필수 항목은 §9.

## 3. 메시지
- **요청**(감독자 → 서버): `{"v":1,"id":<u32>,"op":"<op>","args":{…}}`. `id`는 감독자가 고르고 연결 안에서 **다시 쓰지 않는다**. 한 번에 하나만 살아 있다(서버는 응답 前에 다음 요청을 읽지 않음 · 줄 서기는 감독자 몫).
- **응답**(서버 → 감독자): 성공 `{"v":1,"id":<같은 id>,"ok":true,"result":{…}}` · 실패 `{"v":1,"id":…,"ok":false,"err":"<§6 낱말>","detail"?:"<≤ 120자 · 비밀 없음>"}`. 모르는 칸은 서버가 **무시하지 않고** `bad_request`.
- **밀어 알림**(서버 → 감독자 · `id` 없음): `{"v":1,"push":"<이름>",…}` — §4.
- 모든 id 칸: `host_id` · `pin_id` = 1~128자(서버의 `gateway_bindings` 제약과 같음 · 읽음) · `binding_id` · `account_id` · `org_id` · 프로젝트 id = 소문자 UUID · `app_key_hash` = 소문자 hex 64 · `scope_hash` = 소문자 hex 64 · `invitation_id` = §2.1.
- `scope_hash = SHA-256("door-v1-scope" ‖ lp(org_id) ‖ u16 BE(프로젝트 수) ‖ lp(프로젝트 id)…)`, 프로젝트 id는 **오름차순 정렬 뒤**. 서버가 줄에서 다시 계산하며 호출자가 준 값은 권위가 아니다(§8 벡터).
- 역할 낱말 = `owner` · `admin` · `member`(서버 제약과 같음). `invited`는 `member`만.

| op | args | result |
|---|---|---|
| `presence_challenge` | `{ host_id, key_id? }` | `{ nonce, expires_in_s, key_state }` (`key_state`는 힌트 · R2) |
| `presence_key_register` | `{ host_id, public_key_x962, presence }` (`key_id`는 R3대로 서버가 계산 · 보내면 `bad_request`) | `{ key_id, state: "unattested" \| "attested" }` |
| `create_invitation` | `{ host_id, kind: "self"\|"invited", account: {mode:"device_only", display_name} \| {mode:"member", user_id}, max_role, org_id, project_ids([] 또는 하나 · v1), ttl_s(60..900), presence }` | `{ invitation_id, binding_id, expires_at_ms, account:{user_id, display_name}, role, scope_hash }` |
| `consume` | `{ host_id, invitation_id, binding_id, pin_type:"workspace", pin_id, app_key_hash, account_id, role, scope_hash, host_instance_nonce(32 hex), presence }` | `{ attempt_handle, generation, lease_expires_in_s, requires_approver }` |
| `confirm` | `{ binding_id, invitation_id, generation, host_id, pin_type:"workspace", pin_id, app_key_hash, account_id, role, scope_hash, attempt_handle, host_instance_nonce, presence }` — 튜플 칸은 서버가 결속 줄과 **대조**(다르면 `tuple_mismatch`) | 성공 `{ generation, state:"confirmed" }` · 실패 **오류 응답**에 `abort: true \| false` 칸(§6) |
| `abort` | `{ binding_id, generation, attempt_handle }` | `{ aborted: true \| false }` — 어긋나면 **오류 아님 · 완전한 no-op**(`aborted:false`) |
| `issue_session` | `{ host_id, pin_id, app_key_hash }` | `{ session_token, expires_in_s: 1800, binding_id, generation }` |
| `refresh_session` | `{ host_id, pin_id, app_key_hash, generation }` | 위와 같음(서버가 «철회 아님 + 세대 일치 + 소속 살아 있음»을 한 번에 비교 · 교체) |
| `list_bindings` | `{ host_id }` | `{ bindings: [{ binding_id, pin_id, kind, account:{user_id, display_name, device_only}, role, org_id, project_ids, state, generation, requires_approver, created_at_ms }] }` — 비밀 · 토큰 · 키 해시 없음 |
| `revoke` | `{ host_id, binding_id, reason: "owner_release" }` — `host_id`는 다른 op와 같은 모양(PO 12-20): 그 호스트의 결속만 철회하고 다른 호스트의 결속은 `binding_unknown` | `{ generation }` (철회는 접근을 줄이는 쪽이라 `presence` 없음) |
| `set_approver_pins` | `{ host_id, pins: [{ approver_pin_id, phone_spki }] }` — `pins`는 **통째 교체**(0~16개 · 빈 목록 = 전부 뺌 · 마지막 것이 이김 · `approver_pin_id`(= 폰의 핀 이름 · 결속의 워크스페이스 `pin_id`와 다른 것) 1~128자 · 중복 = `bad_request` · `phone_spki` = 소문자 hex 182자(P-256 SPKI DER 91바이트) · 곡선 밖 · 16 초과 = `bad_request`) | `{ count }`(저장한 개수 = 보낸 개수 · 중복이 `bad_request`라 항상 같다) (`presence` 없음: 이 목록은 호스트가 이미 가진 페어링 핀이고 승인은 폰 서명이 확인한다 · 권위 = 감독자 §2.5 · 서버는 호스트별로 저장하며 `ready`마다 다시 올려도 같은 결과) |
| `snapshot` | `{ host_id }` | `{ taken_at_ms, bindings: [{ binding_id, pin_id, app_key_hash, org_id, project_ids, state, generation }] }` — **호스트의 모든 결속**(권위 · 한 번에 · 실패하면 오류 — 감독자는 이때 C9 · 세션 · 갱신 전부 거절) |
| `approve_binding` | `{ host_id, binding_id, generation, pin_type:"workspace", pin_id, account_id, role, scope_hash, app_key_hash, host_instance_nonce, approval:{ nonce, key_id, sig } }` — 폰의 서명(S1)을 감독자가 나름: 칸 열 개는 **감독자가 자기 결속 표에서 지은 값**이고 폰에서 온 것은 `approval` 셋뿐(`nonce` = 소문자 hex 32 · `key_id` = 소문자 hex 64 · `sig` = DER hex)이라 중계가 튜플을 바꾸지 못한다 · 서버가 서명 뒤에 쓰는 값은 S의 `approve_binding` 칸 열 개뿐 · `presence`는 이 op에 없다(사람 확인이 아니라 폰 서명) | `{ binding_id, generation, state:"approved" }`(`generation`은 서명한 칸의 값 · 서버 서비스는 성공만 돌려주고 문 처리기가 이 결과를 만든다) · 실패 낱말 = `bad_request` · `approver_missing` · `approver_unknown` · `approval_bad_signature` · `presence_stale` · `tuple_mismatch` · `binding_unknown` · `not_pending` (`abort` 칸은 `confirm`만 가진다) · **검사 순서(서버 서비스와 같다 · 앞에서 걸리는 낱말 하나만 답한다)**: 1 `bad_request`(문 처리기가 서비스 前에 거르는 칸 모양: 모르는 칸 · 열 칸 중 빠진 칸(`approval` 자체가 빠진 것은 2단계) · 열 칸의 철자 · `approval`의 모르는 키 · 문자열이 아닌 값) → 2 `approver_missing`(`approval`이 없거나 객체가 아님) → 3 `presence_stale`(`nonce`가 hex 32가 아님) → 4 `approver_missing`(`key_id` 또는 `sig`가 빔) → 5 `approval_bad_signature`(`key_id` · `sig`의 철자 틀림) → 6 `presence_stale`(nonce를 모름 · 다른 호스트 것 · 이미 씀 · 60초 지남 — **여기서 nonce가 소진된다**) → 7 `approver_unknown`(키가 호스트 목록에 없음) → 8 `approval_bad_signature`(서명 검증 실패) → 9 `binding_unknown` → 10 `not_pending` → 11 `tuple_mismatch` ‖ 결속은 **서명이 맞은 뒤에야 읽는다**(유효한 승인자 서명 없이는 결속이 있는지 · pending인지 물을 수 없다) · 6단계 이후의 실패는 nonce를 되돌리지 않고 1~5단계의 실패는 쓰지 않는다(S2) · 결속이 pending이 아닌 모든 상태(확정됨 · 철회됨 · 끝남)는 `not_pending` 하나이고 이 op는 `binding_revoked` · `lease_expired`를 답하지 않는다 · pending 결속의 임대는 보지 않는다(임대 만료 직전 · 직후의 승인도 성공일 수 있고 `confirm`이 임대로 거절한다) · 같은 세대의 두 번째 승인은 오류가 아니라 성공이다(처음 것이 남는다) |
| `authorize_secret_op` | `{ host_id, binding_id, generation, request_handle, op:"agent_key_issue"\|"agent_key_revoke", agent_id, args_hash, approval:{ nonce, key_id, sig } }` — 폰의 서명(S1 · S6)을 감독자가 나름: 일곱 칸은 **감독자가 `open_secret_op_requests`로 받은 요청에서 지은 값**이고 폰에서 온 것은 `approval` 셋뿐 | `{ request_handle, state:"approved" }` — 승인은 그 요청 하나 · 60초 · 한 번(쓰는 것은 서버의 그 라우트) · 실패 낱말은 `bad_request` · `approver_missing` · `presence_stale` · `approver_unknown` · `approval_bad_signature` · `secret_request_unknown` · `binding_revoked` · `generation_mismatch` · `secret_request_not_open` · `tuple_mismatch` |
| `open_secret_op_requests` | `{ host_id }` | `{ requests: [{ request_handle, binding_id, generation, op, agent_id, agent_name, key_id, tool_scope, expires_at, active_keys, pin_id, confirm_code, args_hash, created_at_ms }] }` — 이 호스트에서 **승인을 기다리는** 요청(60초 안 · 결속이 그 세대로 `confirmed`) · 폰이 읽고 서명할 모든 값 · 비밀 없음 |
- **초대를 만든 이(PO 12-20)**: `create_invitation`에는 «만든 이» 칸이 없다 — **문 처리기가** 정한다(초대 서비스는 만든 이를 인자로 받아 그 역할만 읽으므로, 이 규칙은 서비스가 아니라 문에서 지켜진다). `kind:"self"`는 `account.user_id`(소유자 본인). `kind:"invited"`는 **이 호스트의 그 조직에서 `confirmed`된 `self` 결속의 계정**(«이 컴퓨터에서 켜기» 한 그 사람 · 서로 다른 계정이 **정확히 하나**일 때만 — 둘 이상이면 아무도 만든 이로 고르지 않고 `role_forbidden`)이고, 서버는 그 계정의 그 조직 안 **지금 살아 있는 역할(소유자 · 관리자)** 을 매번 다시 읽는다(내려갔으면 초대 거절). 그 호스트에 `confirmed`된 `self` 결속이 없으면 `role_forbidden`(앱 화면은 «먼저 이 컴퓨터를 켜야 해요» 쪽이 맞다). 인자 칸은 그대로다.
- **프로젝트 범위는 v1에서 하나뿐(PO 12-19 가름)**: 서버의 초대 · 결속 줄은 `project_id` 하나(없으면 null)만 갖는다. 그래서 `create_invitation`의 `project_ids`는 **`[]` 또는 딱 하나**이고, **둘 이상은 `bad_request`**(서버가 초대를 만들기 前에 거절). 감독자 쪽 초대 만들기도 둘 이상을 보내지 않는다. 배열 모양을 지키는 이유는 줄 위의 서명 · `scope_hash` 철자를 바꾸지 않기 위해서다(`project_ids`는 오름차순으로 `,`로 이은 한 문자열 — 하나일 때는 그 하나). 여럿을 허용하는 것은 서버 줄이 여러 프로젝트를 갖게 되는 때의 계약 개정이다.
- **결속 줄의 범위(PO 12-19)**: `list_bindings`와 `snapshot`의 모든 줄(상태가 무엇이든)은 그 결속의 **지금 범위**를 싣는다 — `org_id`(소문자 UUID) · `project_ids`(소문자 UUID의 배열 · `[]` 또는 딱 하나 · 위 줄과 같은 모양). 값은 서버가 결속 줄에 가진 그대로이고(바뀐 범위는 다음 `snapshot`에 바뀐 채로 나온다 · 5초 따라잡기), `scope_hash`(§3 · 이 장의 `scope_hash` 정의 줄)가 가리키는 범위와 같은 것이다. 이유: 감독자가 다시 시작하면 결속 표는 `snapshot`만으로 다시 서는데, 줄에 범위가 없으면 이미 연결된 둘째 컴퓨터의 요청을 어느 프로젝트에 허용할지 몰라 전부 거절해야 한다 — 그러면 본체 앱을 업데이트하거나 껐다 켤 때마다 다시 초대해야 한다. 칸이 빠졌거나 모양이 틀린 줄이 하나라도 있으면 그 답은 **읽을 수 없는 답**이다(`snapshot`이면 감독자는 이를 `snapshot` 실패로 다룬다 · 위 `snapshot` 줄). **`project_ids: []`는 «조직 전체»(정함 · PO 12-19)**: 서버 줄의 `project_id`가 null이면 줄 읽기가 프로젝트 항(존재 · 같은 조직 · 프로젝트 역할)을 건너뛰고 역할은 min(조직 역할, 결속 최대 역할)만 남는다(서버 읽기로 확인 · 디디군) — «아무 프로젝트도 아님»이라는 상태는 서버에 없다. `[id]`는 그 프로젝트 하나다. 감독자는 `[]` 줄을 «범위 모름»으로 거절하지 않는다(거절하면 «내 다른 컴퓨터» 초대가 막힌다).
- 입력은 **감독자가 M1–M4 검증으로 얻은** `host_id · pin_id · app_key_hash`뿐(요청이 지정 못 함). 사람 · 역할은 입력이 아니다(서버가 줄에서 읽음 · `consume`의 `account_id` · `role`은 초대와 **대조되는** 값).
- **표시 이름(`account:{mode:"device_only"}`)**: 서명하는 이름은 앞뒤 공백을 지운 값(파이썬 `str.strip`)이고(다듬지 않은 철자로 서명하면 서명이 이 작업의 값에 안 맞는 것이므로 `presence_bad_signature`), 서버는 그 값을 **그대로** 저장하고 돌려준다 — 유니코드 정규화 · 안쪽 공백 줄임 · 자르기 없음. 길이 1~80의 단위는 **코드 포인트**(파이썬 `len` · 이모지 하나 = 1 · 자바스크립트 `length`(UTF-16)가 아님)이고, 밖이면 줄이지 않고 거절한다(`bad_request` · 서버 안쪽 낱말은 `bad_name`). 예(`backend/tests/test_5216_gateway_invitation_realdb.py` `test_02b`): 이모지 80개 = 통과(UTF-16으로는 160) · 81개 = 거절 · `e`+결합 악센트(분해형)는 분해형 그대로 돌아온다. `member` 계정의 `display_name`은 보낸 값이 아니라 그 계정에 저장된 이름이다.
- **숫자(R6)**: `id`는 0 … 4294967295의 JSON 정수. `generation` 같은 64비트 세대는 **십진 문자열**(`^(0|[1-9][0-9]{0,19})$` · 2^64 − 1 이하 · 이 표의 `generation`은 모두 문자열). 그 밖의 숫자(`ttl_s` · `expires_in_s` · `*_ms`)는 2^53 − 1 이하 JSON 정수. 소수 · 지수 · 불리언 · 문자열인 숫자 = `bad_request`.
- **요청 줄 서기(R7)**: 이미 쓴 `id` · 앞 요청의 응답 前에 온 요청 = 채널을 닫는다(응답 없음). 감독자는 한 번에 하나만 보낸다.
- **응답 모양**(벡터 `response_shapes`): 성공 `{"v":1,"id":7,"ok":true,"result":{…}}` · 오류 `{"v":1,"id":7,"ok":false,"err":"<낱말>"}`(+ 선택 `detail`) · `confirm` 거절 `{"v":1,"id":7,"ok":false,"err":"<낱말>","abort":true}` · `abort`가 할 일이 없을 때 `{"v":1,"id":7,"ok":true,"result":{"aborted":false}}`.
- `session_token`은 불투명 문자열(≥ 43자 · base64url 글자와 점 `.` — 서버가 내는 것은 base64url 세 조각을 점으로 이은 서명된 토큰이라 점이 둘 있다) — **모양은 서버가 정한다**(§9). 감독자는 값을 해석하지 않고 상류 요청에만 붙인다.

## 4. 서버가 먼저 보내는 것
- `{"v":1,"push":"ready","server_gen_id":"<32 hex>"}` — 채널이 열린 직후 **한 번**. 감독자는 이 값을 기대값으로 저장한다(상류 소유 증명 §3.5와 같은 값). 이 알림 前의 요청 = `not_ready`. **서버는 문이 준비되기 前에 게이트웨이 세션을 발급하지 않는다.**
- `{"v":1,"push":"revoke","binding_id":"…","pin_id":"…","generation":"<u64 십진 문자열>"}` — 철회가 **커밋된 뒤** 서버가 아웃박스에 먼저 적고 보낸다. 감독자는 받으면 핀 잠금 아래 live 철회를 한다. 못 닿으면 감독자가 5초 안에 `snapshot`으로 따라잡는다(설계 §4.4 ②).

## 5. event_stream 줄 (예약 · 아직 켜지 않음 — PO 12-17: 읽기 → 쓰기 → event_stream 순서로 켠다)
이 줄은 문이 아니라 **허용표의 `web` 항목 한 줄**(`GET /api/event-stream` · `response_kind: event_stream`)이 파이프 위에서 나르는 모양이다. 미르코의 화면이 맞춰 짓도록 모양만 못박는다. **켜지는 때는 B4 뒤**(§9).
- **머리(요청)**: `GET /api/event-stream`, 허용 머리는 `Accept: text/event-stream` 하나와 **`Last-Event-ID`**(다시 잇기 때만 · `^[0-9A-Za-z._:-]{1,128}$` · 감독자는 **받은 값을 그대로** 서버에 넘기고 **스스로 만들지 않는다**). 쿼리 키는 없음(`last_event_id`를 쿼리로 보내는 길은 허용표에 안 적음 — 머리 하나만).
- **머리(응답)**: 상태 `200` · `Content-Type: text/event-stream` · `Cache-Control: no-store`(게이트웨이가 다시 씀). 몸은 **이벤트 단위 레코드**(표준 SSE 알고리즘으로 감독자가 다시 직렬화 · 레코드 하나 ≤ 16 KiB · 너무 큰 · 모호한 이벤트는 RESET).
- **끊김**: 스트림은 감독자의 하드 수명 **55초**에서 `END`로 끝난다(오류가 아님). 철회 알림이 오면 큐를 비우고 `RESET`. 서버가 5초마다 결속을 다시 읽어 어긋나면 생산자를 취소한다(서버 몫 · §9).
- **다시 잇기**: 화면은 **마지막으로 받은 이벤트의 `id`**를 `Last-Event-ID`로 새 요청에 실어 보낸다. 웹 라우트는 이 머리 또는 쿼리 `last_event_id`를 상류로 그대로 넘긴다(**읽음**: `apps/web/src/app/api/event-stream/route.ts`). **백엔드가 그 값에서부터 이어 주는지는 안 잼** — 이어 주지 않으면 «지금부터»가 되고 사이의 이벤트는 사라지므로, 화면은 다시 잇기 뒤 **한 번 목록을 다시 읽는다**(빈 틈 가정).
- 한 파이프 한 요청 규칙과의 관계: 스트림은 파이프의 **스트림 하나**를 55초 동안 쥔다(파이프당 SSE 1 · 설계 §2.3 잠정 숫자). 안 잼.

## 6. 오류 낱말
닫힌 목록이다 — 모르는 낱말을 만들지 않는다(서버 안 사정은 `internal` + 서버 로그).
| 낱말 | 뜻 |
|---|---|
| `bad_request` | 칸 없음 · 모르는 칸 · 철자 틀림 · 길이 틀림 · 모르는 `v` |
| `unknown_op` | 목록에 없는 `op` |
| `too_large` | 요청이 payload 상한 초과 |
| `not_ready` | `ready` 前 · 서버가 아직 결속 표를 못 읽음 |
| `rate_limited` | 초대 생성 · consume · confirm · 갱신의 속도 제한 |
| `plan_limit` | `create_invitation`: 새로 앉힐 사람의 자리가 조직 요금제 한도를 넘음(이미 자리가 있는 사람 · `self`는 아님). `confirm`에 대한 **문의 답**은 이 낱말이 아니다(서버 서비스 안쪽에서 confirm이 자리를 못 만들어 한도에 걸리면 문은 `membership_gone` · `abort:true`로 답한다) |
| `internal` | 서버 안 오류(자세한 것은 로그만) |
| `presence_missing` | 증거가 없음 · `kind` 없음 |
| `presence_stale` | nonce를 모름 · 이미 씀 · 60초 지남 |
| `presence_bad_signature` | `se` 서명이 이 작업 · 이 키에 안 맞음 |
| `invitation_unknown` | 그런 초대가 없음 |
| `invitation_expired` | 만료 |
| `invitation_locked` | 이미 소비됨(두 번째 consume) |
| `invitation_revoked` | 철회된 초대 |
| `tuple_mismatch` | consume의 전체 튜플(`binding_id` · `account_id` · `role` · `scope_hash` 포함)이 초대 줄과, confirm의 전체 튜플(+ `invitation_id` · `pin_type`)이 결속 줄과 하나라도 다름 |
| `binding_unknown` | 그런 결속이 없음 |
| `generation_mismatch` | 기대 세대가 다름 |
| `lease_expired` | pending의 임대 지남 |
| `handle_mismatch` | 시도 손잡이 · 호스트 인스턴스 nonce가 다름(**`abort:false`** — 잘못 친 손잡이는 진짜 시도를 알려 주지 않는다 · 진짜 시도는 임대가 끝낸다) |
| `approver_required` | `requires_approver`인데 승인 기록이 아직 없거나, 승인한 키가 호스트 목록에 더는 없음(S5 · 결속은 pending 그대로) |
| `binding_revoked` | 철회됨 |
| `membership_gone` | 조직 소속이 사라짐 |
| `scope_forbidden` | 결속의 범위 밖 |
| `role_forbidden` | `invited`가 소유자 · 관리자를 요구 |
| `pin_type_forbidden` | `workspace`가 아님 · 없음 · 모름 |
| `pin_reused` | `(host_id, pin_id)` 또는 `(host_id, app_key_hash)`가 이미 쓰였음 |
| `approver_missing` | `approve_binding`에 `approval`이 없거나 객체가 아님 · `key_id` 또는 `sig`가 빔 |
| `approver_unknown` | 서명한 키(`key_id`)가 그 호스트의 승인자 목록에 없음(`set_approver_pins`) |
| `approval_bad_signature` | 서명이 `approve_binding`의 메시지(S1) · 그 키에 안 맞음 |
| `secret_request_unknown` | `authorize_secret_op`의 `request_handle`이 이 호스트의 요청이 아님(없음 · 다른 호스트) |
| `secret_request_not_open` | 그 요청이 이미 승인됨 · 쓰임 · 끝남(새 요청이 이전 것을 끝냄) · 만들어진 지 60초가 지남(S6) |
| `not_pending` | 결속의 상태가 pending이 아님(확정됨 · 철회됨 · 끝남) — 승인은 pending 결속 · 한 세대에만(S3). pending 결속의 임대 지남은 보지 않고, 같은 세대의 두 번째 승인은 성공이다(이 낱말이 아님) |
- `confirm` 실패 응답은 칸 `abort`(true/false)를 더한다 — `true`면 호스트가 `abort`를 부르고 핀을 정리한다(R8). 이 칸은 **오류 낱말이 아니다**. `confirm` aborting errors(이 목록의 오류만 `abort: true`, 그 밖은 `false` = 아직 pending · 다시 시도 가능):
- **A** `invitation_unknown`, `invitation_expired`, `invitation_revoked`, `binding_unknown`, `binding_revoked`, `membership_gone`, `tuple_mismatch`, `generation_mismatch`, `lease_expired`

## 7. 시작 순서와 닫힘
1. 감독자가 열쇠 파이프 + `socketpair`를 만들고 서버를 띄운다(서버는 직접 자식). 2. 양쪽이 HELLO → PROOF → 열림. 3. 서버가 `ready`를 보낸다. 4. 그 뒤에만 요청 · 세션 발급. 5. **어느 쪽이든 닫히면 문 전체가 닫힌다** — 감독자는 모든 세션 · 큐를 버리고 서버를 다시 띄워 처음부터(열쇠도 새것). 서버가 죽으면 `server_gen_id`가 바뀌어 낡은 소유 증명은 불일치.

## 8. 시험과 벡터 (`contracts/session-door-v1-vectors.json`)
- `handshake`: 고정 열쇠 · nonce · pid로 HELLO · PROOF(양쪽) · 방향 열쇠 · RECORD · 틀 바이트 전부 + `negative`(반사 PROOF · 인증 前 RECORD · MAC 한 비트 · 같은 번호 두 번 · 번호 건너뜀 · 다른 버전 · 길이 0 틀 · 상한 + 1 틀 — 되돌리면 RED).
- `presence`: 작업 메시지 · 공개키 · 서명(검증이 참) + 바꾼 메시지 넷(검증이 거짓). ECDSA 서명은 매번 다르므로 **검증 결과만** 벡터다.
- `scope_hash` · `invitation_id`(허용 · 거절 목록 · 표시 형식) · `ops` · `error_words`.
- **서버 몫**(디디 · 실 DB): T11 · T12 · T15 · T16 · T23b · T23c · T26 · T27(서버 쪽) · T28 · T30 · T31 · T32 · T33 · T34(서버 쪽). **감독자 몫**: 위 벡터 재생 · 가짜 서버로 요청 · 응답 · 줄 서기 · 철회 live C6 · 커널 신원(T1).

## 9. 안 정한 것 · 안 잰 것
- 세션 토큰 **모양**(클레임 얹기 vs 불투명 + 표) · 서버 SSE 5초 재확인의 구현 자리 · 범위 강제의 크기: 서버 설계(디디 메모 §5의 5 · 6 · 7).
- 문의 마감 · 동시 처리 수 · 속도 제한 숫자: **안 잼**(측정 前에 계약으로 올리지 않음).
- event_stream: 백엔드가 `Last-Event-ID`에서 이어 주는지 · 청크 나눔이 파이프 규칙과 부딪히는지 **안 잼**. 켜는 때는 읽기 · 쓰기 줄 뒤(PO 순서).
- 기기 전용 계정 표지: **정함** — 서버 칸 `users.device_only`(0521)를 `list_bindings`의 `account.device_only`(bool)로 읽는다(예약 주소로 알아내지 않는다 · 주소는 줄 위에 안 나간다). 화면은 이름 옆에 «기기 전용»만 그린다(5217 미르코군 합의 12-18). 알림 푸시 길: 서버 설계 몫(S3b).
- **`se` 조각을 열 때의 필수 항목(PO 12-18)**: `gateway_presence_keys`에 host 열을 두고 attest(R4)를 그 호스트에 묶는다 — 지금 서버에는 `attested`로 올리는 길이 없어 `se` 증거는 `requires_approver`를 끄지 못한다(시험 `test_19` · `test_15`).
- 임대 120초(R8b)가 «consume → 폰 승인 → confirm»에 짧은지는 **걷기(⑦)에서 걸린 초를 재서** 정한다(상수 + R8b 한 줄).
- 허용표를 핀 길로 옮기는 앱 PR의 때: 문 조각 첫 앱 PR(정함)이지만 아직 안 열렸다.
