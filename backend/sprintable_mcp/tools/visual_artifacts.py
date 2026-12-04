"""시각 산출물(visual_artifact) MCP 도구(8개) — E-CANVAS C1-S3(story 8bace49e)+
C2-S6(story 0edca31e, 코멘트 왕복)+C3-S7(story 940266db, 편집 왕복)+C4-S8(story a5118cb0,
정본 제안 — 승인은 always-HITL이라 MCP 미제공)+story #1922(delete_artifact, soft delete·
생성자 전용 — delete_story/delete_task/delete_epic류 hard-delete cascade 차단(SEC-S1)과
다른 리스크 클래스. deleted_at 타임스탬프 플립일 뿐 자식 row 물리삭제 없음)."""
from __future__ import annotations

import base64
from typing import Literal

from mcp.types import TextContent

from ..api_client import SprintableApiError, client
from ..response import err, ok, ok_paginated
from ..schemas import SprintableInput


def _unwrap_data_meta(result: object) -> tuple[list, dict]:
    """story #2428 PR④ — GET /api/v2/visual-artifacts·/comments는 stories.py 계열의
    X-Total-Count 헤더가 아니라 docs.py `_unwrap_docs_page`와 동형인 body
    `{data, meta:{has_more,next_cursor}}` 봉투를 쓴다 — 그 헬퍼와 동일 컨벤션을 그대로
    미러링(get 메서드 그대로 사용, 새 규약 발명 0). 구 bare-array 응답(롤백/미갱신 BE)도
    하위호환으로 통과시킨다."""
    if isinstance(result, dict) and "data" in result:
        return result["data"], (result.get("meta") or {})
    return (result if isinstance(result, list) else []), {}


class ArtifactNodeInput(SprintableInput):
    type: str  # 컴포넌트 타입 | "html_blob"(캐치올 — 임포트 raw HTML/이미지)
    props: dict | None = None
    parent_id: str | None = None
    sort_order: int | None = None
    description: str | None = None  # C2-S6: description pane(요소별 스펙)


class CanvasBoundsInput(SprintableInput):
    """뷰어 통합 재설계(story 1948d19d): sandbox iframe은 내부 콘텐츠 크기를 서버가 측정할 수
    없어, 렌더 산출물이 자기 프레임 크기(CSS px)를 직접 선언한다. w/h는 양수·상한(20000px)
    — 위반 시 서버가 422로 거절."""
    w: int
    h: int


class CreateArtifactInput(SprintableInput):
    title: str
    story_id: str | None = None
    epic_id: str | None = None
    doc_id: str | None = None
    # story #2707 부수④ — 커스텀 문자열이 오면 BE가 422를 냄(대응 실패 前엔 알기 어려움).
    # Literal로 스키마 자체에 유효값을 명시(호출 前에 드러남 — 트리비얼 fix).
    source: Literal["created", "imported"] | None = None  # 기본 created
    nodes: list[ArtifactNodeInput] | None = None
    summary: str | None = None  # 최초 버전 변경 이유(선택)
    # 뷰어 통합 재설계(story 1948d19d): 생성 시점 프레임 크기(선택 — 미선언 시 FE가 기본
    # 아트보드 규약으로 폴백). 최초 버전(version_number=1)에 저장된다.
    canvas_bounds: CanvasBoundsInput | None = None


class GetArtifactInput(SprintableInput):
    artifact_id: str


class ListArtifactCommentsInput(SprintableInput):
    artifact_id: str
    limit: int | None = None
    cursor: str | None = None  # 이전 호출의 meta.next_cursor 값을 그대로 넘기면 다음 페이지.


class AddArtifactCommentInput(SprintableInput):
    artifact_id: str
    content: str
    node_id: str | None = None  # 요소 앵커(특정 노드에 코멘트)
    anchor_x: float | None = None  # 좌표 앵커(자유 핀 — node_id 대신 또는 병행)
    anchor_y: float | None = None
    parent_id: str | None = None  # 답글이면 부모 코멘트 id
    mentioned_ids: list[str] | None = None


class ArtifactNodeOperationInput(SprintableInput):
    op: Literal["add", "update", "delete"]  # 백엔드 ArtifactNodeOperation._validate_op와 같은 셋(story #4329 까디르 ①)
    id: str | None = None  # add: 선택 / update·delete: 필수(대상 node id)
    type: str | None = None  # add 필수
    props: dict | None = None  # add: 초기값 / update: 지정 시 전체 교체
    parent_id: str | None = None
    sort_order: int | None = None
    description: str | None = None


class EditArtifactInput(SprintableInput):
    artifact_id: str
    # 뷰어 통합 재설계(story 1948d19d): canvas_bounds만으로도 편집 호출 가능해져 operations가
    # 선택제로 바뀌었다(둘 다 비면 서버가 422) — 프레임 크기만 갱신하는 호출도 유효.
    operations: list[ArtifactNodeOperationInput] = []
    summary: str | None = None  # 새 버전 변경 이유(선택)
    source_comment_id: str | None = None  # 이 편집이 응답한 코멘트(선택, closed-loop)
    # 프레임 크기 재선언(선택) — 버전 단위 SSOT라 이것만 바뀌어도 무-mutate 버전 원칙대로 새
    # 버전이 생긴다. 미지정 시 직전 버전 값을 그대로 이어받는다(operations만으로 편집해도
    # 프레임은 자동 보존됨 — 매 호출마다 재선언할 필요 없음).
    canvas_bounds: CanvasBoundsInput | None = None


class ListSpecPinsInput(SprintableInput):
    artifact_id: str


class CreateSpecPinInput(SprintableInput):
    """편집 캔버스 핀 저작(story 7fe16274) — description pane 저작 입구. 항상 artifact의
    **최신 버전**에 붙는다(과거 버전 핀은 그때 스냅샷으로 불변)."""
    artifact_id: str
    anchor_type: Literal["coord", "node"]  # "coord"(좌표 — v1 기본) | "node"(구조화 노드 참조 — reflow-safe) · 백엔드 _SPEC_PIN_ANCHOR_TYPES와 같음
    anchor_x: float | None = None  # anchor_type="coord" 필수(canvas_bounds 좌표계, 0 이상)
    anchor_y: float | None = None  # anchor_type="coord" 필수
    node_id: str | None = None  # anchor_type="node" 필수(get_artifact의 node.id·최신 버전 소속)
    description: str  # non-empty 강제 — 빈 스펙 커밋 차단(핸드오프 계약 규율)


class UpdateSpecPinInput(SprintableInput):
    artifact_id: str
    pin_id: str
    description: str  # non-empty 강제


class DeleteSpecPinInput(SprintableInput):
    artifact_id: str
    pin_id: str


class DeleteArtifactInput(SprintableInput):
    artifact_id: str


class ProposeCanonicalInput(SprintableInput):
    artifact_id: str
    version_number: int


class ImportImageArtifactInput(SprintableInput):
    """story b6b9c52d(#2707 부수) — Bash/HTTP 클라이언트 접근이 없는 에이전트도 base64 한
    번으로 이미지 artifact를 만들 수 있게 하는 입구(create_artifact 자체 docstring의 2단계
    curl 수동 플로우를 못 타는 에이전트 대상). 실전 주의: image_base64는 도구 호출 인자
    텍스트로 그대로 실려 나가므로, 호출하는 에이전트 자신의 최대 출력 토큰 한도가 실질
    상한이다 — 작은 스케치/아이콘(대략 수백 KB 이하) 용도로 한정. 그보다 큰 이미지(최대
    20MB까지 BE는 받음)는 create_artifact 자체 설명에 있는 2단계 curl 플로우(Bash/HTTP
    클라이언트가 있는 에이전트 전용)를 계속 쓴다.

    story #3753 — image_base64의 근본 결함: 모델이 base64 문자열을 «다시 타이핑»해
    싣는 통로라 바이트 정확 전송 보장이 없다(실사고: artifact b3f60ca8, 청크 프레이밍
    붕괴로 저장). 모델 출력 없이 바이트 그대로 보내려고 image_path를 추가 — 파일을 읽어
    base64 인코딩까지 자체 처리한다(open().read(), 모델 출력 0).

    story 4893 — **image_path는 «이 MCP 서버 프로세스가 돌고 있는 컴퓨터»의 디스크에서 읽는다.**
    에이전트 컴퓨터에서 직접 돌리는 모드(`uvx sprintable` · stdio · 로컬 HTTP)에서는 서버가 곧 그
    컴퓨터라 image_path가 그대로 읽히지만, **호스팅(원격 HTTP) 서버는 자기 디스크만 본다**(위 3753
    설명이 가정한 «로컬 프로세스»는 호스팅 서버에선 사실이 아니었다). 그래서 맥 앱(Sprintable
    데스크톱)으로 붙은 에이전트는(이 변환을 하는 앱 버전이면) 앱의 호스트가 image_path를 그 컴퓨터에서 읽어 image_base64 +
    content_type으로 바꿔 호스팅 서버에 보내고(바이트 그대로 · 그림 파일만 · 20MB), 앱을 거치지 않은
    호스팅 서버 연결의 image_path는 서버 디스크에서 찾다가 거절된다(오류 글이 까닭을 말한다).
    image_base64/image_path는 상호 배타(둘 다 지정·둘 다 미지정 모두 오류)."""
    title: str
    image_base64: str | None = None
    image_path: str | None = None  # story #3753 — 로컬 파일 경로(바이트 정확, 모델 리타이핑 0)
    content_type: str | None = None  # image_path만 주어지면 확장자/매직으로 추정(미판별 시 오류)
    story_id: str | None = None
    doc_id: str | None = None


class ListArtifactsInput(SprintableInput):
    # 프로젝트 스코프는 서버-파생(키 컨텍스트·비-caller-suppliable) — 아래 필터만 선택 지정.
    story_id: str | None = None
    epic_id: str | None = None
    doc_id: str | None = None
    limit: int | None = None
    cursor: str | None = None  # 이전 호출의 meta.next_cursor 값을 그대로 넘기면 다음 페이지.


async def create_artifact(args: CreateArtifactInput) -> list[TextContent]:
    """시각 산출물 생성(에이전트 생성 입구, blueprint §F1) — 트리(nodes[])로 구조화해 전달.
    임포트된 raw HTML/이미지는 type="html_blob" 노드 하나로 감싸도 된다.
    canvas_bounds{w,h}(선택): 렌더 결과의 자기 프레임 크기(CSS px) — sandbox iframe이라 서버가
    내부 콘텐츠를 측정할 수 없어 호출자 선언이 필요. 미지정 시 FE가 기본 아트보드로 폴백."""
    try:
        body: dict = {"title": args.title}
        if args.story_id:
            body["story_id"] = args.story_id
        if args.epic_id:
            body["epic_id"] = args.epic_id
        if args.doc_id:
            body["doc_id"] = args.doc_id
        if args.source:
            body["source"] = args.source
        if args.nodes:
            body["nodes"] = [n.model_dump(exclude_none=True) for n in args.nodes]
        if args.summary:
            body["summary"] = args.summary
        if args.canvas_bounds:
            body["canvas_bounds"] = args.canvas_bounds.model_dump(exclude_none=True)
        result = await client.post("/api/v2/visual-artifacts", json=body)
        return ok(result)
    except Exception as exc:
        return err(exc)


# story #3753 — BE _MAX_IMPORT_IMAGE_BYTES(visual_artifacts.py)와 동일 상한 로컬 미러(이
# 파일 안에서만 쓰는 로컬 상수 — MCP는 별도 프로세스라 app.* import 불가, 기존 GCS host
# 문자열 중복 관례와 동형).
_MAX_IMPORT_IMAGE_BYTES = 20 * 1024 * 1024

_MAGIC_SNIFF: tuple[tuple[bytes, str], ...] = (
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF8", "image/gif"),
)


def _sniff_content_type(path: str, data: bytes) -> str | None:
    """story #3753 AC1 — image_path에 content_type 미지정 시 확장자 우선, 매직 바이트
    보조로 추정. 둘 다 실패하면 None(호출부가 오류로 거절 — 추측해서 잘못 태그하지 않는다)."""
    import mimetypes

    guessed, _ = mimetypes.guess_type(path)
    if guessed and guessed.startswith("image/"):
        return guessed
    for magic, content_type in _MAGIC_SNIFF:
        if data.startswith(magic):
            return content_type
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


# story 5001 — the refusal for an image_path this server cannot see. A hosted server looks on ITS disk, so an agent's own file is never there; the Sprintable desktop app (a build that converts it, story 4893)
# reads the file on the agent's computer and sends the bytes. The hosted server cannot tell an old app from no app at all (the app's bridge names itself nowhere), so the text says what to DO for each case in plain
# words — and does not send anybody to retype a picture as base64 or to a raw endpoint (a picture of this size breaks that way).
IMAGE_PATH_NOT_FOUND = (
    "이 서버가 이 경로의 그림 파일을 열 수 없어요(없거나 일반 파일이 아니에요): {path}\n"
    "· 이 서버가 이미 이 컴퓨터에서 돌고 있는 경우(직접 설치해 쓰는 경우)라면 경로가 맞는지 확인하세요.\n"
    "· 호스팅 서버라면 이 컴퓨터의 파일은 서버에게 보이지 않아요 — Sprintable 데스크톱 앱을 최신 버전으로 올린 뒤 에이전트를 새로 시작하세요(앱이 그림 파일을 대신 읽어 올려 줘요).\n"
    "· 앱 없이 직접 연결했다면 Sprintable 데스크톱 앱으로 이 에이전트를 설정해야 해요."
)


IMAGE_PATH_NOT_VISIBLE = "IMAGE_PATH_NOT_VISIBLE"  # the code a client can branch on (the first line of the answer is `Error: <code>: <text>`)
_SHOWN_PATH_MAX = 200


def _shown_path(p: str) -> str:
    """the agent's own path as it is echoed back: control characters (a line break · an escape) become «?» and a very long one is cut — the answer stays one readable block"""
    cleaned = "".join("?" if (ord(c) < 32 or ord(c) == 127) else c for c in p)
    return cleaned if len(cleaned) <= _SHOWN_PATH_MAX else cleaned[:_SHOWN_PATH_MAX] + "…"


async def import_image_artifact(args: ImportImageArtifactInput) -> list[TextContent]:
    """base64 이미지(또는 로컬 파일 경로) 한 번으로 업로드+artifact 생성을 원콜로 묶는다
    (story b6b9c52d·#3753) — BE `/import-image`가 GCS 업로드부터 create_artifact 위임까지
    내부에서 전부 처리, 반환은 get_artifact/list_artifacts와 동형 artifact 상세
    (FE-import(source="imported")와 동일 렌더).

    story #3753 — image_path(바이트 정확 — 이 MCP 서버가 에이전트 컴퓨터에서 돌면 서버가, 맥 앱으로 붙고 앱이
    이 변환을 하는 버전이면 앱이 그 컴퓨터에서 파일을 읽는다, story 4893)와 image_base64(그 밖의 경우용,
    모델이 문자열을 리타이핑하는 통로라 손상 가능)는 상호 배타."""
    try:
        if bool(args.image_base64) == bool(args.image_path):
            return err("image_base64와 image_path 중 정확히 하나만 지정해야 합니다.")

        if args.image_path:
            from pathlib import Path

            path = Path(args.image_path)
            if not path.is_file():
                return err(SprintableApiError(400, IMAGE_PATH_NOT_FOUND.format(path=_shown_path(args.image_path)), code=IMAGE_PATH_NOT_VISIBLE))
            data = path.read_bytes()
            if len(data) > _MAX_IMPORT_IMAGE_BYTES:
                return err(
                    f"image_path 파일이 너무 큽니다({len(data)}B > {_MAX_IMPORT_IMAGE_BYTES}B, 최대 20MB)."
                )
            content_type = args.content_type or _sniff_content_type(args.image_path, data)
            if not content_type:
                return err(
                    "image_path 파일의 content_type을 판별할 수 없습니다 — content_type을 직접 지정하세요."
                )
            image_base64 = base64.b64encode(data).decode()
        else:
            if not args.content_type:
                return err("image_base64 사용 시 content_type은 필수입니다.")
            image_base64 = args.image_base64
            content_type = args.content_type

        body: dict = {"title": args.title, "image_base64": image_base64, "content_type": content_type}
        if args.story_id:
            body["story_id"] = args.story_id
        if args.doc_id:
            body["doc_id"] = args.doc_id
        result = await client.post("/api/v2/visual-artifacts/import-image", json=body)
        return ok(result)
    except Exception as exc:
        return err(exc)


async def get_artifact(args: GetArtifactInput) -> list[TextContent]:
    """시각 산출물 단건 조회(latest 버전 + nodes)."""
    try:
        result = await client.get(f"/api/v2/visual-artifacts/{args.artifact_id}")
        return ok(result)
    except Exception as exc:
        return err(exc)


async def list_artifacts(args: ListArtifactsInput) -> list[TextContent]:
    """현재 프로젝트의 시각 산출물 목록 조회 — story_id/epic_id/doc_id로 필터 가능(미지정 시
    프로젝트 전체). 각 항목은 artifact 메타(title·story/epic/doc 연결·latest 버전 번호)만 반환하며
    노드 트리는 미포함 — 특정 artifact의 nodes/상세는 get_artifact로 조회. 더 있으면(has_more)
    다음 페이지 안내가 별도 텍스트 블록으로 붙는다."""
    try:
        params: dict = {}
        if args.story_id:
            params["story_id"] = args.story_id
        if args.epic_id:
            params["epic_id"] = args.epic_id
        if args.doc_id:
            params["doc_id"] = args.doc_id
        if args.limit:
            params["limit"] = args.limit
        if args.cursor:
            params["cursor"] = args.cursor
        result = await client.get("/api/v2/visual-artifacts", params=params)
        items, meta = _unwrap_data_meta(result)
        return ok_paginated(
            items, has_more=bool(meta.get("has_more")), next_cursor=meta.get("next_cursor"),
            tool_name="sprintable_list_artifacts",
        )
    except Exception as exc:
        return err(exc)


async def list_artifact_comments(args: ListArtifactCommentsInput) -> list[TextContent]:
    """artifact 코멘트 스레드 조회(요소/좌표 앵커·resolve 상태 포함) — 휴먼 딸깍 피드백을
    에이전트가 읽고 반응하는 왕복 입구. 더 있으면(has_more) 다음 페이지 안내가 별도 텍스트
    블록으로 붙는다(오래된순 정렬 — cursor는 "이 시각 이후"로 이어달림)."""
    try:
        params: dict = {}
        if args.limit:
            params["limit"] = args.limit
        if args.cursor:
            params["cursor"] = args.cursor
        result = await client.get(f"/api/v2/visual-artifacts/{args.artifact_id}/comments", params=params)
        items, meta = _unwrap_data_meta(result)
        return ok_paginated(
            items, has_more=bool(meta.get("has_more")), next_cursor=meta.get("next_cursor"),
            tool_name="sprintable_list_artifact_comments",
        )
    except Exception as exc:
        return err(exc)


async def add_artifact_comment(args: AddArtifactCommentInput) -> list[TextContent]:
    """artifact에 코멘트 추가 — node_id(요소 앵커) 또는 anchor_x/anchor_y(좌표 핀)로 위치 지정,
    parent_id로 답글. 대상자에게 comment.created 이벤트 전파(C0)."""
    try:
        body: dict = {"content": args.content}
        if args.node_id:
            body["node_id"] = args.node_id
        if args.anchor_x is not None:
            body["anchor_x"] = args.anchor_x
        if args.anchor_y is not None:
            body["anchor_y"] = args.anchor_y
        if args.parent_id:
            body["parent_id"] = args.parent_id
        if args.mentioned_ids:
            body["mentioned_ids"] = args.mentioned_ids
        result = await client.post(f"/api/v2/visual-artifacts/{args.artifact_id}/comments", json=body)
        return ok(result)
    except Exception as exc:
        return err(exc)


async def edit_artifact(args: EditArtifactInput) -> list[TextContent]:
    """artifact 요소를 operations[]로 편집 — 휴먼 딸깍 편집과 동일 엔드포인트를 경유해 "같은 객체를
    양쪽이 편집"(AC4 왕복). 편집은 항상 새 버전을 만든다(무-mutate 버전 원칙). 대상자에게
    artifact.updated 이벤트 전파.
    각 operation = {op, id, type?, props?, parent_id?, sort_order?, description?}:
      · op="add": 새 노드(type 필수·props 초기값·id 미지정 시 서버 생성).
      · op="update": **대상 노드 = `id`**(get_artifact의 node.id·`node_id` 아님)·props 지정 시 전체 교체.
      · op="delete": **대상 노드 = `id`**만.
    (대상 요소는 항상 `id` 필드로 지정 — 코멘트 앵커의 node_id와 혼동 주의.)
    canvas_bounds{w,h}(선택): 프레임 크기 재선언 — 버전 단위 SSOT라 미지정 시 직전 버전 값을
    그대로 이어받는다(매 편집마다 재선언 불요). operations를 비우고 canvas_bounds만 보내
    프레임 크기만 갱신하는 호출도 유효(둘 다 비면 서버가 422)."""
    try:
        body: dict = {
            "operations": [op.model_dump(exclude_none=True) for op in args.operations],
        }
        if args.summary:
            body["summary"] = args.summary
        if args.source_comment_id:
            body["source_comment_id"] = args.source_comment_id
        if args.canvas_bounds:
            body["canvas_bounds"] = args.canvas_bounds.model_dump(exclude_none=True)
        result = await client.post(f"/api/v2/visual-artifacts/{args.artifact_id}/edit", json=body)
        return ok(result)
    except Exception as exc:
        return err(exc)


async def list_spec_pins(args: ListSpecPinsInput) -> list[TextContent]:
    """artifact 최신 버전의 스펙 핀 목록 조회(description pane 저작 대상) — 코멘트와 달리
    작성자/시간 속성 없음(감시금지). story #2428 ⓑ: limit 없음(의도) — 「최신 버전」 단건
    스코프라 그 버전 스펙 분량으로 자연 상한(standup_missing과 동형 축, 페드루 확定 2026-08-17)."""
    try:
        result = await client.get(f"/api/v2/visual-artifacts/{args.artifact_id}/pins")
        return ok(result)
    except Exception as exc:
        return err(exc)


async def create_spec_pin(args: CreateSpecPinInput) -> list[TextContent]:
    """artifact에 스펙 핀 추가 — 요소/좌표에 description(핸드오프 스펙)을 앵커. `anchor_type`이
    "coord"면 `anchor_x`/`anchor_y`(canvas_bounds 좌표계, 0 이상) 둘 다 필수·`node_id` 금지.
    "node"면 `node_id`(get_artifact의 node.id) 필수·좌표 금지. `description`은 non-empty
    강제(빈 스펙 저장 불가). 핀은 최신 버전에 붙고, 이후 편집(edit_artifact)마다 자동으로
    새 버전에 계승된다(node 앵커는 그 노드가 살아있는 한 재해석·삭제되면 핀도 함께 소멸)."""
    try:
        body: dict = {"anchor_type": args.anchor_type, "description": args.description}
        if args.anchor_x is not None:
            body["anchor_x"] = args.anchor_x
        if args.anchor_y is not None:
            body["anchor_y"] = args.anchor_y
        if args.node_id:
            body["node_id"] = args.node_id
        result = await client.post(f"/api/v2/visual-artifacts/{args.artifact_id}/pins", json=body)
        return ok(result)
    except Exception as exc:
        return err(exc)


async def update_spec_pin(args: UpdateSpecPinInput) -> list[TextContent]:
    """스펙 핀의 description 재저작(팝오버 재개와 동형 — 덮어씀, 스레드/이력 없음). 최신 버전
    소속 핀만 대상(과거 버전 핀은 불변 스냅샷이라 수정 불가 → 404)."""
    try:
        result = await client.patch(
            f"/api/v2/visual-artifacts/{args.artifact_id}/pins/{args.pin_id}",
            json={"description": args.description},
        )
        return ok(result)
    except Exception as exc:
        return err(exc)


async def delete_spec_pin(args: DeleteSpecPinInput) -> list[TextContent]:
    """스펙 핀 삭제(최신 버전 소속만 대상)."""
    try:
        result = await client.delete(f"/api/v2/visual-artifacts/{args.artifact_id}/pins/{args.pin_id}")
        return ok(result)
    except Exception as exc:
        return err(exc)


async def delete_artifact(args: DeleteArtifactInput) -> list[TextContent]:
    """artifact 삭제(soft delete — deleted_at 타임스탬프만 세팅, 자식 row 물리삭제 없음).
    **생성자만 삭제 가능**(story/task/epic/doc의 admin/owner 게이트보다 좁은 범위 — "누가
    주어인가" Evidence 패턴 계승). 생성자가 아니면 403(생성자만 삭제할 수 있습니다). 삭제 후
    get_artifact/list_artifacts에서 더 이상 노출되지 않는다."""
    try:
        result = await client.delete(f"/api/v2/visual-artifacts/{args.artifact_id}")
        return ok(result)
    except Exception as exc:
        return err(exc)


async def propose_canonical_version(args: ProposeCanonicalInput) -> list[TextContent]:
    """이 버전을 정본으로 제안(E-DG 게이트 생성) — 제안만, **승인은 항상 휴먼**(에이전트는
    이 도구로 제안까지만 가능. 승인/반려는 POST /api/v2/gates/{id}/transition, human-only)."""
    try:
        result = await client.post(
            f"/api/v2/visual-artifacts/{args.artifact_id}/versions/{args.version_number}/canonicalize",
        )
        return ok(result)
    except Exception as exc:
        return err(exc)
